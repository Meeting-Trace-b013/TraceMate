/**
 * Recorder presence reporter (Task 3.3, FR-019, ADR 028). While a participant
 * is joined to a live meeting with recording consent, the main process tells
 * the server every five seconds whether this laptop is recording, paused (and
 * why) or idle, and tells it at once when that changes. The leader's panel
 * reads the result and shows No signal when the reports stop.
 *
 * Rules this module keeps:
 * - Presence is only information. Nothing here starts, pauses or stops the
 *   recorder or the upload queue. A slow, failed or rejected report changes
 *   nothing about recording (ADR 005: a missing heartbeat is not missing audio).
 * - One request in flight. A missed beat is never queued or repeated: the next
 *   one carries the state of that moment, and is scheduled from the start of
 *   the previous one, like the authorization poll (ADR 024).
 * - Only fixed codes, IDs and counts are reported or logged. The mute button
 *   text, device names, the token and the audio stay on this computer.
 */
import {
  recorderHeartbeatIntervalMs,
  type PauseReason,
  type RecordingHeartbeat,
} from '@tracemate/contracts';
import type { RecorderSnapshot, RecordingPauseReason } from '../../recorder';
import type { UploadScopeInput, UploadStatus } from '../../upload';
import type { UploadAccount } from '../account-service';
import type { ApiTransport } from '../api-client';

/** Default is the only Smart Mute mode (ADR 042). */
const liveMuteMode = 'default' satisfies RecordingHeartbeat['muteMode'];

/** One request may take at most this long, well under the report interval. */
export const presenceRequestTimeoutMs = 3_000;
/** A last report on Stop gets less time, because nobody waits for it. */
const finalRequestTimeoutMs = 2_000;

export interface PresenceScope extends UploadScopeInput {
  accountId: string;
}

export type PresenceLogEvent =
  | { event: 'sent'; kind: 'periodic' | 'change' | 'final' }
  | {
      event: 'failed';
      outcome:
        'network' | 'timeout' | 'configuration' | 'server_error' | 'rejected';
      httpStatus: number | null;
      code: string | null;
    }
  | {
      event: 'stopped';
      reason: 'consent_or_meeting' | 'not_found' | 'signed_out';
      httpStatus: number;
      code: string | null;
    };

export interface PresenceReporterOptions {
  transport: ApiTransport;
  account: () => Promise<UploadAccount | null>;
  recorder: {
    snapshot(accountId?: string | null): RecorderSnapshot;
    subscribe(listener: (snapshot: RecorderSnapshot) => void): () => void;
  };
  uploads: { status(scope: UploadScopeInput): Promise<UploadStatus> };
  intervalMs?: number;
  timeoutMs?: number;
  /** A monotonic clock in milliseconds. */
  now?: () => number;
  log?: (event: PresenceLogEvent) => void;
}

export interface PresenceReporter {
  /**
   * Begins reporting for a participant whose consent main has just verified,
   * with an immediate first report. A second scope replaces the first.
   */
  start(scope: PresenceScope): void;
  /**
   * Ends reporting: no timer, no request. A request in flight is cancelled.
   * With `final`, one last idle report is tried first (a user Stop), once,
   * with a short timeout and no retry.
   */
  stop(options?: { final?: boolean }): void;
  /** Stops reporting and releases the recorder subscription. */
  dispose(): void;
}

/**
 * The closest wire reason for an internal one. `authorization_unavailable`
 * exists only on the desktop: the recorder paused because it could not verify
 * recording authorization with the server, so it is reported as `permission_lost`.
 */
export function toWirePauseReason(reason: RecordingPauseReason): PauseReason {
  return reason === 'authorization_unavailable' ? 'permission_lost' : reason;
}

type Shape =
  | { status: 'idle' | 'recording'; pauseReason: null }
  | { status: 'paused'; pauseReason: PauseReason };

/**
 * What the recorder is doing now, in wire terms. A session that belongs to
 * another participant, and every state before or after capture, is idle. A
 * paused recorder without a reason cannot be reported, so it gives null.
 */
export function shapeOf(
  snapshot: RecorderSnapshot,
  participantId: string,
): Shape | null {
  const own = snapshot.session?.participantId === participantId;
  if (own && snapshot.status === 'recording')
    return { status: 'recording', pauseReason: null };
  if (own && snapshot.status === 'paused')
    return snapshot.pauseReason
      ? {
          status: 'paused',
          pauseReason: toWirePauseReason(snapshot.pauseReason),
        }
      : null;
  return { status: 'idle', pauseReason: null };
}

