import type { MuteDetectorKind, MuteState } from '../../recording-policy';
import type { MuteDetector, MuteDetectorEvent } from './detector';

/** One timed step of a script, relative to the previous step. */
export interface ScriptStep {
  afterMs: number;
  event:
    | { type: 'observation'; state: MuteState; controlText?: string | null }
    | { type: 'unavailable'; reason?: string }
    | { type: 'error' };
}

export interface ScriptedDetectorOptions {
  id: string;
  kind: MuteDetectorKind;
  label?: string;
  /** Makes `start()` reject, as a detector that cannot launch would. */
  failStart?: boolean;
  now?: () => number;
}

/**
 * A detector driven by tests and demos instead of a platform. It follows the
 * MuteDetector contract: it emits only while started and never after stop.
 */
export interface ScriptedDetector extends MuteDetector {
  readonly running: boolean;
  readonly startCount: number;
  readonly stopCount: number;
  report(state: MuteState, controlText?: string | null): void;
  unavailable(reason?: string): void;
  fail(): void;
  /** Sends a raw, possibly malformed event, to test validation. */
  emitRaw(event: unknown): void;
  /** Plays timed steps with `setTimeout`. Stopping cancels the rest. */
  play(steps: readonly ScriptStep[]): void;
}

const reasons: Record<MuteState, string> = {
  muted: 'The scripted check reports muted.',
  unmuted: 'The scripted check reports unmuted.',
  unknown: 'The scripted check cannot tell.',
};

export function createScriptedDetector(
  options: ScriptedDetectorOptions,
): ScriptedDetector {
  const now = options.now ?? Date.now;
  const listeners = new Set<(event: MuteDetectorEvent) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let running = false;
  let startCount = 0;
  let stopCount = 0;

  function emit(event: unknown): void {
    if (!running) return;
    for (const listener of [...listeners]) {
      listener(event as MuteDetectorEvent);
    }
  }

  function send(step: ScriptStep['event']): void {
    const observedAt = now();
    switch (step.type) {
      case 'observation':
        emit({
          type: 'observation',
          state: step.state,
          reason: reasons[step.state],
          observedAt,
          controlText: step.controlText ?? null,
        });
        return;
      case 'unavailable':
        emit({
          type: 'unavailable',
          reason: step.reason ?? 'The scripted source is unavailable.',
          observedAt,
        });
        return;
      case 'error':
        emit({
          type: 'error',
          error: new Error('Scripted failure'),
          observedAt,
        });
    }
  }

  function cancelTimers(): void {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  return {
    id: options.id,
    kind: options.kind,
    label: options.label ?? options.id,
    get running() {
      return running;
    },
    get startCount() {
      return startCount;
    },
    get stopCount() {
      return stopCount;
    },
    async start() {
      startCount += 1;
      if (options.failStart) throw new Error('Scripted start failure');
      running = true;
    },
    async stop() {
      stopCount += 1;
      running = false;
      cancelTimers();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report: (state, controlText) =>
      send({ type: 'observation', state, controlText }),
    unavailable: (reason) => send({ type: 'unavailable', reason }),
    fail: () => send({ type: 'error' }),
    emitRaw: emit,
    play(steps) {
      let at = 0;
      for (const step of steps) {
        at += step.afterMs;
        const timer = setTimeout(() => {
          timers.delete(timer);
          send(step.event);
        }, at);
        timers.add(timer);
      }
    },
  };
}
