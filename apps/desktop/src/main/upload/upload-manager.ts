/**
 * The upload queue (Task 3.6, ADR 027). It sends each saved chunk to the API
 * as soon as it is written and rebuilds itself from the SQLite journal after a
 * restart. It runs in the main process beside the recorder and never calls
 * it: uploading cannot start, pause or slow the microphone.
 *
 * Rules, in the order they are checked before every send:
 *   1. The signed-in account and pinned API origin match the queue's scope.
 *   2. The server still shows this participant in the meeting.
 *   3. An API recording session is open and mapped to the local session.
 *   4. The chunk's file exists and its length and SHA-256 match the journal.
 * Consent is not checked here (ADR 037, FEAT-03). The recorder saves a chunk
 * only after a later check still found consent granted, and the server judges
 * each chunk by the consent window it was captured in. So audio captured
 * before a withdrawal still uploads after it, one recorded after a new grant
 * goes into the same API session, and a chunk the server refuses as outside
 * every window fails alone. A withdrawal never waits for the queue: capture
 * stops first, and the withdrawal is delivered on its own (consent-outbox).
 * One upload is in flight per participant, in API sequence order. A transient
 * failure stops that participant's queue until its backoff ends, so chunks
 * never overtake each other.
 *
 * The queue also seals each API session's manifest (ADR 027 proposal 4): only
 * once the server says the meeting has ended, no local session of the
 * participant is open or awaiting recovery and no chunk is still being
 * written. The manifest is computed once and resent unchanged. When the
 * microphone stayed muted for the whole meeting there is no session to seal,
 * so after the end the queue tells the server that nothing was recorded.
 *
 * Retry now for refused audio (REC-06) runs in the same one-at-a-time pass:
 * the queue reads the server's records for the attendance, checks the
 * recording against them (recovery.ts) and only then goes on. Without an
 * answer nothing changes, and the queue asks again.
 */
import { randomUUID } from 'node:crypto';
import type {
  OwnAttendance,
  RecordingFinalize,
  RecordingSessionCreate,
} from '@tracemate/contracts';
import type { DesktopResult } from '../../bridge';
import {
  idleUploadStatus,
  type UploadPhase,
  type UploadReason,
  type UploadRecovery,
  type UploadScopeInput,
  type UploadStatus,
} from '../../upload';
import type { UploadAccount } from '../account-service';
import type { ApiResponse, ApiTransport } from '../api-client';
import { isRecordingEvidence, planRecovery } from './recovery';
import {
  classifyChunkResponse,
  classifyOpenResponse,
  classifySealResponse,
  defaultBackoff,
  isStalled,
  nextRetryDelayMs,
  parseRetryAfter,
  type BackoffSettings,
} from './retry-policy';
import type {
  ManifestRow,
  QueuedChunk,
  UploadJournal,
  UploadScope,
} from './upload-journal';

/** What the log may hold: IDs, sequence numbers, counts and codes. */
export interface UploadLogEvent {
  event:
    | 'uploaded'
    | 'replayed'
    | 'retry'
    | 'chunk_failed'
    | 'session_opened'
    | 'session_blocked'
    | 'gated'
    | 'signed_out'
    | 'sealed'
    | 'seal_retry'
    | 'seal_blocked'
    | 'no_audio_confirmed'
    | 'no_audio_retry'
    | 'no_audio_refused'
    | 'recovery'
    | 'recovery_retry'
    | 'recovery_refused'
    | 'meeting_deleted';
  sessionId?: string;
  apiSessionId?: string;
  expectedChunkCount?: number;
  gapCount?: number;
  /** Recordings whose start a recovery corrected, and chunks it queued. */
  corrected?: number;
  requeued?: number;
  sequence?: number;
  apiSequence?: number;
  httpStatus?: number;
  reason?: UploadReason;
  /** The API's error code, when it is a plain code label (FIX-03). */
  code?: string;
  attempts?: number;
  delayMs?: number;
}

/** Only fixed lowercase code labels reach the log, never server text. */
function safeErrorCode(code: unknown): { code?: string } {
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/u.test(code)
    ? { code }
    : {};
}

export interface UploadManagerOptions {
  /** The pinned API origin. Null disables the queue. */
  apiOrigin: string | null;
  journal: () => Promise<UploadJournal>;
  accounts: {
    current(): Promise<UploadAccount | null>;
    attendance(
      meetingId: string,
      signal: AbortSignal,
    ): Promise<DesktopResult<OwnAttendance>>;
  };
  transport: ApiTransport;
  now?: () => number;
  random?: () => number;
  newKey?: () => string;
  backoff?: BackoffSettings;
  /** Participants uploading at once. The API has eight slots in all. */
  maxActiveScopes?: number;
  /** How long an attendance check stays fresh. */
  consentRecheckMs?: number;
  chunkTimeoutMs?: number;
  openTimeoutMs?: number;
  onStatus?: (status: UploadStatus) => void;
  log?: (event: UploadLogEvent) => void;
  /**
   * Clock alignment (Task 3.7, ADR 010): milliseconds to wait before using a
   * live local session's start, because it is still the laptop's own clock
   * and a measured start may replace it. Null when nothing is pending.
   */
  clockPending?: (localSessionId: string) => number | null;
  /**
   * The server answered 410 `meeting_deleted` for this participant's meeting
   * (FR-048, ADR 043). The queue stops; the caller removes the local copy.
   */
  onMeetingDeleted?: (scope: UploadScope) => void;
}

