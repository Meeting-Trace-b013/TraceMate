import type { ConferenceApp } from '@tracemate/contracts';
import type { DesktopResult, RecordingScope } from '../../bridge';
import {
  attendanceRequestTimeoutMs,
  type AttendanceObservation,
  type createAccountService,
  type RecordingAccount,
} from '../account-service';
import type { TransportDiagnostic } from '../transport-diagnostic';
import type { RecordingIdentity } from './recording-store';

export const authorizationCheckIntervalMs = 1_000;
const authorizationLeaseMs = 2_500;
const maxRecoveryAttempts = 2;
const recoveryBackoffMs = 200;
const unavailable =
  'Recording authorization could not be verified. Reconnect and enable the microphone again.';
const expired =
  'The recording authorization check expired. Reconnect and enable the microphone again.';
const unreachable =
  'TraceMate could not reach the server to verify recording consent. Reconnect and enable the microphone again.';
const timedOut =
  'The server took too long to verify recording consent. Reconnect and enable the microphone again.';
const consentRequired =
  'Recording requires current consent for this live meeting.';
const signIn =
  'Your sign-in could no longer be verified. Sign in again to record.';

type RefreshTrigger = 'start' | 'resume' | 'microphone';
type CheckTrigger = 'enable' | 'poll' | 'recovery' | RefreshTrigger;
type LossReason =
  | Exclude<AttendanceObservation['outcome'], 'valid_response'>
  | 'lease_expired'
  | 'authentication_expired'
  | 'authentication_changed'
  | 'meeting_ended'
  | 'meeting_not_live'
  | 'consent_withdrawn'
  | 'consent_declined'
  | 'consent_missing'
  | 'identity_mismatch'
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
  account: RecordingAccount | null;
  identity: RecordingIdentity | null;
  /** The participant's conferencing app at the latest verification. */
  conferenceApp: ConferenceApp | null;
  check: Check | null;
  request: Promise<DesktopResult<RecordingIdentity>> | null;
  timer: ReturnType<typeof setTimeout> | null;
  recovery: {
    attempts: number;
    cancellation: AbortController;
    deadline: ReturnType<typeof setTimeout>;
  } | null;
}

interface RecoveryHandlers {
  suspend(identity: RecordingIdentity): boolean;
  prepareRetry(identity: RecordingIdentity): () => void;
}

