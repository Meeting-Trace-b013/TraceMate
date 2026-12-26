import type { ConferenceApp } from '@tracemate/contracts';
import type { DesktopResult, RecordingScope } from '../../bridge';
import {
  type AttendanceObservation,
  type createAccountService,
  type RecordingAccount,
} from '../account-service';
import type { CaptureFloor } from '../clock/capture-start';
import type { TransportDiagnostic } from '../transport-diagnostic';
import type { RecordingIdentity } from './recording-store';

export const authorizationCheckIntervalMs = 1_000;
const authorizationLeaseMs = 2_500;
/**
 * How long an open recording goes on while the server cannot be reached,
 * from the last check that succeeded (ADR 024, offline recording). Audio
 * from that time waits until the server confirms it.
 */
export const offlineRecordingLimitMs = 10 * 60_000;
/**
 * The shorter limit while this computer has no network at all. The person has
 * then dropped out of the online meeting too, so nobody hears them.
 */
export const noInternetRecordingLimitMs = 2 * 60_000;
const suspendedAfterMs = 1_500;
const unavailable =
  'Recording authorization could not be verified. TraceMate tries again when it reconnects.';
const expired =
  'The recording authorization check expired. TraceMate tries again when it reconnects.';
const unreachable =
  'TraceMate could not reach the server to verify recording consent. TraceMate tries again when it reconnects.';
const timedOut =
  'The server took too long to verify recording consent. TraceMate tries again when it reconnects.';
const offlineTooLong =
  'TraceMate could not reach the server for 10 minutes, so recording stopped. TraceMate tries again when it reconnects.';
const noInternetTooLong =
  'This computer had no internet for 2 minutes, so recording stopped. TraceMate tries again when it reconnects.';
const consentRequired =
  'Recording requires current consent for this live meeting.';
const signIn =
  'Your sign-in could no longer be verified. Sign in again to record.';
const leftMeeting = 'You left this meeting. Join it again to record.';
const meetingEndedMessage =
  'The meeting is no longer live. The microphone was turned off.';

type RefreshTrigger = 'start' | 'resume' | 'microphone' | 'consent_signal';
type CheckTrigger = 'enable' | 'poll' | RefreshTrigger;
export type LossReason =
  | Exclude<AttendanceObservation['outcome'], 'valid_response'>
  | 'lease_expired'
  | 'authentication_expired'
  | 'authentication_changed'
  | 'meeting_ended'
  | 'group_recording_stopped'
  | 'meeting_not_live'
  | 'consent_withdrawn'
  | 'consent_declined'
  | 'consent_missing'
  | 'identity_mismatch'
  | 'participant_left'
  | 'check_failed';

/** Diagnostic values are generated in main from fixed labels and local timings. */
export interface AuthorizationDiagnostic {
  event: 'verified' | 'lost' | 'late_response' | 'reconnecting' | 'recovered';
  reason: LossReason | null;
  trigger: CheckTrigger | null;
  requestElapsedMs: number | null;
  leaseRemainingAtStartMs: number | null;
  leaseRemainingMs: number;
  pollOverdueMs: number | null;
  pollTimerDelayMs: number | null;
  attendanceOutcome: AttendanceObservation['outcome'] | null;
  httpStatus: number | null;
  transportDiagnostic: TransportDiagnostic | null;
}

interface Check {
  trigger: CheckTrigger;
  beganAt: number;
  expiresAt: number;
  pollOverdueMs: number | null;
  pollTimerDelayMs: number | null;
  observation: AttendanceObservation | null;
}