export interface UploadManager {
  /** Rebuilds the queue from the journal. Call once the journal is open. */
  start(): Promise<void>;
  /** A chunk was saved. Returns at once. Never awaits the network. */
  notifyChunk(sessionId: string): void;
  /** A local recording session closed. Its manifest may now be due. */
  notifyRecordingStopped(sessionId: string): void;
  /**
   * A meeting changed on the server, or any of them (null). A recording that
   * only waits for its meeting to end asks again now and closes if it has.
   */
  meetingsChanged(meetingId: string | null): void;
  /**
   * A sign-in, sign-out or account switch is starting. Blocks every send and
   * aborts every request in flight, synchronously, until `accountChanged`.
   */
  suspend(): void;
  /** The account change finished. Rebuilds the queue for whoever is signed in. */
  accountChanged(): void;
  /** The account the queue last served, for synchronous gating. */
  currentAccountId(): string | null;
  /** A hint that the network may be back. Retries sooner. */
  hintNetworkOnline(): void;
  /**
   * Retry now: clears waiting delays for this participant. Refused audio is
   * first checked with the server; the answer comes once that has ended.
   */
  retryNow(scope: UploadScopeInput): Promise<UploadStatus>;
  status(scope: UploadScopeInput): Promise<UploadStatus>;
  dispose(): void;
}

interface ScopeState {
  scope: UploadScope;
  running: boolean;
  rerun: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  timerAt: number | null;
  abort: AbortController | null;
  /** A reason uploads are paused that is not stored in the journal. */
  gate: UploadReason | null;
  offline: boolean;
  uploading: boolean;
  lastValidatedAt: number | null;
  /** The meeting status at the last attendance read said it had ended. */
  meetingEnded: boolean;
  /** Consecutive sealing failures, for backoff. */
  sealFailures: number;
  /** Consecutive failures to say that nothing was recorded, for backoff. */
  noAudioFailures: number;
  /** The server refused that. It is not asked again in this run. */
  noAudioRefused: boolean;
  /** The Leader deleted the meeting (FR-048): nothing is ever sent again. */
  deleted: boolean;
  /** When refused audio is to be checked with the server, if it was asked. */
  recoveryAt: number | null;
  recoveryFailures: number;
  /** What the last check found, until the next one. */
  recovery: Exclude<UploadRecovery, 'available'>;
  /** Callers of Retry now waiting for the check to end. */
  recoveryWaiters: (() => void)[];
}

const maxRetryNowSpacingMs = 2_000;

/**
 * A chunk can end a moment after the server's clock when the two clocks differ
 * slightly, and the server answers 422 `invalid_recording_timing`. The same
 * bytes pass once its time catches up, so a timing rejection gets this many
 * attempts (about 15 to 30 seconds with the default backoff) before it counts
 * as permanent.
 */
const timingAttempts = 5;

function scopeKey(scope: UploadScope): string {
  return `${scope.apiOrigin}|${scope.accountId}|${scope.meetingId}|${scope.participantId}`;
}

function isChunkReceipt(
  value: unknown,
  expected: { sessionId: string; sequence: number; sha256: string },
): value is { receivedAt: string } {
  if (!value || typeof value !== 'object') return false;
  const body = value as Record<string, unknown>;
  return (
    body.sessionId === expected.sessionId &&
    body.sequence === expected.sequence &&
    body.sha256 === expected.sha256 &&
    typeof body.receivedAt === 'string'
  );
}

