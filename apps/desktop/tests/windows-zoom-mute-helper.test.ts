import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import {
  createWindowsZoomMuteDetector,
  windowsZoomProtocol,
} from '../src/main/mute/windows-zoom-mute';

/**
 * Runs the real Zoom accessibility helper on Windows, with or without Zoom
 * running. It asserts the protocol only, never a mute state, and never acts on
 * a Zoom window.
 */
const source = fileURLToPath(
  new URL('../native/windows-zoom-mute.cs', import.meta.url),
);
const replyLine = new RegExp(
  `^(?:${Object.keys(windowsZoomProtocol.replies).join('|')})\\n`,
  'u',
);

describe.runIf(process.platform === 'win32')(
  'Windows Zoom accessibility helper',
  { timeout: 60_000 },
  () => {
    let folder: string;
    let helper: string;

    beforeAll(async () => {
      // A space and a shell metacharacter prove the helper runs without a shell.
      folder = await mkdtemp(join(tmpdir(), 'tracemate windows&zoom-'));
      helper = join(folder, 'tracemate-windows-zoom-mute.exe');
      const framework = join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'Microsoft.NET',
        'Framework64',
        'v4.0.30319',
      );
      const built = spawnSync(
        join(framework, 'csc.exe'),
        [
          '-nologo',
          '-noconfig',
          '-warnaserror+',
          '-optimize+',
          '-target:exe',
          '-platform:anycpu',
          `-r:${join(framework, 'System.dll')}`,
          `-r:${join(framework, 'Accessibility.dll')}`,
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

    it('answers starting first, then each request with one allowlisted line', () => {
      const result = exchange([], 'rrr');
      expect(result.status).toBe(0);
      const lines = result.stdout.match(/[^\n]*\n/gu) ?? [];
      expect(lines.join('')).toBe(result.stdout);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe('starting\n');
      for (const line of lines) expect(line).toMatch(replyLine);
    });

    it('exits cleanly at EOF without output', () => {
      const result = exchange([], '');
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
    });

    it.each([[['zoom']], [['']]])(
      'refuses arguments %j without output',
      (args) => {
        const result = exchange(args, 'r');
        expect(result.status).toBe(2);
        expect(result.stdout).toBe('');
      },
    );

    it('stops at the first byte that is not a request', () => {
      const result = exchange([], 'rx r');
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('starting\n');
    });

    it('runs under the detector with the real process and closes it on stop', async () => {
      const detector = createWindowsZoomMuteDetector({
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
        ...Object.values(windowsZoomProtocol.replies).map((reply) =>
          'invalidate' in reply ? reply.invalidate : reply.reason,
        ),
        windowsZoomProtocol.freshness?.reason,
      ]);
      for (const event of events) {
        expect(event.type).toBe('observation');
        if (event.type === 'observation') {
          expect(allowed).toContain(event.reason);
        }
      }
    });

    it('reports a missing executable as unknown', async () => {
      const detector = createWindowsZoomMuteDetector({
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
          reason: 'The Zoom accessibility helper stopped.',
        }),
      ]);
    });
  },
);