interface Lease {
  scope: RecordingScope;
  expiresAt: number;
  /** When the latest successful check finished. Null before the first. */
  verifiedAt: number | null;
  /** The open recording goes on without the server (offline recording). */
  offline: boolean;
  /** Since when the computer has had no network at all, while offline. */
  noInternetSince: number | null;
  account: RecordingAccount | null;
  identity: RecordingIdentity | null;
  /** The participant's conferencing app at the latest verification. */
  conferenceApp: ConferenceApp | null;
  /**
   * The grant that opened the consent window the lease began in (ADR 037).
   * A different one later means consent was withdrawn and given again
   * between two checks, so audio from that gap must not be kept.
   */
  consentId: string | null;
  recordingStartedAt: string | null;
  /** The server's clock had passed the consent and the Host's press by then. */
  floor: CaptureFloor | null;
  check: Check | null;
  request: Promise<DesktopResult<RecordingIdentity>> | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The group recording window a lease records under (ADR 040). */
export interface RecordingWindow {
  meetingId: string;
  /** Null until a check has seen the Host's recording on. */
  startedAt: string | null;
}

/** Why the lease ended, for the recorder's end of capture (FIX-03). */
export interface AuthorizationLoss {
  reason: LossReason;
  scope: RecordingScope;
  /** The start of the recording window the lease was held under. */
  recordingStartedAt: string | null;
  /**
   * The latest stop of a recording window the server reported with this loss.
   * Null when the loss carried none, and for a server that does not send it.
   */
  recordingStoppedAt: string | null;
  /**
   * The server's meeting end when the loss is a meeting end that carried one.
   * Null for every other loss, and for a server that does not send it.
   */
  meetingEndedAt: string | null;
}

interface RecordingHandlers {
  /**
   * The server cannot be reached. True when a recording is open for this
   * identity, which then goes on for at most `offlineRecordingLimitMs`.
   */
  offline(identity: RecordingIdentity): boolean;
  /** The server confirmed the recording again after `offline`. */
  online(identity: RecordingIdentity): void;
  /**
   * A full verification succeeded. Every sample the recorder accepted before
   * `checkBeganAt` (monotonic) was captured while the server still showed
   * the meeting live and consent granted, so it may be written (FIX-03).
   */
  confirmed?(identity: RecordingIdentity, checkBeganAt: number): void;
  /**
   * This computer still has a withdrawal of the account's recording consent
   * that the server has not received (FEAT-03). The server still shows
   * consent, but the person has withdrawn it, so recording stops.
   */
  blocked?(accountId: string): boolean;
  /**
   * The operating system reports no network connection. When it cannot tell,
   * for example on Wi-Fi without internet, this is false and the longer limit
   * applies.
   */
  noInternet?(): boolean;
}

/**
 * The server gave no answer of its own: no complete response, or a gateway
 * that could not reach it. Any answer from the server itself is final.
 */
function isUnreachable(observation: AttendanceObservation | null): boolean {
  switch (observation?.outcome) {
    case 'network_timeout':
    case 'transport_failure':
      return true;
    case 'http_error':
      return [502, 503, 504].includes(observation.httpStatus ?? 0);
    default:
      return false;
  }
}

function refusal(message: string): DesktopResult<never> {
  return { ok: false, error: { kind: 'forbidden', message } };
}

export function createRecordingAuthorization(
  service: Pick<
    ReturnType<typeof createAccountService>,
    'getOwnAttendance' | 'getRecordingAccount'
  >,
  apiOrigin: string | null,
  onLost: (message: string, loss: AuthorizationLoss) => void,
  now = () => performance.now(),
  diagnostic?: (event: AuthorizationDiagnostic) => void,
  handlers?: RecordingHandlers,
) {
  let lease: Lease | null = null;

  function withdrawnHere(accountId: string): boolean {
    try {
      return handlers?.blocked?.(accountId) ?? false;
    } catch {
      // An unreadable withdrawal state must not let recording go on.
      return true;
    }
  }

  function cancelTimer(target: Lease): void {
    if (target.timer !== null) clearTimeout(target.timer);
    target.timer = null;
  }

  function clear(): void {
    const target = lease;
    lease = null;
    if (!target) return;
    cancelTimer(target);
  }

  function report(
    target: Lease,
    event: AuthorizationDiagnostic['event'],
    reason: LossReason | null,
  ): void {
    if (!diagnostic) return;
    const time = now();
    const check = target.check;
    try {
      diagnostic({
        event,
        reason,
        trigger: check?.trigger ?? null,
        requestElapsedMs: check ? Math.round(time - check.beganAt) : null,
        leaseRemainingAtStartMs: check
          ? Math.round(check.expiresAt - check.beganAt)
          : null,
        leaseRemainingMs: Math.round(
          (check?.expiresAt ?? target.expiresAt) - time,
        ),
        pollOverdueMs: check?.pollOverdueMs ?? null,
        pollTimerDelayMs: check?.pollTimerDelayMs ?? null,
        attendanceOutcome: check?.observation?.outcome ?? null,
        httpStatus: check?.observation?.httpStatus ?? null,
        transportDiagnostic: check?.observation?.transportDiagnostic ?? null,
      });
    } catch {
      // A failed log write must not affect the authorization decision.
    }
  }

  function lose(
    target: Lease,
    reason: LossReason,
    message: string,
    {
      meetingEndedAt = null,
      recordingStoppedAt = null,
    }: Partial<
      Pick<AuthorizationLoss, 'meetingEndedAt' | 'recordingStoppedAt'>
    > = {},
  ): DesktopResult<never> {
    if (lease === target) {
      clear();
      report(target, 'lost', reason);
      onLost(message, {
        reason,
        scope: target.scope,
        recordingStartedAt: target.recordingStartedAt,
        recordingStoppedAt,
        meetingEndedAt,
      });
    }
    return refusal(message);
  }

  function expiredOrChanged(target: Lease): DesktopResult<never> | null {
    if (target.expiresAt <= now() && !continueOffline(target))
      return lose(
        target,
        'lease_expired',
        target.offline ? limitMessage(target) : expired,
      );
    if (lease !== target) return refusal(consentRequired);
    const { account } = target;
    if (account?.isExpired())
      return lose(target, 'authentication_expired', signIn);
    if (account && !account.isCurrent()) {
      const observed = target.check?.observation?.outcome;
      return lose(
        target,
        observed === 'authentication_rejected'
          ? observed
          : 'authentication_changed',
        signIn,
      );
    }
    return null;
  }

  function noInternetTooLongFor(target: Lease): boolean {
    return (
      target.noInternetSince !== null &&
      now() - target.noInternetSince >= noInternetRecordingLimitMs
    );
  }

  function limitMessage(target: Lease): string {
    return noInternetTooLongFor(target) ? noInternetTooLong : offlineTooLong;
  }

  function currentIdentity(participantId?: string): RecordingIdentity | null {
    const target = lease;
    if (
      !target ||
      (participantId !== undefined &&
        target.scope.participantId !== participantId.toLowerCase())
    )
      return null;
    if (expiredOrChanged(target)) return null;
    return target.identity;
  }

  /**
   * Whether an open recording may go on although no check succeeded in time.
   * Only a recording the server has already allowed can: turning on the
   * microphone and starting always need a successful check. Nothing recorded
   * meanwhile is written or uploaded before `confirmed`, so audio from after
   * the Host's stop or the meeting end is still cut there.
   */
  function continueOffline(
    target: Lease,
    reason: LossReason = 'lease_expired',
  ): boolean {
    const { identity, verifiedAt } = target;
    if (!identity || verifiedAt === null) return false;
    if (now() >= verifiedAt + offlineRecordingLimitMs) return false;
    target.noInternetSince = handlers?.noInternet?.()
      ? (target.noInternetSince ?? now())
      : null;
    if (noInternetTooLongFor(target)) return false;
    if (target.offline) return true;
    // Checks and audio arrive several times a second, so an expiry noticed
    // this late means the computer slept. The recording ends and a new one
    // starts, because no audio connects the two.
    if (now() - target.expiresAt >= suspendedAfterMs) return false;
    if (!handlers?.offline(identity) || lease !== target) return false;
    target.offline = true;
    report(target, 'reconnecting', reason);
    return true;
  }

  async function verify(
    target: Lease,
    check: Check,
  ): Promise<DesktopResult<RecordingIdentity>> {
    if (lease !== target) return refusal(consentRequired);
    const expiry = expiredOrChanged(target);
    if (expiry) return expiry;
    const account = target.account ?? (await service.getRecordingAccount());
    if (lease !== target) return refusal(consentRequired);
    if (!account) {
      lose(target, 'authentication_unavailable', signIn);
      return {
        ok: false,
        error: { kind: 'signed-out', message: 'Sign in to record.' },
      };
    }
    if (!apiOrigin) return lose(target, 'configuration', unavailable);
    target.account = account;
    const before = expiredOrChanged(target);
    if (before) return before;

    const result = await service.getOwnAttendance(
      target.scope.meetingId,
      (observation) => {
        check.observation = observation;
      },
    );
    if (lease !== target) {
      report(target, 'late_response', null);
      return refusal(consentRequired);
    }
    const after = expiredOrChanged(target);
    if (after) return after;
    if (!result.ok) {
      const observed = check.observation?.outcome;
      const reason =
        observed && observed !== 'valid_response'
          ? observed
          : result.error.kind === 'network'
            ? 'transport_failure'
            : 'check_failed';
      const message =
        reason === 'network_timeout'
          ? timedOut
          : reason === 'transport_failure'
            ? unreachable
            : reason === 'authentication_rejected' ||
                reason === 'authentication_unavailable'
              ? signIn
              : unavailable;
      if (isUnreachable(check.observation)) {
        if (continueOffline(target, reason))
          return { ok: true, value: target.identity! };
        if (lease !== target) return refusal(consentRequired);
        if (target.offline) return lose(target, reason, limitMessage(target));
      }
      return lose(target, reason, message);
    }
    const {
      participant,
      meetingStatus,
      meetingEndedAt,
      recordingStartedAt,
      recordingStoppedAt = null,
    } = result.value;
    if (meetingStatus !== 'in_progress') {
      return lose(
        target,
        meetingStatus === 'ended' ? 'meeting_ended' : 'meeting_not_live',
        meetingEndedMessage,
        meetingStatus === 'ended'
          ? { meetingEndedAt: meetingEndedAt ?? null, recordingStoppedAt }
          : {},
      );
    }
    if (
      participant?.meetingId !== target.scope.meetingId ||
      participant.id !== target.scope.participantId ||
      participant.userId !== account.userId
    ) {
      return lose(
        target,
        participant ? 'identity_mismatch' : 'consent_missing',
        consentRequired,
      );
    }
    // Leave is the person's choice and ends capture (FEAT-09). A stay that
    // closed because the desktop was disconnected does not: the room joins
    // again, and recording goes on meanwhile.
    if (
      participant.present === false &&
      participant.intervals?.at(-1)?.leaveReason === 'left'
    )
      return lose(target, 'participant_left', leftMeeting);
    if (participant.consentState !== 'granted' || !participant.consentId) {
      const reason =
        participant.consentState === 'withdrawn'
          ? 'consent_withdrawn'
          : participant.consentState === 'declined'
            ? 'consent_declined'
            : 'consent_missing';
      return lose(target, reason, consentRequired);
    }
    if (
      (target.consentId !== null &&
        target.consentId !== participant.consentId) ||
      withdrawnHere(account.userId)
    )
      return lose(target, 'consent_withdrawn', consentRequired);
    if (
      !recordingStartedAt ||
      (target.recordingStartedAt !== null &&
        target.recordingStartedAt !== recordingStartedAt)
    )
      return lose(
        target,
        'group_recording_stopped',
        'The Host’s recording is off or its recording window changed.',
        { recordingStoppedAt },
      );
    target.recordingStartedAt = recordingStartedAt;
    const verifiedAt = now();
    target.identity ??= Object.freeze({
      ...target.scope,
      accountId: account.userId,
      apiOrigin,
    });
    target.conferenceApp = participant.conferenceApp ?? null;
    target.consentId = participant.consentId;
    // Neither changes while the lease lasts, so the first check that showed
    // both is the earliest proof. An older server does not send the consent's
    // time, and then only the Host's press counts.
    target.floor ??= {
      serverTimeMs: Math.max(
        Date.parse(recordingStartedAt),
        participant.consentGrantedAt
          ? Date.parse(participant.consentGrantedAt)
          : Number.NEGATIVE_INFINITY,
      ),
      at: verifiedAt,
    };
    target.verifiedAt = verifiedAt;
    target.expiresAt = verifiedAt + authorizationLeaseMs;
    const recovered = target.offline;
    target.offline = false;
    target.noInternetSince = null;
    report(target, recovered ? 'recovered' : 'verified', null);
    try {
      if (recovered) handlers?.online(target.identity);
      handlers?.confirmed?.(target.identity, check.beganAt);
    } catch {
      // Releasing saved audio must not change the authorization decision.
    }
    return { ok: true, value: target.identity };
  }

  function schedule(target: Lease, beganAt: number): void {
    const dueAt = beganAt + authorizationCheckIntervalMs;
    const scheduledAt = now();
    const readyAt = Math.max(dueAt, scheduledAt);
    // If the last request crossed its next poll, renew as soon as it settles.
    // Keep one request in flight and at least one second between poll starts.
    target.timer = setTimeout(() => {
      target.timer = null;
      if (lease !== target || expiredOrChanged(target)) return;
      const time = now();
      void checkLease(
        target,
        'poll',
        Math.max(0, time - dueAt),
        Math.max(0, time - readyAt),
      );
    }, readyAt - scheduledAt);
    target.timer.unref();
  }

  function checkLease(
    target: Lease,
    trigger: CheckTrigger,
    overdueMs?: number,
    timerDelayMs?: number,
  ): Promise<DesktopResult<RecordingIdentity>> {
    if (target.request) return target.request;
    cancelTimer(target);
    const check: Check = {
      trigger,
      beganAt: now(),
      expiresAt: target.expiresAt,
      pollOverdueMs: overdueMs === undefined ? null : Math.round(overdueMs),
      pollTimerDelayMs:
        timerDelayMs === undefined ? null : Math.round(timerDelayMs),
      observation: null,
    };
    target.check = check;
    target.request = Promise.resolve()
      .then(() => verify(target, check))
      .catch(() => lose(target, 'check_failed', unavailable))
      .finally(() => {
        target.check = null;
        target.request = null;
        if (lease !== target) return;
        schedule(target, check.beganAt);
      });
    return target.request;
  }

  async function refresh(
    participantId?: string,
    trigger: RefreshTrigger = 'microphone',
  ): Promise<DesktopResult<RecordingIdentity>> {
    const target = lease;
    if (
      !target ||
      (participantId !== undefined &&
        target.scope.participantId !== participantId.toLowerCase())
    )
      return refusal(consentRequired);
    // Offline there is nobody to ask. Polling goes on and can still end it.
    if (target.offline) {
      const identity = currentIdentity();
      return identity
        ? { ok: true, value: identity }
        : refusal(consentRequired);
    }
    // Resume requires a check started after the decision to resume. A poll
    // already in flight can still revoke the lease and prevent that request.
    if (trigger === 'resume' && target.request) await target.request;
    if (lease !== target) return refusal(consentRequired);
    const invalid = expiredOrChanged(target);
    if (invalid) return invalid;
    return checkLease(target, trigger);
  }

  return {
    async enable(scope: RecordingScope): Promise<DesktopResult<null>> {
      if (lease)
        return refusal(
          'Turn off the current microphone before enabling another.',
        );
      const target: Lease = {
        scope: {
          meetingId: scope.meetingId.toLowerCase(),
          participantId: scope.participantId.toLowerCase(),
        },
        expiresAt: now() + authorizationLeaseMs,
        verifiedAt: null,
        offline: false,
        noInternetSince: null,
        account: null,
        identity: null,
        conferenceApp: null,
        consentId: null,
        recordingStartedAt: null,
        floor: null,
        check: null,
        request: null,
        timer: null,
      };
      lease = target;
      const result = await checkLease(target, 'enable');
      if (!result.ok) return result;
      return lease === target && currentIdentity() === result.value
        ? { ok: true, value: null }
        : refusal(consentRequired);
    },
    refresh,
    currentIdentity,
    /**
     * The conferencing app the server records for the verified participant,
     * so main can register that app's mute check (Task 2.15). Null without a
     * current verification.
     */
    conferenceApp(participantId: string): ConferenceApp | null {
      return currentIdentity(participantId)
        ? (lease?.conferenceApp ?? null)
        : null;
    },
    /**
     * The grant the verified participant's recording is under, so main can
     * remember the one the API session opens with (ADR 037). Null without a
     * current verification.
     */
    consentId(participantId: string): string | null {
      return currentIdentity(participantId) ? (lease?.consentId ?? null) : null;
    },
    valid: () => currentIdentity() !== null,
    /**
     * A server time that had passed by a reading of this laptop's clock: the
     * later of the consent and the Host's press, once a check showed both.
     * Whatever is captured afterwards was heard after it (REC-02).
     */
    captureFloor: (): CaptureFloor | null => lease?.floor ?? null,
    /** The window the current lease records under. Read it before `disable`. */
    recordingWindow: (): RecordingWindow | null =>
      lease && {
        meetingId: lease.scope.meetingId,
        startedAt: lease.recordingStartedAt,
      },
    /**
     * This desktop ended the meeting itself and has the server's end, so the
     * lease ends now instead of at the next poll (FIX-03).
     */
    meetingEnded(meetingId: string, endedAt: string): boolean {
      const target = lease;
      if (target?.scope.meetingId !== meetingId.toLowerCase()) return false;
      lose(target, 'meeting_ended', meetingEndedMessage, {
        meetingEndedAt: endedAt,
      });
      return true;
    },
    revokeConsent(decision: 'declined' | 'withdrawn'): void {
      if (lease)
        lose(
          lease,
          decision === 'withdrawn' ? 'consent_withdrawn' : 'consent_declined',
          'The microphone was turned off for your consent decision.',
        );
    },
    disable(scope: RecordingScope): boolean {
      if (
        lease?.scope.meetingId === scope.meetingId.toLowerCase() &&
        lease.scope.participantId === scope.participantId.toLowerCase()
      ) {
        clear();
        return true;
      }
      return false;
    },
    clear,
  };
}
