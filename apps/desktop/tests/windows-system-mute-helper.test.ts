import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import {
  createWindowsSystemMuteDetector,
  windowsMuteProtocol,
} from '../src/main/mute/windows-system-mute';

/**
 * Runs the real Core Audio helper on Windows, including CI runners that have
 * no capture endpoint. It asserts the protocol only, never a mute state, and
 * never opens a microphone.
 */
const source = fileURLToPath(
  new URL('../native/windows-system-mute.cs', import.meta.url),
);
const replyLine =
  /^(?:muted|unmuted|volume-zero|unsupported|read-failed|device-changed|device-unavailable)\n/u;

describe.runIf(process.platform === 'win32')(
  'Windows Core Audio helper',
  { timeout: 60_000 },
  () => {
    let folder: string;
    let helper: string;

    beforeAll(async () => {
      // A space and a shell metacharacter prove the helper runs without a shell.
      folder = await mkdtemp(join(tmpdir(), 'tracemate windows&mute-'));
      helper = join(folder, 'tracemate-windows-mute.exe');
      const compiler = join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'Microsoft.NET',
        'Framework64',
        'v4.0.30319',
        'csc.exe',
      );
      const built = spawnSync(
        compiler,
        [
          '-nologo',
          '-noconfig',
          '-warnaserror+',
          '-optimize+',
          '-target:exe',
          '-platform:anycpu',
          `-out:${helper}`,
          source,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(built.status, built.stdout).toBe(0);
    }, 60_000);

    afterAll(async () => {
      await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    });

    function exchange(args: string[], input: string) {
      return spawnSync(helper, args, {
        input,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
    }

    it.each(['console', 'communications'])(
      'answers each request for the %s role with one allowlisted line',
      (role) => {
        const result = exchange([role], 'rrr');
        expect(result.status).toBe(0);
        const lines = result.stdout.match(/[^\n]*\n/gu) ?? [];
        expect(lines.join('')).toBe(result.stdout);
        expect(lines).toHaveLength(3);
        for (const line of lines) expect(line).toMatch(replyLine);
        // A stable endpoint gives the same reading without a toggle.
        expect(new Set(lines).size).toBe(1);
      },
    );

    it('exits cleanly at EOF without output', () => {
      const result = exchange(['console'], '');
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
    });

    it.each([[[]], [['default']], [['console', 'extra']], [['']]])(
      'refuses arguments %j without output',
      (args) => {
        const result = exchange(args, 'r');
        expect(result.status).toBe(2);
        expect(result.stdout).toBe('');
      },
    );

    it('stops at the first byte that is not a request', () => {
      const result = exchange(['console'], 'rx r');
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/^[a-z-]+\n$/u);
      expect(result.stdout).toMatch(replyLine);
    });

    it('runs under the detector with the real process and closes it on stop', async () => {
      const detector = createWindowsSystemMuteDetector({
        deviceId: 'default',
        helperPath: helper,
        microphoneAllowed: () => true,
      });
      const events: MuteDetectorEvent[] = [];
      detector.subscribe((event) => events.push(event));
      await detector.start();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await detector.stop();

      expect(events.length).toBeGreaterThan(0);
      const allowed = new Set([
        ...Object.values(windowsMuteProtocol.replies).map((reply) =>
          'invalidate' in reply ? reply.invalidate : reply.reason,
        ),
      ]);
      for (const event of events) {
        expect(event.type).toBe('observation');
        if (event.type === 'observation') {
          expect(allowed).toContain(event.reason);
        }
      }
      // Without a toggle the readings repeat; a 300 ms timeout would have
      // ended the run with a different reason.
      const after = events.length;
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(events).toHaveLength(after);
    });

    it('reports a missing executable as unknown', async () => {
      const detector = createWindowsSystemMuteDetector({
        deviceId: 'default',
        helperPath: join(folder, 'missing.exe'),
        microphoneAllowed: () => true,
      });
      const events: MuteDetectorEvent[] = [];
      detector.subscribe((event) => events.push(event));
      await detector.start();
      await detector.stop();
      expect(events).toEqual([
        expect.objectContaining({
          state: 'unknown',
          reason: 'The Windows microphone check stopped.',
        }),
      ]);
    });
  },
);