/** The sealing answer for this session, with the count that was sent. */
function isSealedStatus(
  value: unknown,
  apiSessionId: string,
  expectedChunkCount: number,
): boolean {
  if (!value || typeof value !== 'object') return false;
  const session = (value as { session?: Record<string, unknown> }).session;
  return (
    session?.id === apiSessionId &&
    session.status === 'finalized' &&
    session.expectedChunkCount === expectedChunkCount
  );
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function createUploadManager(
  options: UploadManagerOptions,
): UploadManager {
  const {
    apiOrigin,
    transport,
    accounts,
    now = () => Date.now(),
    random = Math.random,
    newKey = () => randomUUID(),
    backoff = defaultBackoff,
    maxActiveScopes = 2,
    consentRecheckMs = 60_000,
    chunkTimeoutMs = 30_000,
    openTimeoutMs = 15_000,
    onStatus,
    log,
    clockPending,
  } = options;

  const states = new Map<string, ScopeState>();
  const waiters: (() => void)[] = [];
  let journalRef: UploadJournal | null = null;
  let activeScopes = 0;
  let generation = 0;
  let disposed = false;
  let lastOnlineHintAt = Number.NEGATIVE_INFINITY;
  const pendingNotify = new Set<string>();
  const stoppedNotify = new Set<string>();
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  let knownAccountId: string | null = null;
  let suspended = false;

  const emitLog = (event: UploadLogEvent) => {
    try {
      log?.(event);
    } catch {
      // Logging must never affect uploads.
    }
  };

  function stateFor(scope: UploadScope): ScopeState {
    const key = scopeKey(scope);
    let state = states.get(key);
    if (!state) {
      state = {
        scope,
        running: false,
        rerun: false,
        timer: null,
        timerAt: null,
        abort: null,
        gate: null,
        offline: false,
        uploading: false,
        lastValidatedAt: null,
        meetingEnded: false,
        sealFailures: 0,
        noAudioFailures: 0,
        noAudioRefused: false,
        deleted: false,
        recoveryAt: null,
        recoveryFailures: 0,
        recovery: 'none',
        recoveryWaiters: [],
      };
      states.set(key, state);
    }
    return state;
  }

  function clearTimer(state: ScopeState) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    state.timerAt = null;
  }

  function schedule(state: ScopeState, delayMs: number) {
    if (disposed) return;
    clearTimer(state);
    const wait = Math.max(0, Math.round(delayMs));
    state.timerAt = now() + wait;
    state.timer = setTimeout(() => {
      state.timer = null;
      state.timerAt = null;
      void drain(state);
    }, wait);
    state.timer.unref?.();
  }

  /** Wakes the scope within `delayMs`, keeping an earlier wake-up if one is set. */
  function scheduleNoLater(state: ScopeState, delayMs: number) {
    if (state.timerAt !== null && state.timerAt <= now() + delayMs) return;
    schedule(state, delayMs);
  }

  function statusOf(
    scopeInput: UploadScopeInput,
    accountId: string,
  ): UploadStatus {
    const journal = journalRef;
    if (!journal || !apiOrigin) return idleUploadStatus(scopeInput);
    const scope: UploadScope = {
      apiOrigin,
      accountId,
      meetingId: scopeInput.meetingId,
      participantId: scopeInput.participantId,
    };
    const state = states.get(scopeKey(scope));
    const counts = journal.counts(scope);
    const session = journal.session(scope);
    let { waiting, failed } = counts;
    const { seal, sealReason } = journal.sealState(scope);
    let phase: UploadPhase;
    let reason: UploadReason | null = null;

    // A refused manifest has its own line. A 403 or 404 refusal blocks the
    // session too, but with every chunk settled no upload is shown as blocked.
    if (
      session?.blockedReason &&
      (waiting > 0 || failed > 0 || seal !== 'blocked')
    ) {
      // The session will not send again. Its unsent chunks are not "waiting".
      failed += waiting;
      waiting = 0;
      phase = 'blocked';
      reason = session.blockedReason;
    } else if (state?.gate) {
      phase = 'blocked';
      reason = state.gate;
    } else if (waiting > 0 && state?.offline) {
      phase = 'offline';
      reason = counts.headError ?? 'offline';
    } else if (waiting > 0 && counts.headAttempts > 0) {
      phase = 'retrying';
      reason = counts.headError ?? 'server_unavailable';
    } else if (state?.uploading) {
      phase = 'uploading';
    } else if (waiting > 0) {
      phase = 'waiting';
    } else if (failed > 0) {
      phase = 'failed';
      reason = counts.failedReason;
    } else {
      phase = 'idle';
    }
    if (phase !== 'failed' && failed > 0 && reason === null) {
      reason = counts.failedReason;
    }
    const stalled =
      waiting > 0 &&
      isStalled(counts.headAttempts, backoff) &&
      phase !== 'blocked';
    return {
      meetingId: scope.meetingId,
      participantId: scope.participantId,
      saved: counts.saved,
      uploaded: counts.uploaded,
      waiting,
      failed,
      phase,
      stalled,
      reason,
      retryInMs: state?.timerAt ? Math.max(0, state.timerAt - now()) : null,
      lastUploadedAt: counts.lastUploadedAt,
      seal,
      sealReason,
      recovery: !journal.recoverable(scope)
        ? 'none'
        : !state || state.recovery === 'none'
          ? 'available'
          : state.recovery,
    };
  }

  function emit(state: ScopeState) {
    // Only the signed-in account's queue is ever reported.
    if (!onStatus || state.scope.accountId !== knownAccountId) return;
    try {
      onStatus(statusOf(state.scope, state.scope.accountId));
    } catch {
      // A failed status read must not stop an upload.
    }
  }

  async function acquire() {
    if (activeScopes < maxActiveScopes) {
      activeScopes += 1;
      return;
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
  }

  function release() {
    const next = waiters.shift();
    if (next) next();
    else activeScopes = Math.max(0, activeScopes - 1);
  }

  /** The check ended, or cannot run now: Retry now can answer. */
  function recoveryEnded(state: ScopeState) {
    for (const resolve of state.recoveryWaiters.splice(0)) resolve();
  }

  const recoveryDue = (state: ScopeState) =>
    state.recoveryAt !== null && state.recoveryAt <= now();

  async function drain(state: ScopeState): Promise<void> {
    if (disposed) {
      recoveryEnded(state);
      return;
    }
    if (state.running) {
      state.rerun = true;
      return;
    }
    state.running = true;
    await acquire();
    try {
      do {
        state.rerun = false;
        await pass(state);
      } while (state.rerun && !disposed);
    } catch {
      // The next trigger retries. Nothing here may stop the recorder.
      state.uploading = false;
    } finally {
      state.running = false;
      state.uploading = false;
      recoveryEnded(state);
      release();
      afterPass(state);
    }
  }

  function afterPass(state: ScopeState) {
    emit(state);
    const journal = journalRef;
    if (!journal || disposed || state.gate) return;
    if (state.recoveryAt !== null && !suspended)
      scheduleNoLater(state, Math.max(1_000, state.recoveryAt - now()));
    try {
      if (journal.session(state.scope)?.blockedReason) return;
      const head = journal.head(state.scope);
      if (head?.nextAttemptAt)
        scheduleNoLater(state, Math.max(0, head.nextAttemptAt - now()));
    } catch {
      // Re-evaluated on the next trigger.
    }
  }

  /** True while this pass may still use the network for the scope. */
  function allowed(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    pass: number,
  ): boolean {
    return (
      !disposed &&
      !suspended &&
      pass === generation &&
      !signal.aborted &&
      account.isCurrent() &&
      account.userId === state.scope.accountId
    );
  }

  async function pass(state: ScopeState): Promise<void> {
    const journal = journalRef;
    const { scope } = state;
    if (
      !journal ||
      !apiOrigin ||
      scope.apiOrigin !== apiOrigin ||
      suspended ||
      state.deleted
    )
      return;
    const passGeneration = generation;
    const account = await accounts.current();
    if (
      !account ||
      !account.isCurrent() ||
      account.userId !== scope.accountId
    ) {
      state.gate = 'signed_out';
      state.recoveryAt = null;
      emitLog({ event: 'signed_out' });
      return;
    }
    knownAccountId = account.userId;
    if (state.gate === 'signed_out') state.gate = null;
    const controller = new AbortController();
    state.abort = controller;
    const signal = controller.signal;
    const ok = () => allowed(state, account, signal, passGeneration);

    try {
      journal.enqueue(scope.apiOrigin, scope.accountId);
      if (recoveryDue(state)) {
        await recoverRefused(state, account, signal, ok);
        recoveryEnded(state);
      }
      await sendChunks(state, account, signal, ok);
      await sealIfDue(state, account, signal, ok);
      await confirmNoAudioIfDue(state, account, signal, ok);
    } finally {
      if (state.abort === controller) state.abort = null;
    }
  }

  /**
   * Checks refused audio with the server and puts right what its records
   * support (REC-06). Nothing on this computer changes before the answer is
   * here, and then in one step, so an interruption at any point leaves the
   * recording either blocked as it was or ready to send.
   */
  async function recoverRefused(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    ok: () => boolean,
  ): Promise<void> {
    const journal = journalRef;
    const { scope } = state;
    if (!journal || !ok()) return;
    state.recoveryAt = null;
    if (!journal.recoverable(scope)) return;
    const response = await transport({
      method: 'GET',
      path: `/api/v1/participants/${scope.participantId}/recording-evidence`,
      token: account.accessToken,
      timeoutMs: openTimeoutMs,
      signal,
    });
    if (!ok()) return;

    if (response.kind === 'ok' && isRecordingEvidence(response.body, scope)) {
      const evidence = response.body;
      const plan = journal.recover(scope, (found) =>
        planRecovery(found, evidence),
      );
      state.recoveryFailures = 0;
      state.offline = false;
      state.recovery =
        !plan || plan.outcome === 'release'
          ? 'none'
          : plan.outcome === 'refuse'
            ? 'refused'
            : 'recording';
      emitLog({
        event: 'recovery',
        ...(plan?.reason ? { reason: plan.reason } : {}),
        corrected: plan?.moves.length ?? 0,
        requeued: plan?.requeue.length ?? 0,
      });
      emit(state);
      return;
    }

    if (response.kind === 'error') {
      const logged = safeErrorCode(response.error?.code);
      if (response.status === 410) {
        meetingDeleted(state, response.status);
        return;
      }
      if (response.status === 401) {
        state.gate = 'signed_out';
        emitLog({ event: 'signed_out', httpStatus: 401 });
        await account.reject();
        return;
      }
      if (![408, 429].includes(response.status) && response.status < 500) {
        // This person may not upload here, or the server is older than the
        // check. Either way nothing supports a change.
        state.recovery = 'refused';
        emitLog({
          event: 'recovery_refused',
          httpStatus: response.status,
          ...logged,
        });
        emit(state);
        return;
      }
    }
    state.recoveryFailures += 1;
    const delay = nextRetryDelayMs(
      state.recoveryFailures,
      random,
      backoff,
      response.kind === 'error'
        ? parseRetryAfter(response.retryAfter, now())
        : null,
    );
    state.recovery = 'unreachable';
    state.recoveryAt = now() + delay;
    scheduleNoLater(state, delay);
    emitLog({
      event: 'recovery_retry',
      reason: response.kind === 'network' ? 'offline' : 'server_unavailable',
      attempts: state.recoveryFailures,
      delayMs: delay,
      ...(response.kind === 'error' ? { httpStatus: response.status } : {}),
    });
    emit(state);
  }

  /** Sends queued chunks in order until there is nothing to send now. */
  async function sendChunks(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    ok: () => boolean,
  ): Promise<void> {
    const journal = journalRef;
    const { scope } = state;
    if (!journal) return;
    for (;;) {
      if (!ok()) return;
      if (recoveryDue(state)) {
        state.rerun = true;
        return;
      }
      const session0 = journal.session(scope);
      if (session0?.blockedReason) return;
      const head = journal.head(scope);
      if (!head) return;
      if (head.nextAttemptAt !== null && head.nextAttemptAt > now()) return;

      // 2. The attendance, re-read after a restart or a long pause.
      const consent = await revalidate(state, account, signal, head);
      if (consent !== 'ok' || !ok()) return;

      // A start from the laptop's own clock may still become a measured one.
      // Nothing that uses it is sent until then, or until the wait ends.
      const clockWait = clockPending?.(head.sessionId) ?? null;
      if (clockWait !== null) {
        scheduleNoLater(state, clockWait);
        return;
      }

      // 3. The API session.
      const session = await ensureSession(state, account, signal, head);
      if (!session || !ok()) return;

      // 4. The file.
      const file = await journal.readVerified(head);
      if (!ok()) return;
      if (!file.ok) {
        journal.markFileState(
          head,
          file.reason === 'file_missing' ? 'missing' : 'corrupt',
        );
        journal.failChunk(head, file.reason);
        emitLog({
          event: 'chunk_failed',
          sessionId: head.sessionId,
          sequence: head.sequence,
          apiSequence: head.apiSequence,
          reason: file.reason,
        });
        emit(state);
        continue;
      }

      // Read now, not with the queue row: the start may have been corrected
      // while the requests above were on their way.
      const offset =
        Date.parse(journal.localStart(head.sessionId) ?? '') -
        Date.parse(session.startedAt) +
        head.startOffsetMs;
      if (!Number.isSafeInteger(offset) || offset < 0) {
        journal.failChunk(head, 'timing_rejected');
        emit(state);
        continue;
      }

      state.uploading = true;
      emit(state);
      const response = await transport({
        method: 'PUT',
        path: `/api/v1/recording-sessions/${session.apiSessionId}/chunks/${head.apiSequence}`,
        token: account.accessToken,
        binaryBody: file.bytes,
        headers: {
          'x-chunk-sha256': head.sha256,
          'x-chunk-start-ms': String(offset),
          'x-chunk-duration-ms': String(head.durationMs),
        },
        timeoutMs: chunkTimeoutMs,
        signal,
      });
      state.uploading = false;
      if (signal.aborted) return;
      const outcome = await handleChunkResponse(
        state,
        account,
        head,
        session.apiSessionId ?? '',
        response,
      );
      if (outcome === 'stop') return;
    }
  }

  /** Seals the manifest once it is due (ADR 027 proposal 4). */
  async function sealIfDue(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    ok: () => boolean,
  ): Promise<void> {
    const journal = journalRef;
    const { scope } = state;
    // A gate is an attendance or sign-in problem, and those win over sealing.
    // A check that is due may still queue chunks and move their recording.
    if (
      !journal ||
      state.gate ||
      !ok() ||
      recoveryDue(state) ||
      !journal.readyToSeal(scope)
    )
      return;
    const session = journal.session(scope);
    if (!session?.apiSessionId) return;
    const stored = journal.manifest(scope);
    if (stored?.nextAttemptAt && stored.nextAttemptAt > now()) {
      scheduleNoLater(state, stored.nextAttemptAt - now());
      return;
    }

    if (!(await meetingOver(state, account, signal, ok))) return;

    // A chunk saved since this pass began still needs its API sequence.
    journal.enqueue(scope.apiOrigin, scope.accountId);
    const manifest = journal.prepareManifest(scope);
    if (manifest === 'invalid') {
      journal.blockSession(scope, 'rejected');
      emitLog({ event: 'seal_blocked', reason: 'rejected' });
      emit(state);
      return;
    }
    if (!manifest || !ok()) return;
    await sendManifest(state, account, signal, manifest);
  }

  /**
   * Whether the server says the meeting has ended. A read the queue made
   * recently is reused, so a live meeting is asked about once per recheck
   * period. A recording that just stopped clears it (notifyRecordingStopped).
   * When the answer is not yes, the queue looks again later.
   */
  async function meetingOver(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    ok: () => boolean,
  ): Promise<boolean> {
    if (
      state.lastValidatedAt === null ||
      now() - state.lastValidatedAt >= consentRecheckMs
    ) {
      const read = await readConsent(state, account, signal);
      if (read.kind === 'failed') {
        state.sealFailures += 1;
        state.offline = read.offline;
        scheduleNoLater(
          state,
          nextRetryDelayMs(state.sealFailures, random, backoff),
        );
        return false;
      }
      if (read.kind !== 'ok' || !ok()) return false;
    }
    if (!state.meetingEnded) {
      // Still live: the participant may Start again. Look later.
      scheduleNoLater(
        state,
        (state.lastValidatedAt ?? now()) + consentRecheckMs - now(),
      );
      return false;
    }
    return true;
  }

  /**
   * Tells the server that this computer recorded nothing because the
   * microphone stayed muted, so the Host does not wait for it (ADR 030). The
   * request has no body and a repeat changes nothing, so a lost answer is
   * simply asked again.
   */
  async function confirmNoAudioIfDue(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    ok: () => boolean,
  ): Promise<void> {
    const journal = journalRef;
    const { scope } = state;
    if (
      !journal ||
      state.gate ||
      state.deleted ||
      state.noAudioRefused ||
      !ok() ||
      !journal.readyToConfirmNoAudio(scope) ||
      !(await meetingOver(state, account, signal, ok)) ||
      // The participant may have started again while the server answered.
      !journal.readyToConfirmNoAudio(scope)
    )
      return;
    const response = await transport({
      method: 'PUT',
      path: `/api/v1/participants/${scope.participantId}/no-audio`,
      token: account.accessToken,
      timeoutMs: openTimeoutMs,
      signal,
    });
    if (signal.aborted) return;
    if (response.kind === 'ok') {
      journal.markNoAudioConfirmed(scope);
      state.noAudioFailures = 0;
      state.offline = false;
      emitLog({ event: 'no_audio_confirmed', httpStatus: response.status });
      return;
    }
    if (response.kind === 'error') {
      if (response.status === 410) {
        meetingDeleted(state, response.status);
        return;
      }
      if (response.status === 401) {
        state.gate = 'signed_out';
        emitLog({ event: 'signed_out', httpStatus: 401 });
        await account.reject();
        return;
      }
      if (![408, 429].includes(response.status) && response.status < 500) {
        // The server knows of a recording, or is older than this request.
        // Either way it goes on showing the recording as missing.
        state.noAudioRefused = true;
        emitLog({
          event: 'no_audio_refused',
          httpStatus: response.status,
          ...safeErrorCode(response.error?.code),
        });
        return;
      }
    }
    state.noAudioFailures += 1;
    const delay = nextRetryDelayMs(
      state.noAudioFailures,
      random,
      backoff,
      response.kind === 'error'
        ? parseRetryAfter(response.retryAfter, now())
        : null,
    );
    state.offline = response.kind === 'network';
    scheduleNoLater(state, delay);
    emitLog({
      event: 'no_audio_retry',
      reason: state.offline ? 'offline' : 'server_unavailable',
      attempts: state.noAudioFailures,
      delayMs: delay,
      ...(response.kind === 'error' ? { httpStatus: response.status } : {}),
    });
  }

  async function sendManifest(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    manifest: ManifestRow,
  ): Promise<void> {
    const journal = journalRef;
    if (!journal) return;
    const { scope } = state;
    const { apiSessionId, expectedChunkCount } = manifest;
    const body = JSON.parse(manifest.body) as RecordingFinalize;
    const response = await transport({
      method: 'PUT',
      path: `/api/v1/recording-sessions/${apiSessionId}/finalization`,
      token: account.accessToken,
      body,
      timeoutMs: openTimeoutMs,
      signal,
    });
    if (signal.aborted) return;
    const ids = { apiSessionId, expectedChunkCount };

    const retry = (
      reason: UploadReason,
      retryAfterMs: number | null,
      httpStatus?: number,
    ) => {
      const attempts = manifest.attempts + 1;
      const delay = nextRetryDelayMs(attempts, random, backoff, retryAfterMs);
      journal.recordSealFailure(scope, reason, now() + delay);
      scheduleNoLater(state, delay);
      emitLog({
        event: 'seal_retry',
        ...ids,
        reason,
        attempts,
        delayMs: delay,
        ...(httpStatus ? { httpStatus } : {}),
      });
      emit(state);
    };

    if (response.kind === 'ok') {
      if (
        response.status === 200 &&
        isSealedStatus(response.body, apiSessionId, expectedChunkCount)
      ) {
        journal.markSealed(scope);
        state.offline = false;
        state.sealFailures = 0;
        emitLog({
          event: 'sealed',
          ...ids,
          gapCount: body.captureGaps.length,
          httpStatus: 200,
        });
        emit(state);
        return;
      }
      retry('server_unavailable', null, response.status);
      return;
    }
    if (response.kind !== 'error') {
      state.offline = response.kind === 'network';
      retry(state.offline ? 'offline' : 'server_unavailable', null);
      return;
    }
    if (response.status === 410) {
      meetingDeleted(state, response.status);
      return;
    }
    const result = classifySealResponse(response.status, response.error?.code);
    switch (result.kind) {
      case 'transient':
        retry(
          result.reason,
          parseRetryAfter(response.retryAfter, now()),
          response.status,
        );
        return;
      case 'sign-in':
        state.gate = 'signed_out';
        emitLog({ event: 'signed_out', httpStatus: 401 });
        await account.reject();
        return;
      case 'session':
      case 'manifest':
        // The manifest is never sent again and the audio stays. Queued chunks
        // stop only for a refusal that would refuse them too (403, 404).
        journal.blockManifest(scope, result.reason);
        if (result.kind === 'session')
          journal.blockSession(scope, result.reason);
        emitLog({
          event: 'seal_blocked',
          ...ids,
          reason: result.reason,
          httpStatus: response.status,
        });
        emit(state);
        return;
      case 'received':
        retry('server_unavailable', null, response.status);
        return;
    }
  }

  /** Reads the attendance again when it has not been read recently. */
  async function revalidate(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    head: QueuedChunk,
  ): Promise<'ok' | 'stop'> {
    if (
      state.lastValidatedAt !== null &&
      now() - state.lastValidatedAt < consentRecheckMs
    )
      return 'ok';
    const read = await readConsent(state, account, signal);
    if (read.kind === 'failed') {
      failTransient(
        state,
        head,
        read.offline ? 'offline' : 'server_unavailable',
        read.offline,
        null,
      );
    }
    return read.kind === 'ok' ? 'ok' : 'stop';
  }

  /**
   * Reads the server's view of this participant. `ok` means the server still
   * shows this participant in the meeting, whatever its consent now, and
   * records whether the meeting has ended. `blocked` has already set the
   * gate. `failed` is temporary.
   */
  async function readConsent(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
  ): Promise<
    { kind: 'ok' } | { kind: 'blocked' } | { kind: 'failed'; offline: boolean }
  > {
    const { scope } = state;
    const result = await accounts.attendance(scope.meetingId, signal);
    if (signal.aborted) return { kind: 'blocked' };
    if (!result.ok) {
      const kind = result.error.kind;
      if (kind === 'signed-out') {
        state.gate = 'signed_out';
        return { kind: 'blocked' };
      }
      if (kind === 'gone') {
        meetingDeleted(state);
        return { kind: 'blocked' };
      }
      // Only a definite answer about this participant blocks the queue. Every
      // other failure is temporary: a 408 or 429 reaches here as
      // `invalid-response`, so it retries with backoff like a 5xx.
      if (
        kind !== 'not-found' &&
        kind !== 'forbidden' &&
        kind !== 'configuration'
      )
        return { kind: 'failed', offline: kind === 'network' };
      state.gate = 'consent_not_current';
      emitLog({ event: 'gated', reason: 'consent_not_current' });
      return { kind: 'blocked' };
    }
    const { meetingStatus, participant } = result.value;
    if (
      !participant ||
      participant.id !== scope.participantId ||
      participant.meetingId !== scope.meetingId ||
      participant.userId !== account.userId
    ) {
      state.gate = 'consent_not_current';
      emitLog({ event: 'gated', reason: 'consent_not_current' });
      return { kind: 'blocked' };
    }
    if (state.gate === 'consent_not_current') state.gate = null;
    state.lastValidatedAt = now();
    state.meetingEnded = meetingStatus === 'ended';
    return { kind: 'ok' };
  }

  /** Opens the API recording session once and maps the local one to it. */
  async function ensureSession(
    state: ScopeState,
    account: UploadAccount,
    signal: AbortSignal,
    head: QueuedChunk,
  ): Promise<{ apiSessionId: string; startedAt: string } | null> {
    const journal = journalRef;
    const { scope } = state;
    if (!journal) return null;
    let row = journal.session(scope);
    if (!row) {
      const anchor = journal.anchor(scope);
      // The grant that opened the window the first session began in. An
      // older session has none and uses the one remembered for it.
      const grant = anchor?.consentId ?? journal.grantFor(scope);
      if (!grant) {
        state.gate = 'consent_reference_missing';
        emitLog({ event: 'gated', reason: 'consent_reference_missing' });
        return null;
      }
      if (!anchor) {
        state.gate = 'rejected';
        return null;
      }
      const anchorWait = clockPending?.(anchor.id) ?? null;
      if (anchorWait !== null) {
        scheduleNoLater(state, anchorWait);
        return null;
      }
      // The key and the request are saved before they are sent, so a retry
      // after a crash or a lost response replays the same request.
      row = journal.beginSession(scope, {
        consentId: grant,
        idempotencyKey: newKey(),
        anchorSessionId: anchor.id,
        startedAt: anchor.startedAt,
        clockUncertaintyMs: anchor.clockUncertaintyMs,
        // A session journaled before modes were recorded counts as Default,
        // the only mode since ADR 042.
        muteMode: anchor.muteMode ?? 'default',
      });
    }
    if (row.blockedReason) return null;
    if (state.gate === 'consent_reference_missing') state.gate = null;
    // A later grant does not replace the one the session was opened with:
    // the same API session takes the audio of every window (ADR 037).
    if (row.apiSessionId) {
      return { apiSessionId: row.apiSessionId, startedAt: row.startedAt };
    }

    const body: RecordingSessionCreate = {
      consentId: row.consentId,
      startedAt: row.startedAt,
      clockUncertaintyMs: row.clockUncertaintyMs,
      mediaType: 'audio/flac',
      sampleRateHz: 16_000,
      channelCount: 1,
      muteMode: row.muteMode,
    };
    state.uploading = true;
    const response = await transport({
      method: 'POST',
      path: `/api/v1/participants/${scope.participantId}/recording-sessions`,
      token: account.accessToken,
      body,
      idempotencyKey: row.idempotencyKey,
      timeoutMs: openTimeoutMs,
      signal,
    });
    state.uploading = false;
    if (signal.aborted) return null;

    if (response.kind === 'ok') {
      const created = response.body as Record<string, unknown> | null;
      if (
        (response.status === 200 || response.status === 201) &&
        created &&
        typeof created.id === 'string' &&
        uuid.test(created.id) &&
        created.participantId === scope.participantId &&
        created.status === 'open'
      ) {
        journal.markSessionOpened(
          scope,
          created.id,
          new Date(now()).toISOString(),
        );
        state.offline = false;
        emitLog({ event: 'session_opened', httpStatus: response.status });
        return { apiSessionId: created.id, startedAt: row.startedAt };
      }
      failTransient(state, head, 'server_unavailable', false, null);
      return null;
    }
    await handleFailure(state, account, head, response, 'open');
    return null;
  }

  async function handleChunkResponse(
    state: ScopeState,
    account: UploadAccount,
    head: QueuedChunk,
    apiSessionId: string,
    response: ApiResponse,
  ): Promise<'next' | 'stop'> {
    const journal = journalRef;
    if (!journal) return 'stop';
    if (response.kind === 'ok') {
      if (
        (response.status === 200 || response.status === 201) &&
        isChunkReceipt(response.body, {
          sessionId: apiSessionId,
          sequence: head.apiSequence,
          sha256: head.sha256,
        })
      ) {
        // 201 is a first receipt, 200 a replay of one. Both are durable.
        const changed = journal.markUploaded(head, response.body.receivedAt);
        state.offline = false;
        emitLog({
          event: response.status === 200 ? 'replayed' : 'uploaded',
          sessionId: head.sessionId,
          sequence: head.sequence,
          apiSequence: head.apiSequence,
          httpStatus: response.status,
        });
        if (changed) emit(state);
        return 'next';
      }
      // A success that does not match the chunk: keep it queued and retry.
      failTransient(state, head, 'server_unavailable', false, null);
      return 'stop';
    }
    const handled = await handleFailure(
      state,
      account,
      head,
      response,
      'chunk',
    );
    return handled === 'chunk' ? 'next' : 'stop';
  }

  async function handleFailure(
    state: ScopeState,
    account: UploadAccount,
    head: QueuedChunk,
    response: Exclude<ApiResponse, { kind: 'ok' }>,
    request: 'open' | 'chunk',
  ): Promise<'transient' | 'sign-in' | 'session' | 'chunk'> {
    const journal = journalRef;
    if (!journal) return 'transient';
    if (response.kind !== 'error') {
      // Network loss, a timeout or an unusable origin: try the same bytes later.
      const offline = response.kind === 'network';
      failTransient(
        state,
        head,
        offline ? 'offline' : 'server_unavailable',
        offline,
        null,
      );
      return 'transient';
    }
    const code = response.error?.code;
    const logged = safeErrorCode(code);
    if (response.status === 410) {
      meetingDeleted(state, response.status);
      return 'session';
    }
    if (
      response.status === 422 &&
      code === 'invalid_recording_timing' &&
      head.attempts + 1 < timingAttempts
    ) {
      failTransient(
        state,
        head,
        'timing_check',
        false,
        null,
        response.status,
        logged,
      );
      return 'transient';
    }
    const result =
      request === 'open'
        ? classifyOpenResponse(response.status, code)
        : classifyChunkResponse(response.status, code);
    switch (result.kind) {
      case 'transient':
        failTransient(
          state,
          head,
          result.reason,
          false,
          parseRetryAfter(response.retryAfter, now()),
          response.status,
          logged,
        );
        return 'transient';
      case 'sign-in':
        // Stop sending and keep the queue. The same account signing in again
        // resumes it (accountChanged).
        state.gate = 'signed_out';
        emitLog({ event: 'signed_out', httpStatus: 401 });
        await account.reject();
        return 'sign-in';
      case 'session':
        journal.blockSession(state.scope, result.reason);
        emitLog({
          event: 'session_blocked',
          reason: result.reason,
          httpStatus: response.status,
          ...logged,
        });
        emit(state);
        return 'session';
      case 'chunk':
        // Only an upload can fail one chunk. An open request that fails this
        // way blocks the whole session.
        if (request === 'open') {
          journal.blockSession(state.scope, result.reason);
          emitLog({
            event: 'session_blocked',
            reason: result.reason,
            httpStatus: response.status,
            ...logged,
          });
          emit(state);
          return 'session';
        }
        journal.failChunk(head, result.reason);
        emitLog({
          event: 'chunk_failed',
          sessionId: head.sessionId,
          sequence: head.sequence,
          apiSequence: head.apiSequence,
          httpStatus: response.status,
          reason: result.reason,
          ...logged,
        });
        emit(state);
        return 'chunk';
      case 'received':
        return 'chunk';
    }
  }

  /** Nothing more is sent for a deleted meeting; its copy here goes too. */
  function meetingDeleted(state: ScopeState, httpStatus = 410) {
    if (state.deleted) return;
    state.deleted = true;
    clearTimer(state);
    emitLog({ event: 'meeting_deleted', httpStatus });
    options.onMeetingDeleted?.(state.scope);
  }

  function failTransient(
    state: ScopeState,
    head: QueuedChunk,
    reason: UploadReason,
    offline: boolean,
    retryAfterMs: number | null,
    httpStatus?: number,
    logged: { code?: string } = {},
  ) {
    const journal = journalRef;
    if (!journal) return;
    const failures = head.attempts + 1;
    const delay = nextRetryDelayMs(failures, random, backoff, retryAfterMs);
    journal.recordFailure(head, reason, now() + delay);
    state.offline = offline;
    schedule(state, delay);
    emitLog({
      event: 'retry',
      sessionId: head.sessionId,
      sequence: head.sequence,
      apiSequence: head.apiSequence,
      reason,
      attempts: failures,
      delayMs: delay,
      ...(httpStatus ? { httpStatus } : {}),
      ...logged,
    });
    emit(state);
  }

  function wake(scope: UploadScope) {
    void drain(stateFor(scope));
  }

  async function resumeAll(): Promise<void> {
    const journal = journalRef;
    if (!journal || !apiOrigin || disposed || suspended) return;
    const account = await accounts.current();
    if (!account || !account.isCurrent() || suspended) return;
    knownAccountId = account.userId;
    journal.enqueue(apiOrigin, account.userId);
    const seen = new Map<string, UploadScope>();
    for (const scope of journal.scopes(apiOrigin, account.userId))
      seen.set(scopeKey(scope), scope);
    for (const scope of journal.unsealedScopes(apiOrigin, account.userId))
      seen.set(scopeKey(scope), scope);
    for (const scope of journal.silentScopes(apiOrigin, account.userId))
      if (journal.readyToConfirmNoAudio(scope))
        seen.set(scopeKey(scope), scope);
    for (const scope of seen.values()) wake(scope);
  }

  /** Wakes the queue of a local session after the recorder's write path. */
  function notify(sessionId: string, stopped = false) {
    if (disposed) return;
    pendingNotify.add(sessionId);
    if (stopped) stoppedNotify.add(sessionId);
    if (notifyTimer) return;
    // Deferred, so the recorder's write path does no queue work at all.
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      const journal = journalRef;
      const ids = [...pendingNotify];
      const stoppedIds = new Set(stoppedNotify);
      pendingNotify.clear();
      stoppedNotify.clear();
      if (!journal) return;
      for (const id of ids) {
        try {
          const scope = journal.scopeOfSession(id);
          if (!scope || scope.apiOrigin !== apiOrigin) continue;
          if (knownAccountId !== null && scope.accountId !== knownAccountId)
            continue;
          // The meeting may have ended with this recording: ask again.
          if (stoppedIds.has(id)) {
            const state = stateFor(scope);
            state.lastValidatedAt = null;
            // What stopped a check from helping is over.
            if (state.recovery === 'recording') state.recovery = 'none';
          }
          wake(scope);
        } catch {
          // The next trigger enqueues from the journal again.
        }
      }
    }, 0);
    notifyTimer.unref?.();
  }

  return {
    async start() {
      journalRef = await options.journal();
      pendingNotify.clear();
      stoppedNotify.clear();
      // Once per launch, so an older server is not asked over and over.
      if (apiOrigin) journalRef.retryNotLive(apiOrigin);
      await resumeAll();
    },

    notifyChunk: (sessionId) => notify(sessionId),
    notifyRecordingStopped: (sessionId) => notify(sessionId, true),

    meetingsChanged(meetingId) {
      const journal = journalRef;
      if (!journal || disposed || suspended) return;
      for (const state of states.values()) {
        if (state.meetingEnded) continue;
        if (meetingId !== null && state.scope.meetingId !== meetingId) continue;
        // Before a recording has closed there is nothing to finish.
        if (
          !journal.readyToSeal(state.scope) &&
          !journal.readyToConfirmNoAudio(state.scope)
        )
          continue;
        state.lastValidatedAt = null;
        wake(state.scope);
      }
    },

    suspend() {
      suspended = true;
      generation += 1;
      for (const state of states.values()) {
        state.abort?.abort();
        clearTimer(state);
        state.uploading = false;
        // Whoever signs in next asks for themselves.
        state.recoveryAt = null;
        state.recoveryFailures = 0;
        state.recovery = 'none';
      }
    },

    currentAccountId: () => knownAccountId,

    accountChanged() {
      suspended = false;
      generation += 1;
      for (const state of states.values()) {
        state.abort?.abort();
        clearTimer(state);
        state.lastValidatedAt = null;
        state.uploading = false;
        state.offline = false;
        state.sealFailures = 0;
        if (state.gate === 'signed_out') state.gate = null;
      }
      // Tell the renderer the old account's queue is gone before it can show
      // stale counts. It receives no counts for an account that signed out.
      if (onStatus) {
        for (const state of states.values()) {
          try {
            onStatus(idleUploadStatus(state.scope));
          } catch {
            // A failed status read must not stop an upload.
          }
        }
      }
      knownAccountId = null;
      if (!disposed) void resumeAll();
    },

    hintNetworkOnline() {
      const journal = journalRef;
      if (!journal || disposed) return;
      const time = now();
      if (time - lastOnlineHintAt < maxRetryNowSpacingMs) return;
      lastOnlineHintAt = time;
      for (const state of states.values()) {
        if (!state.timer && !state.offline) continue;
        if (state.recoveryAt !== null) state.recoveryAt = time;
        journal.clearWaits(state.scope);
        clearTimer(state);
        wake(state.scope);
      }
    },

    async retryNow(input) {
      const journal = journalRef;
      const account = await accounts.current();
      if (!journal || !apiOrigin || !account?.isCurrent())
        return idleUploadStatus(input);
      const scope: UploadScope = {
        apiOrigin,
        accountId: account.userId,
        meetingId: input.meetingId.toLowerCase(),
        participantId: input.participantId.toLowerCase(),
      };
      const state = stateFor(scope);
      journal.clearWaits(scope);
      clearTimer(state);
      state.lastValidatedAt = null;
      state.sealFailures = 0;
      if (
        state.gate === 'consent_not_current' ||
        state.gate === 'consent_reference_missing'
      )
        state.gate = null;
      if (!journal.recoverable(scope)) {
        wake(scope);
        return statusOf(input, account.userId);
      }
      state.recoveryAt = now();
      const ended = new Promise<void>((resolve) =>
        state.recoveryWaiters.push(resolve),
      );
      wake(scope);
      await ended;
      return account.isCurrent()
        ? statusOf(input, account.userId)
        : idleUploadStatus(input);
    },

    async status(input) {
      const account = await accounts.current();
      if (!account?.isCurrent()) return idleUploadStatus(input);
      return statusOf(input, account.userId);
    },

    dispose() {
      disposed = true;
      generation += 1;
      if (notifyTimer) clearTimeout(notifyTimer);
      notifyTimer = null;
      for (const state of states.values()) {
        state.abort?.abort();
        clearTimer(state);
        recoveryEnded(state);
      }
      for (const resolve of waiters.splice(0)) resolve();
    },
  };
}