const transientTransportCodes = new Set([
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

function isTransient(observation: AttendanceObservation | null): boolean {
  if (observation?.outcome === 'network_timeout') return true;
  const details = observation?.transportDiagnostic;
  return (
    observation?.outcome === 'transport_failure' &&
    details?.codesComplete === true &&
    details.errorCodes.length > 0 &&
    details.errorCodes.every((code) => transientTransportCodes.has(code))
  );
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
  onLost: (message: string) => void,
  now = () => performance.now(),
  diagnostic?: (event: AuthorizationDiagnostic) => void,
  recoveryHandlers?: RecoveryHandlers,
) {
  let lease: Lease | null = null;

  function cancelTimer(target: Lease): void {
    if (target.timer !== null) clearTimeout(target.timer);
    target.timer = null;
  }

  function clear(): void {
    const target = lease;
    lease = null;
    if (!target) return;
    cancelTimer(target);
    target.recovery?.cancellation.abort();
    clearRecovery(target);
  }

  function clearRecovery(target: Lease): void {
    const recovery = target.recovery;
    if (!recovery) return;
    target.recovery = null;
    clearTimeout(recovery.deadline);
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
  ): DesktopResult<never> {
    if (lease === target) {
      clear();
      report(target, 'lost', reason);
      onLost(message);
    }
    return refusal(message);
  }

  function expiredOrChanged(target: Lease): DesktopResult<never> | null {
    if (target.expiresAt <= now())
      return lose(target, 'lease_expired', expired);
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

  function currentIdentity(participantId?: string): RecordingIdentity | null {
    const target = lease;
    if (
      !target ||
      (participantId !== undefined &&
        target.scope.participantId !== participantId.toLowerCase())
    )
      return null;
    if (expiredOrChanged(target) || target.recovery) return null;
    return target.identity;
  }

  function setRecoveryDeadline(target: Lease): ReturnType<typeof setTimeout> {
    const timer = setTimeout(
      () => {
        if (lease !== target || !target.recovery || expiredOrChanged(target))
          return;
        target.recovery.deadline = setRecoveryDeadline(target);
      },
      Math.max(1, Math.ceil(target.expiresAt - now())),
    );
    return timer.unref();
  }

  function allowRecovery(target: Lease, check: Check): boolean {
    if (!isTransient(check.observation)) return false;
    if (target.recovery) return target.recovery.attempts < maxRecoveryAttempts;
    if (
      !target.identity ||
      !recoveryHandlers ||
      (check.trigger !== 'poll' && check.trigger !== 'resume')
    )
      return false;
    // Inhibit the lease before notifying the recorder. Even a synchronous
    // callback cannot use the previous grant to accept PCM or open a stream.
    target.recovery = {
      attempts: 0,
      cancellation: new AbortController(),
      deadline: setRecoveryDeadline(target),
    };
    return recoveryHandlers.suspend(target.identity) && lease === target;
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

    const recovery = target.recovery;
    const onRecovered =
      recovery && target.identity
        ? recoveryHandlers?.prepareRetry(target.identity)
        : undefined;
    if (recovery) recovery.attempts += 1;
    const result = await service.getOwnAttendance(
      target.scope.meetingId,
      (observation) => {
        check.observation = observation;
      },
      recovery
        ? {
            timeoutMs: Math.min(
              attendanceRequestTimeoutMs,
              Math.max(1, Math.floor(target.expiresAt - now())),
            ),
            signal: recovery.cancellation.signal,
          }
        : undefined,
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
      if (!allowRecovery(target, check)) return lose(target, reason, message);
      report(target, 'reconnecting', reason);
      return refusal(message);
    }
    const { participant, meetingStatus } = result.value;
    if (meetingStatus !== 'in_progress') {
      return lose(
        target,
        meetingStatus === 'ended' ? 'meeting_ended' : 'meeting_not_live',
        'The meeting is no longer live. The microphone was turned off.',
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
    if (participant.consentState !== 'granted') {
      const reason =
        participant.consentState === 'withdrawn'
          ? 'consent_withdrawn'
          : participant.consentState === 'declined'
            ? 'consent_declined'
            : 'consent_missing';
      return lose(target, reason, consentRequired);
    }
    const verifiedAt = now();
    if (verifiedAt >= target.expiresAt)
      return lose(target, 'lease_expired', expired);
    target.identity ??= Object.freeze({
      ...target.scope,
      accountId: account.userId,
      apiOrigin,
    });
    target.conferenceApp = participant.conferenceApp ?? null;
    target.expiresAt = verifiedAt + authorizationLeaseMs;
    clearRecovery(target);
    report(target, recovery ? 'recovered' : 'verified', null);
    onRecovered?.();
    return { ok: true, value: target.identity };
  }

  function scheduleRecovery(target: Lease, attempts: number): void {
    const delay = attempts === 0 ? 0 : recoveryBackoffMs;
    if (target.expiresAt - now() <= delay) return;
    target.timer = setTimeout(() => {
      target.timer = null;
      if (lease !== target || expiredOrChanged(target)) return;
      void checkLease(target, 'recovery');
    }, delay).unref();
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
        if (target.recovery) scheduleRecovery(target, target.recovery.attempts);
        else schedule(target, check.beganAt);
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
    // Resume requires a check started after the decision to resume. A poll
    // already in flight can still revoke the lease and prevent that request.
    if (trigger === 'resume' && target.request) await target.request;
    if (lease !== target) return refusal(consentRequired);
    const invalid = expiredOrChanged(target);
    if (invalid) return invalid;
    if (target.recovery) return refusal(unavailable);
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
        account: null,
        identity: null,
        conferenceApp: null,
        check: null,
        request: null,
        timer: null,
        recovery: null,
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
    valid: () => currentIdentity() !== null,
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
