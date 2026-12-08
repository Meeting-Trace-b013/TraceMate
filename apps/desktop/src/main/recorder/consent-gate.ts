import type { DesktopResult, RecordingScope } from '../../bridge';
import type { AccountService } from '../account-service';

export const authorizationCheckIntervalMs = 1_000;
const authorizationLeaseMs = 2_500;
const unavailable =
  'Recording authorization could not be verified. Reconnect and enable the microphone again.';
const consentRequired =
  'Recording requires current consent for this live meeting.';

function refusal(message: string): DesktopResult<null> {
  return { ok: false, error: { kind: 'forbidden', message } };
}

interface Lease {
  scope: RecordingScope;
  expiresAt: number;
  authorized: boolean;
  request: Promise<DesktopResult<null>> | null;
}

export function createRecordingAuthorization(
  service: Pick<AccountService, 'getOwnAttendance' | 'getSession'>,
  onLost: (message: string) => void,
  now = () => performance.now(),
) {
  let lease: Lease | null = null;

  function clear(message?: string): void {
    const previous = lease;
    lease = null;
    if (message && previous) onLost(message);
  }

  function valid(participantId?: string): boolean {
    if (!lease || lease.expiresAt <= now()) return false;
    return (
      participantId === undefined ||
      lease.scope.participantId === participantId.toLowerCase()
    );
  }

  async function verify(target: Lease): Promise<DesktopResult<null>> {
    // Bind the response to the active lease and to the account that made the request.
    const before = await service.getSession();
    const result = await service.getOwnAttendance(target.scope.meetingId);
    const after = await service.getSession();
    if (lease !== target) return refusal(consentRequired);
    if (!result.ok || target.expiresAt <= now()) {
      clear(unavailable);
      return refusal(unavailable);
    }
    const { participant, meetingStatus } = result.value;
    if (meetingStatus !== 'in_progress') {
      const message =
        'The meeting is no longer live. The microphone was turned off.';
      clear(message);
      return refusal(message);
    }
    if (
      before.status !== 'signed-in' ||
      after.status !== 'signed-in' ||
      before.session.user.id !== after.session.user.id ||
      participant?.id !== target.scope.participantId ||
      participant.userId !== after.session.user.id ||
      participant.consentState !== 'granted'
    ) {
      clear(consentRequired);
      return refusal(consentRequired);
    }
    target.authorized = true;
    target.expiresAt = now() + authorizationLeaseMs;
    return { ok: true, value: null };
  }

  function check(target: Lease): Promise<DesktopResult<null>> {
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

  return {
    async enable(scope: RecordingScope): Promise<DesktopResult<null>> {
      if (lease)
        return refusal(
          'Turn off the current microphone before enabling another.',
        );
      // The initial check has a deadline but no active permission.
      const target: Lease = {
        scope: {
          meetingId: scope.meetingId.toLowerCase(),
          participantId: scope.participantId.toLowerCase(),
        },
        expiresAt: now() + authorizationLeaseMs,
        authorized: false,
        request: null,
      };
      lease = target;
      const result = await check(target);
      return lease === target
        ? result
        : result.ok
          ? refusal(consentRequired)
          : result;
    },
    async refresh(participantId?: string): Promise<DesktopResult<null>> {
      if (
        !lease ||
        (participantId !== undefined &&
          lease.scope.participantId !== participantId.toLowerCase())
      ) {
        return refusal(consentRequired);
      }
      if (lease.expiresAt <= now()) {
        clear(unavailable);
        return refusal(unavailable);
      }
      return check(lease);
    },
    valid(participantId?: string): boolean {
      return (
        lease !== null && lease.authorized === true && valid(participantId)
      );
    },
    poll(): void {
      if (lease) void this.refresh();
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
