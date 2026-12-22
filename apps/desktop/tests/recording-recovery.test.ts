import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { encodeRecordingChunk } from '../src/main/recorder/recorder-service';
import { createRecordingStore } from '../src/main/recorder/recording-store';
import { crashIdentity, crashSessionId } from './fakes/recording-crash';
import { otherUserId } from './fakes/api';

it.each(['recording', 'paused', 'staged'] as const)(
  'recovers files and marks a forcibly killed %s session interrupted exactly once',
  async (phase) => {
    const root = await mkdtemp(join(tmpdir(), 'tracemate-crash-'));
    const child = fork(
      fileURLToPath(new URL('./fakes/recording-crash.ts', import.meta.url)),
      ['--fixture', root, phase],
      {
        execArgv: ['--import', 'tsx'],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      },
    );
    const exited = once(child, 'exit');
    void exited.catch(() => undefined);
    const store = createRecordingStore({ root, platform: process.platform });
    const journal = join(root, 'v1', 'journal.sqlite');
    const expectedChunks = phase === 'paused' ? 2 : 1;
    try {
      const message = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(8_000) }).then(
          ([status]) => status,
        ),
        exited.then(() => {
          throw new Error('Crash fixture exited before it was ready.');
        }),
      ]);
      expect(message).toBe(phase);
      expect(child.kill('SIGKILL')).toBe(true);
      await exited;

      await store.initialize();
      const recovered = await store.interrupted(crashIdentity);
      expect(recovered).toEqual([
        {
          sessionId: crashSessionId,
          openedAt: expect.any(String),
          interruptedAt: expect.any(String),
          lastKnownElapsedMs: expect.any(Number),
          chunksSaved: expectedChunks,
          recordedMs: phase === 'paused' ? 1_050 : 1_000,
          unavailableChunks: 0,
        },
      ]);
      await expect(
        store.interrupted({ ...crashIdentity, accountId: otherUserId }),
      ).resolves.toEqual([]);
      await expect(
        store.interrupted({
          ...crashIdentity,
          apiOrigin: 'https://other.example',
        }),
      ).resolves.toEqual([]);
      await expect(
        store.interrupted({ ...crashIdentity, meetingId: otherUserId }),
      ).resolves.toEqual([]);
      await expect(
        store.interrupted({ ...crashIdentity, participantId: otherUserId }),
      ).resolves.toEqual([]);
      await expect(
        store.folder(
          { ...crashIdentity, accountId: otherUserId },
          crashSessionId,
        ),
      ).resolves.toBeNull();
      await expect(
        store.folder(
          { ...crashIdentity, apiOrigin: 'https://other.example' },
          crashSessionId,
        ),
      ).resolves.toBeNull();
      const folder = await store.folder(crashIdentity, crashSessionId);
      expect(folder).not.toBeNull();
      expect(
        new Uint8Array(await readFile(join(folder!, '000000.flac'))),
      ).toEqual(encodeRecordingChunk(new Int16Array(16_000).fill(1100)));
      if (phase === 'paused') {
        expect(
          new Uint8Array(await readFile(join(folder!, '000001.flac'))),
        ).toEqual(encodeRecordingChunk(new Int16Array(801).fill(2300)));
      }

      await store.close();
      await store.initialize();
      expect(await store.interrupted(crashIdentity)).toEqual(recovered);
      using db = new DatabaseSync(journal, { readOnly: true });
      expect(
        db
          .prepare(
            'SELECT status, ended_at, stop_reason FROM recording_sessions',
          )
          .all(),
      ).toEqual([{ status: 'interrupted', ended_at: null, stop_reason: null }]);
      expect(
        db.prepare('SELECT event, reason FROM recording_events').all(),
      ).toEqual(
        phase === 'paused' ? [{ event: 'pause', reason: 'mute_detected' }] : [],
      );
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({
        integrity_check: 'ok',
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
      await exited.catch(() => undefined);
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  15_000,
);
