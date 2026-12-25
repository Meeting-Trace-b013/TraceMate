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
      /** The app was briefly too busy to read. See `holdMs`. */
      transient?: true;
      /** Lets a known reading stand this long from its request instead. */
      holdMs?: number;
      /** The user is not in a call, or the app can never be read. */
      endsMute?: true;
    }
  /** The binding is no longer valid. This helper ends. See `restarts`. */
  | { invalidate: string; endsMute?: true };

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
  /**
   * When set, a slow read reports unknown but keeps the helper and its binding.
   * The late reply is discarded and polling continues. A helper silent for
   * this long after the request is ended. Without it, one slow read ends the
   * check for the run.
   */
  slowReadLimitMs?: number;
  /**
   * How long after its request a known reading may stand while the app is too
   * busy to answer. Only transient and late replies are bridged. Every other
   * reply applies at once. Defaults to the freshness limit.
   */
  holdMs?: number;
  /**
   * Starts a new helper after one ended, except when the microphone
   * permission is gone. A meeting app replaces its window when the user joins,
   * restores or reopens it, so one lost binding must not end the check for the
   * recording. Without it, the check stays unknown for the run.
   */
  restarts?: true;
  /**
   * The reason shown while a mute stands although the app cannot be read. A
   * mute lasts until the app shows the microphone on, or until `endsMute`
   * replies have lasted `muteEndsAfterMs`. Without it, an unreadable app is
   * unknown at once, which records (ADR 042, M9).
   */
  keptMuteReason?: string;
}

/** Apps drop their window for a moment when sharing or full screen starts. */
const muteEndsAfterMs = 2_000;

/** Waits before a new helper. A reading that follows starts them over. */
const restartDelaysMs = [250, 500, 1_000, 2_000, 5_000] as const;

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
  /** Helpers that ended since the last reading. */
  failures: number;
  /** The last known reading was a mute that nothing has ended. */
  muted: boolean;
  /** When the current unbroken series of `endsMute` replies began. */
  endingSince: number | null;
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
    endsMute = false,
  ) {
    if (active !== run) return;
    if (state === 'unknown' && keepsMute(run, endsMute)) {
      state = 'muted';
      reason = protocol.keptMuteReason!;
      controlText = undefined;
    } else {
      run.muted = state === 'muted';
      run.endingSince = null;
    }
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

  function keepsMute(run: Run, endsMute: boolean): boolean {
    if (protocol.keptMuteReason === undefined || !run.muted) return false;
    if (!endsMute) {
      run.endingSince = null;
      return true;
    }
    run.endingSince ??= monotonicNow();
    return monotonicNow() - run.endingSince < muteEndsAfterMs;
  }

  function closeHelper(run: Run): void {
    clearTimeout(run.timer);
    clearTimeout(run.expiryTimer);
    const child = run.child;
    run.child = null;
    child?.kill('SIGKILL');
  }

  function stopObserving(run: Run, reason: string, endsMute = false): void {
    closeHelper(run);
    // Without the microphone permission no later reading can end the mute.
    if (reason === reasons.permission) run.muted = false;
    report(run, 'unknown', reason, undefined, endsMute);
    // A listener may have stopped the detector.
    if (!protocol.restarts || active !== run || reason === reasons.permission)
      return;
    const delay =
      restartDelaysMs[Math.min(run.failures, restartDelaysMs.length - 1)];
    run.failures += 1;
    run.timer = setTimeout(() => open(run), delay);
  }

  function open(run: Run): void {
    if ('unmapped' in binding) {
      report(run, 'unknown', binding.unmapped);
    } else if (!microphoneAllowed()) {
      run.muted = false;
      report(run, 'unknown', reasons.permission);
    } else {
      try {
        run.child = launch(helperPath, binding.args);
        watch(run, run.child);
      } catch {
        stopObserving(run, reasons.launchFailed);
      }
    }
  }

  function watch(run: Run, child: Helper): void {
    let deadline: number | null = null;
    let requestStartedAt = 0;
    let validUntil: number | null = null;
    let knownAt = 0;
    let reply = '';
    let starting = true;
    let late = false;
    const slowReadLimitMs = protocol.slowReadLimitMs;
    const freshness = protocol.freshness;
    const helperFailed = () => {
      if (run.child === child) stopObserving(run, reasons.stopped);
    };
    const permissionLost = () => stopObserving(run, reasons.permission);
    const forgetReading = () => {
      clearTimeout(run.expiryTimer);
      validUntil = null;
    };
    const expired = () => {
      const remaining =
        slowReadLimitMs === undefined
          ? 0
          : requestStartedAt + slowReadLimitMs - monotonicNow();
      if (late || remaining <= 0) {
        stopObserving(run, reasons.timeout);
        return;
      }
      late = true;
      clearTimeout(run.timer);
      run.timer = setTimeout(expired, remaining);
      // A held reading stands until its own expiry timer.
      if (validUntil === null) report(run, 'unknown', reasons.timeout);
    };
    const stale = () => {
      if (!freshness) return;
      if (slowReadLimitMs === undefined) {
        stopObserving(run, freshness.reason);
        return;
      }
      forgetReading();
      report(run, 'unknown', freshness.reason);
    };

    function poll(): void {
      if (validUntil !== null && monotonicNow() >= validUntil) {
        stale();
        if (run.child !== child) return;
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
        if (run.child !== child) return;
      }
      if (!late && receivedAt >= deadline) {
        expired();
        if (run.child !== child) return;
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
        stopObserving(run, outcome.invalidate, outcome.endsMute);
        return;
      }
      run.failures = 0;
      const wasStarting = starting;
      starting = false;
      const wasLate = late;
      late = false;
      if (
        (wasLate && outcome.state !== 'muted') ||
        (outcome.transient && validUntil !== null)
      ) {
        // Too old to use, or no reading at all. A held reading still expires.
        if (outcome.holdMs !== undefined && validUntil !== null) {
          validUntil = Math.max(validUntil, knownAt + outcome.holdMs);
          clearTimeout(run.expiryTimer);
          run.expiryTimer = setTimeout(stale, validUntil - receivedAt);
        }
        run.timer = setTimeout(poll, pollMs);
        return;
      }
      forgetReading();
      if (wasLate) {
        // A late mute still pauses. The next request refreshes it.
        report(
          run,
          outcome.state,
          outcome.reason,
          outcome.controlText,
          outcome.endsMute,
        );
        if (run.child === child) run.timer = setTimeout(poll, pollMs);
        return;
      }
      if (freshness && outcome.state !== 'unknown') {
        knownAt = requestStartedAt;
        validUntil = knownAt + (protocol.holdMs ?? freshness.maxAgeMs);
        if (receivedAt >= requestStartedAt + freshness.maxAgeMs) {
          if (wasStarting && warmupTimeoutMs !== undefined) {
            // Process initialization shares the first request's clock. Keep the
            // binding, but require a fresh read before admitting any audio.
            forgetReading();
            report(run, 'unknown', freshness.reason);
            if (run.child === child) run.timer = setTimeout(poll, 0);
          } else {
            stale();
            if (run.child === child) run.timer = setTimeout(poll, pollMs);
          }
          return;
        }
        run.expiryTimer = setTimeout(stale, validUntil - receivedAt);
      }
      report(
        run,
        outcome.state,
        outcome.reason,
        outcome.controlText,
        outcome.endsMute,
      );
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
        failures: 0,
        muted: false,
        endingSince: null,
      };
      active = run;
      open(run);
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
