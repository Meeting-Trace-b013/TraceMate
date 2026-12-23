import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { MuteDetector, MuteDetectorEvent } from './detector';

const pollMs = 150;
const responseTimeoutMs = 300;
const maxReplyBytes = 32;

export interface Helper {
  stdin: Writable;
  stdout: Readable;
  on(event: 'error' | 'close', listener: () => void): void;
  kill(signal: 'SIGKILL'): void;
}

export type HelperReply =
  | {
      state: 'muted' | 'unmuted' | 'unknown';
      reason: string;
      controlText?: string;
    }
  /** The binding is no longer valid. The check stays unknown for the run. */
  | { invalidate: string };

/** The fixed protocol of one platform's read-only mute helper. */
export interface HelperProtocol {
  id: string;
  label: string;
  kind?: MuteDetector['kind'];
  /** Every allowed reply line, without its newline. */
  replies: Readonly<Record<string, HelperReply>>;
  reasons: {
    stopped: string;
    permission: string;
    timeout: string;
    invalid: string;
    launchFailed: string;
  };
  /** Deadline for the first reply, which includes process start. */
  startupTimeoutMs?: number;
  /** First-response deadline for helpers that re-read after a cold start. */
  warmupTimeoutMs?: number;
  /** A known observation expires this long after its request began. */
  freshness?: { maxAgeMs: number; reason: string };
}

export interface HelperDetectorOptions {
  helperPath: string;
  /**
   * Fixed helper arguments for a supported selection, or the reason the
   * selection cannot be mapped to a platform device.
   */
  binding: { args: readonly string[] } | { unmapped: string };
  microphoneAllowed(): boolean;
  launch?(path: string, args: readonly string[]): Helper;
  monotonicNow?(): number;
  now?(): number;
}

function launchHelper(path: string, args: readonly string[]): Helper {
  return spawn(path, [...args], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

interface Run {
  child: Helper | null;
  firstReading: Promise<void>;
  ready(): void;
  closed?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

/**
 * A MuteDetector backed by a long-lived helper process. Main writes one `r`
 * per poll and accepts exactly one allowlisted line within the deadline.
 * Anything else ends the helper and reports unknown, never unmuted. The pipe
 * carries no audio and no device identity. See ADR 002.
 */
export function createHelperMuteDetector(
  protocol: HelperProtocol,
  {
    helperPath,
    binding,
    microphoneAllowed,
    launch = launchHelper,
    monotonicNow = () => performance.now(),
    now = Date.now,
  }: HelperDetectorOptions,
): MuteDetector {
  const { reasons, replies } = protocol;
  const { warmupTimeoutMs } = protocol;
  const startupTimeoutMs =
    warmupTimeoutMs ?? protocol.startupTimeoutMs ?? responseTimeoutMs;
  const listeners = new Set<(event: MuteDetectorEvent) => void>();
  let active: Run | null = null;
  let lastObservedAt = 0;

  function report(
    run: Run,
    state: 'muted' | 'unmuted' | 'unknown',
    reason: string,
    controlText?: string,
  ) {
    if (active !== run) return;
    lastObservedAt = Math.max(lastObservedAt, now());
    for (const listener of [...listeners]) {
      listener({
        type: 'observation',
        state,
        reason,
        observedAt: lastObservedAt,
        ...(controlText === undefined ? {} : { controlText }),
      });
    }
    run.ready();
  }

  function closeHelper(run: Run): void {
    clearTimeout(run.timer);
    clearTimeout(run.expiryTimer);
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
    let requestStartedAt = 0;
    let validUntil: number | null = null;
    let reply = '';
    let starting = true;
    const freshness = protocol.freshness;
    const helperFailed = () => {
      if (run.child === child) stopObserving(run, reasons.stopped);
    };
    const permissionLost = () => stopObserving(run, reasons.permission);
    const expired = () => stopObserving(run, reasons.timeout);
    const stale = () => {
      if (freshness) stopObserving(run, freshness.reason);
    };

    function poll(): void {
      if (validUntil !== null && monotonicNow() >= validUntil) {
        stale();
        return;
      }
      if (!microphoneAllowed()) {
        permissionLost();
        return;
      }
      const timeout = starting ? startupTimeoutMs : responseTimeoutMs;
      requestStartedAt = monotonicNow();
      deadline = requestStartedAt + timeout;
      run.timer = setTimeout(expired, timeout);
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
        stopObserving(run, reasons.invalid);
        return;
      }
      const receivedAt = monotonicNow();
      if (validUntil !== null && receivedAt >= validUntil) {
        stale();
        return;
      }
      if (receivedAt >= deadline) {
        expired();
        return;
      }
      reply += data;
      if (!reply.includes('\n')) return;
      if (!microphoneAllowed()) {
        permissionLost();
        return;
      }
      const line = reply;
      reply = '';
      deadline = null;
      clearTimeout(run.timer);
      // Exactly one line: the allowlisted code followed by a single newline.
      const code = line.endsWith('\n') ? line.slice(0, -1) : null;
      const outcome =
        code !== null && Object.hasOwn(replies, code) ? replies[code] : null;
      if (!outcome) {
        stopObserving(run, reasons.invalid);
        return;
      }
      if ('invalidate' in outcome) {
        stopObserving(run, outcome.invalidate);
        return;
      }
      const wasStarting = starting;
      starting = false;
      clearTimeout(run.expiryTimer);
      validUntil = null;
      if (freshness && outcome.state !== 'unknown') {
        validUntil = requestStartedAt + freshness.maxAgeMs;
        if (receivedAt >= validUntil) {
          validUntil = null;
          if (wasStarting && warmupTimeoutMs !== undefined) {
            // Process initialization shares the first request's clock. Keep the
            // binding, but require a fresh read before admitting any audio.
            report(run, 'unknown', freshness.reason);
            if (run.child === child) run.timer = setTimeout(poll, 0);
          } else {
            stale();
          }
          return;
        }
        run.expiryTimer = setTimeout(stale, validUntil - receivedAt);
      }
      report(run, outcome.state, outcome.reason, outcome.controlText);
      if (run.child === child) {
        // Leave time for the next reply before a slow reading expires.
        const delay =
          warmupTimeoutMs === undefined
            ? pollMs
            : Math.max(0, pollMs - (receivedAt - requestStartedAt));
        run.timer = setTimeout(poll, delay);
      }
    });
    poll();
  }

  return {
    id: protocol.id,
    kind: protocol.kind ?? 'system-microphone',
    label: protocol.label,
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
      if ('unmapped' in binding) {
        report(run, 'unknown', binding.unmapped);
      } else if (!microphoneAllowed()) {
        report(run, 'unknown', reasons.permission);
      } else {
        try {
          run.child = launch(helperPath, binding.args);
          watch(run, run.child);
        } catch {
          stopObserving(run, reasons.launchFailed);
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