const shapeKey = (shape: Shape | null) =>
  shape ? `${shape.status}:${shape.pauseReason ?? ''}` : 'unreportable';

interface Run {
  scope: PresenceScope;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  /** The state changed while a request was in flight. Send again at once. */
  changed: boolean;
  /** The last observed state, to see when it changes. */
  key: string;
  abort: AbortController | null;
  /** The last counts read, kept if the queue cannot be read once. */
  counts: { saved: number; uploaded: number; waiting: number };
  /** The last failure class that was logged, so a long outage logs once. */
  loggedFailure: string | null;
  stopped: boolean;
}

export function createPresenceReporter({
  transport,
  account,
  recorder,
  uploads,
  intervalMs = recorderHeartbeatIntervalMs,
  timeoutMs = presenceRequestTimeoutMs,
  now = () => performance.now(),
  log = () => undefined,
}: PresenceReporterOptions): PresenceReporter {
  let run: Run | null = null;
  const unsubscribe = recorder.subscribe((snapshot) => {
    const current = run;
    // A stop is reported by `stop({ final })`, not as a state change.
    if (!current || current.stopped || snapshot.status === 'stopping') return;
    const key = shapeKey(
      shapeOf(readSnapshot(current), current.scope.participantId),
    );
    if (key === current.key) return;
    current.key = key;
    // A change goes out now. A request already in flight finishes first, then
    // one more report with the state of that moment follows at once.
    if (current.inFlight) current.changed = true;
    else void send(current, 'change');
  });

  function readSnapshot(target: Run): RecorderSnapshot {
    return recorder.snapshot(target.scope.accountId);
  }

  function emit(event: PresenceLogEvent): void {
    try {
      log(event);
    } catch {
      // A failed log write must not change anything else.
    }
  }

  function clearTimer(target: Run): void {
    if (target.timer !== null) clearTimeout(target.timer);
    target.timer = null;
  }

  function finish(target: Run): void {
    target.stopped = true;
    clearTimer(target);
    target.abort?.abort();
    target.abort = null;
    if (run === target) run = null;
  }

  async function readCounts(
    target: Run,
  ): Promise<{ saved: number; uploaded: number; waiting: number }> {
    try {
      const { saved, uploaded, waiting } = await uploads.status({
        meetingId: target.scope.meetingId,
        participantId: target.scope.participantId,
      });
      target.counts = { saved, uploaded, waiting };
    } catch {
      // Keep the last counts. A report must never wait for the queue.
    }
    return target.counts;
  }

  /** Builds this moment's report, or null when it cannot be valid. */
  async function build(
    target: Run,
    forceIdle: boolean,
  ): Promise<RecordingHeartbeat | null> {
    const shape = forceIdle
      ? ({ status: 'idle', pauseReason: null } as const)
      : shapeOf(readSnapshot(target), target.scope.participantId);
    if (!shape) return null;
    const counts = await readCounts(target);
    return {
      ...shape,
      muteMode: liveMuteMode,
      chunksSaved: counts.saved,
      chunksUploaded: counts.uploaded,
      chunksWaiting: counts.waiting,
    };
  }

  function schedule(target: Run, beganAt: number): void {
    if (target.stopped) return;
    clearTimer(target);
    // From the previous start, not the previous end, so the cadence holds.
    const delay = Math.max(0, beganAt + intervalMs - now());
    target.timer = setTimeout(() => {
      target.timer = null;
      if (!target.stopped) void send(target, 'periodic');
    }, delay);
    target.timer.unref?.();
  }

  function classify(
    target: Run,
    response: Awaited<ReturnType<ApiTransport>>,
  ): 'ok' | 'stop' | 'failed' {
    if (response.kind === 'ok') {
      target.loggedFailure = null;
      return 'ok';
    }
    if (response.kind === 'error') {
      const code = response.error?.code ?? null;
      const { status } = response;
      if (status === 403 || status === 409) {
        // Consent is no longer current, or the meeting is not live. Main's own
        // authorization check handles the recorder. Reporting just ends.
        emit({
          event: 'stopped',
          reason: 'consent_or_meeting',
          httpStatus: status,
          code,
        });
        return 'stop';
      }
      if (status === 404) {
        emit({
          event: 'stopped',
          reason: 'not_found',
          httpStatus: status,
          code,
        });
        return 'stop';
      }
      const outcome =
        status >= 500 || status === 429 ? 'server_error' : 'rejected';
      logFailure(target, outcome, status, code);
      return 'failed';
    }
    logFailure(
      target,
      response.kind,
      'status' in response ? (response.status ?? null) : null,
      null,
    );
    return 'failed';
  }

  function logFailure(
    target: Run,
    outcome: Extract<PresenceLogEvent, { event: 'failed' }>['outcome'],
    httpStatus: number | null,
    code: string | null,
  ): void {
    const key = `${outcome}:${httpStatus ?? ''}`;
    if (target.loggedFailure === key) return;
    target.loggedFailure = key;
    emit({ event: 'failed', outcome, httpStatus, code });
  }

  async function send(target: Run, kind: 'periodic' | 'change'): Promise<void> {
    if (target.stopped || target.inFlight) return;
    target.inFlight = true;
    target.changed = false;
    clearTimer(target);
    const beganAt = now();
    const controller = new AbortController();
    target.abort = controller;
    let outcome: 'ok' | 'stop' | 'failed' = 'failed';
    try {
      const current = await account();
      if (
        target.stopped ||
        !current?.isCurrent() ||
        current.userId !== target.scope.accountId
      ) {
        // Signed out or another account. Nothing is sent, and this ends.
        if (!target.stopped && !current)
          emit({
            event: 'stopped',
            reason: 'signed_out',
            httpStatus: 401,
            code: null,
          });
        if (!target.stopped) finish(target);
        return;
      }
      const report = await build(target, false);
      if (target.stopped) return;
      if (report) {
        const response = await transport({
          method: 'PUT',
          path: `/api/v1/meetings/${target.scope.meetingId}/participants/me/recording-presence`,
          token: current.accessToken,
          body: report,
          timeoutMs,
          signal: controller.signal,
        });
        if (target.stopped) return;
        if (response.kind === 'error' && response.status === 401) {
          // Same as any other rejected request: this sign-in has ended.
          emit({
            event: 'stopped',
            reason: 'signed_out',
            httpStatus: 401,
            code: response.error?.code ?? null,
          });
          finish(target);
          await current.reject();
          return;
        }
        outcome = classify(target, response);
        if (outcome === 'ok') emit({ event: 'sent', kind });
      }
    } catch {
      // The report is lost. The next one carries the current state.
    } finally {
      target.inFlight = false;
      if (target.abort === controller) target.abort = null;
    }
    if (target.stopped) return;
    if (outcome === 'stop') {
      finish(target);
      return;
    }
    if (target.changed) void send(target, 'change');
    else schedule(target, beganAt);
  }

  async function sendFinal(scope: PresenceScope): Promise<void> {
    try {
      const current = await account();
      if (!current?.isCurrent() || current.userId !== scope.accountId) return;
      const counts = await uploads
        .status({
          meetingId: scope.meetingId,
          participantId: scope.participantId,
        })
        .catch(() => null);
      const report: RecordingHeartbeat = {
        status: 'idle',
        pauseReason: null,
        muteMode: liveMuteMode,
        chunksSaved: counts?.saved ?? 0,
        chunksUploaded: counts?.uploaded ?? 0,
        chunksWaiting: counts?.waiting ?? 0,
      };
      // Recording began again meanwhile, and its own reports are newer.
      if (run) return;
      const response = await transport({
        method: 'PUT',
        path: `/api/v1/meetings/${scope.meetingId}/participants/me/recording-presence`,
        token: current.accessToken,
        body: report,
        timeoutMs: finalRequestTimeoutMs,
      });
      if (response.kind === 'ok') emit({ event: 'sent', kind: 'final' });
    } catch {
      // Best effort only.
    }
  }

  return {
    start(scope) {
      if (run) finish(run);
      const target: Run = {
        scope,
        timer: null,
        inFlight: false,
        changed: false,
        key: '',
        abort: null,
        counts: { saved: 0, uploaded: 0, waiting: 0 },
        loggedFailure: null,
        stopped: false,
      };
      target.key = shapeKey(shapeOf(readSnapshot(target), scope.participantId));
      run = target;
      void send(target, 'periodic');
    },
    stop(options) {
      const target = run;
      if (!target) return;
      const { scope } = target;
      finish(target);
      if (options?.final) void sendFinal(scope);
    },
    dispose() {
      unsubscribe();
      if (run) finish(run);
    },
  };
}
