import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { MuteDetector, MuteDetectorEvent } from './detector';

const pollMs = 150;
const responseTimeoutMs = 300;
const maxReplyBytes = 32;

interface Helper {
  stdin: Writable;
  stdout: Readable;
  on(event: 'error' | 'close', listener: () => void): void;
  kill(signal: 'SIGKILL'): void;
}

interface Options {
  deviceId: string;
  helperPath: string;
  microphoneAllowed(): boolean;
  launch?(path: string): Helper;
  monotonicNow?(): number;
  now?(): number;
}

function launchHelper(path: string): Helper {
  return spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'] });
}

interface Run {
  child: Helper | null;
  firstReading: Promise<void>;
  ready(): void;
  closed?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
}

/** Only Chromium's default alias has a supported mapping to the HAL input. */
export function createMacOSSystemMuteDetector({
  deviceId,
  helperPath,
  microphoneAllowed,
  launch = launchHelper,
  monotonicNow = () => performance.now(),
  now = Date.now,
}: Options): MuteDetector {
  const listeners = new Set<(event: MuteDetectorEvent) => void>();
  let active: Run | null = null;
  let lastObservedAt = 0;

  function report(
    run: Run,
    state: 'muted' | 'unmuted' | 'unknown',
    reason: string,
  ) {
    if (active !== run) return;
    lastObservedAt = Math.max(lastObservedAt, now());
    for (const listener of [...listeners]) {
      listener({
        type: 'observation',
        state,
        reason,
        observedAt: lastObservedAt,
      });
    }
    run.ready();
  }

  function closeHelper(run: Run): void {
    clearTimeout(run.timer);
    const child = run.child;
    run.child = null;
    child?.kill('SIGKILL');
  }

  function stopObserving(run: Run, reason: string): void {
    closeHelper(run);
    report(run, 'unknown', reason);
  }

  function watch(run: Run, child: Helper): void {
    let deadline: number | null = null;
    let reply = '';
    const helperFailed = () => {
      if (run.child === child) {
        stopObserving(run, 'The macOS microphone check stopped.');
      }
    };
    const permissionLost = () =>
      stopObserving(run, 'macOS microphone permission is unavailable.');
    const expired = () =>
      stopObserving(run, 'The macOS microphone check did not respond in time.');

    function poll(): void {
      if (!microphoneAllowed()) {
        permissionLost();
        return;
      }
      deadline = monotonicNow() + responseTimeoutMs;
      run.timer = setTimeout(expired, responseTimeoutMs);
      child.stdin.write('r');
    }

    child.on('error', helperFailed);
    run.closed = new Promise((resolve) => {
      child.on('close', () => {
        resolve();
        helperFailed();
      });
    });
    child.stdin.on('error', helperFailed);
    child.stdout.on('error', helperFailed);
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (run.child !== child) return;
      if (deadline === null || reply.length + data.length > maxReplyBytes) {
        stopObserving(
          run,
          'The macOS microphone check sent an invalid reading.',
        );
        return;
      }
      if (monotonicNow() >= deadline) {
        expired();
        return;
      }
      reply += data;
      if (!reply.includes('\n')) return;
      if (!microphoneAllowed()) {
        permissionLost();
        return;
      }
      const reading = reply;
      reply = '';
      deadline = null;
      clearTimeout(run.timer);
      switch (reading) {
        case 'muted\n':
          report(run, 'muted', 'The macOS input is muted.');
          break;
        case 'unmuted\n':
          report(run, 'unmuted', 'The macOS input is unmuted.');
          break;
        case 'unsupported\n':
          report(
            run,
            'unknown',
            'This input does not report a macOS mute state.',
          );
          break;
        case 'read-failed\n':
          report(run, 'unknown', 'macOS could not read the input mute state.');
          break;
        case 'device-changed\n':
        case 'device-unavailable\n':
          stopObserving(
            run,
            'The macOS default input changed or became unavailable.',
          );
          return;
        default:
          stopObserving(
            run,
            'The macOS microphone check sent an invalid reading.',
          );
          return;
      }
      if (run.child === child) run.timer = setTimeout(poll, pollMs);
    });
    poll();
  }

  return {
    id: 'macos-system-mute',
    kind: 'system-microphone',
    label: 'macOS microphone',
    start() {
      if (active) return active.firstReading;
      let ready!: () => void;
      const firstReading = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const run: Run = {
        child: null,
        firstReading,
        ready,
      };
      active = run;
      if (deviceId !== 'default') {
        report(
          run,
          'unknown',
          'Select System default to check macOS input mute.',
        );
      } else if (!microphoneAllowed()) {
        report(run, 'unknown', 'macOS microphone permission is unavailable.');
      } else {
        try {
          run.child = launch(helperPath);
          watch(run, run.child);
        } catch {
          stopObserving(run, 'The macOS microphone check could not start.');
        }
      }
      return run.firstReading;
    },
    async stop() {
      const run = active;
      if (!run) return;
      active = null;
      closeHelper(run);
      run.ready();
      await run.closed;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
