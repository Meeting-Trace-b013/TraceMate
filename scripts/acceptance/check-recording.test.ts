import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateRecordingDatabase } from '../../apps/desktop/src/main/recorder/recording-database';
import { checkRecording } from './check-recording.mjs';

describe('acceptance recording verification', () => {
  let profile: string;
  let db: DatabaseSync;
  const bytes = Buffer.from('controlled FLAC fixture');
  const scope = {
    origin: 'http://127.0.0.1:14323',
    accountId: 'account',
    meetingId: 'meeting',
    participantId: 'participant',
  };

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'tracemate-verify-recording-'));
    const root = join(profile, 'recordings', 'v1');
    mkdirSync(join(root, 'audio'), { recursive: true });
    db = new DatabaseSync(join(root, 'journal.sqlite'));
    migrateRecordingDatabase(db);
    db.exec(`INSERT INTO recording_sessions
      (id, api_origin, account_id, meeting_id, participant_id, opened_at,
       chunk_duration_ms, ended_at, stop_reason)
      VALUES ('session', 'http://127.0.0.1:14323', 'account', 'meeting', 'participant',
              '2026-12-10T10:00:00.000Z', 1000, '2026-12-10T10:00:04.000Z', 'user');
      INSERT INTO recording_events VALUES
        ('session', 0, 'pause', 'manual', 1000, 16000, '2026-12-10T10:00:01.000Z'),
        ('session', 1, 'resume', 'manual', 2500, 16000, '2026-12-10T10:00:02.500Z');`);
    const sha = createHash('sha256').update(bytes).digest('hex');
    for (const [sequence, offset] of [
      [0, 0],
      [1, 2500],
    ]) {
      const file = `${sequence}.flac`;
      writeFileSync(join(root, 'audio', file), bytes);
      db.prepare(
        `INSERT INTO recording_chunks
        (session_id, sequence, start_offset_ms, duration_ms, sample_count,
         captured_at, staged_at, relative_path, byte_length, sha256, file_state)
        VALUES ('session', ?, ?, 1000, 16000, '2026-12-10T10:00:00.000Z',
                '2026-12-10T10:00:00.000Z', ?, ?, ?, 'available')`,
      ).run(sequence!, offset!, file, bytes.length, sha);
    }
  });

  afterEach(() => {
    db.close();
    rmSync(profile, { recursive: true, force: true });
  });

  it('reports only counts, gaps and event checkpoints for the scoped track', () => {
    const decode = vi.fn(() => 32_000);
    const result = checkRecording(profile, scope, decode);
    expect(result).toMatchObject({
      sqliteIntegrity: 'ok',
      scoped: true,
      sessions: [
        {
          chunks: 2,
          samples: 32_000,
          gapsMs: [1500],
          events: [
            { event: 'pause', capturedSamples: 16_000 },
            { event: 'resume', capturedSamples: 16_000 },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/participant|\.flac|http:/u);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it('rejects wrong scope and traversal before handing bytes to the decoder', () => {
    const decode = vi.fn();
    expect(() =>
      checkRecording(profile, { ...scope, participantId: 'other' }, decode),
    ).toThrow('Recording participant');
    db.exec(
      "UPDATE recording_chunks SET relative_path = '../outside.flac' WHERE sequence = 0",
    );
    expect(() => checkRecording(profile, scope, decode)).toThrow(
      'path escapes recording root',
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it('rejects changed bytes, a different decoded sample count or samples accepted while paused', () => {
    const chunk = join(profile, 'recordings', 'v1', 'audio', '0.flac');
    writeFileSync(chunk, Buffer.alloc(bytes.length));
    const decode = vi.fn(() => 32_000);
    expect(() => checkRecording(profile, scope, decode)).toThrow('SHA-256');
    expect(decode).not.toHaveBeenCalled();
    writeFileSync(chunk, bytes);
    expect(() => checkRecording(profile, scope, () => 31_998)).toThrow(
      'decoded sample count',
    );
    db.exec(
      "UPDATE recording_events SET captured_samples = 16001 WHERE event = 'resume'",
    );
    expect(() => checkRecording(profile, scope, decode)).toThrow(
      'Samples were accepted while paused',
    );
  });
});
