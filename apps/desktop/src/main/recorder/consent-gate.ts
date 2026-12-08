import type { DesktopResult, RecordingScope } from '../../bridge';
import type {
  createAccountService,
  RecordingAccount,
} from '../account-service';
import type { RecordingIdentity } from './recording-store';

export const authorizationCheckIntervalMs = 1_000;
const authorizationLeaseMs = 2_500;
const unavailable =
  'Recording authorization could not be verified. Reconnect and enable the microphone again.';
const expired =
  'The recording authorization check expired. Reconnect and enable the microphone again.';
const unreachable =
  'TraceMate could not reach the server to verify recording consent. Reconnect and enable the microphone again.';
const consentRequired =
  'Recording requires current consent for this live meeting.';

function refusal(message: string): DesktopResult<never> {
  return { ok: false, error: { kind: 'forbidden', message } };
}

interface Lease {
  scope: RecordingScope;
  expiresAt: number;
  account: RecordingAccount | null;
  identity: RecordingIdentity | null;
  request: Promise<DesktopResult<RecordingIdentity>> | null;
}

export function createRecordingAuthorization(
  service: Pick<
    ReturnType<typeof createAccountService>,
    'getOwnAttendance' | 'getRecordingAccount'
  >,
  apiOrigin: string | null,
  onLost: (message: string) => void,
  now = () => performance.now(),
) {
  let lease: Lease | null = null;

  function clear(message?: string): void {
    const previous = lease;
    lease = null;
    if (message && previous) onLost(message);
  }

  function currentIdentity(participantId?: string): RecordingIdentity | null {
    if (
      !lease?.account?.isCurrent() ||
      lease.expiresAt <= now() ||
      (participantId !== undefined &&
        lease.scope.participantId !== participantId.toLowerCase())
    )
      return null;
    return lease.identity;
  }

  async function verify(
    target: Lease,
  ): Promise<DesktopResult<RecordingIdentity>> {
    const account = target.account ?? (await service.getRecordingAccount());
    if (lease !== target) return refusal(consentRequired);
    if (!account) {
      clear(consentRequired);
      return {
        ok: false,
        error: { kind: 'signed-out', message: 'Sign in to record.' },
      };
    }
    if (!apiOrigin || !account.isCurrent()) {
      clear(consentRequired);
      return refusal(consentRequired);
    }

    const result = await service.getOwnAttendance(target.scope.meetingId);
    if (lease !== target) return refusal(consentRequired);
    if (target.expiresAt <= now()) {
      clear(expired);
      return refusal(expired);
    }
    if (!result.ok) {
      const message =
        result.error.kind === 'network' ? unreachable : unavailable;
      clear(message);
      return refusal(message);
    }
    const { participant, meetingStatus } = result.value;
    if (meetingStatus !== 'in_progress') {
      const message =
        'The meeting is no longer live. The microphone was turned off.';
      clear(message);
      return refusal(message);
    }
    if (
      !account.isCurrent() ||
      participant?.meetingId !== target.scope.meetingId ||
      participant.id !== target.scope.participantId ||
      participant.userId !== account.userId ||
      participant.consentState !== 'granted'
    ) {
      clear(consentRequired);
      return refusal(consentRequired);
    }
    target.account = account;
    target.identity ??= Object.freeze({
      ...target.scope,
      accountId: account.userId,
      apiOrigin,
    });
    target.expiresAt = now() + authorizationLeaseMs;
    return { ok: true, value: target.identity };
  }

  function check(target: Lease): Promise<DesktopResult<RecordingIdentity>> {
    target.request ??= verify(target)
      .catch(() => {
        if (lease === target) clear(unavailable);
        return refusal(unavailable);
      })
      .finally(() => {
        target.request = null;
      });
    return target.request;
  }

  async function refresh(
    participantId?: string,
  ): Promise<DesktopResult<RecordingIdentity>> {
    if (
      !lease ||
      (participantId !== undefined &&
        lease.scope.participantId !== participantId.toLowerCase())
    )
      return refusal(consentRequired);
    if (lease.expiresAt <= now()) {
      clear(expired);
      return refusal(expired);
    }
    return check(lease);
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
        request: null,
      };
      lease = target;
      const result = await check(target);
      if (!result.ok) return result;
      return lease === target && currentIdentity() === result.value
        ? { ok: true, value: null }
        : refusal(consentRequired);
    },
    refresh,
    currentIdentity,
    valid: () => currentIdentity() !== null,
    poll(): void {
      if (lease) void refresh();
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
