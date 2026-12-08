import type { MeetingParticipant } from '@tracemate/contracts';
import type { AccountService } from '../account-service';

/**
 * Consent decisions main has read from the API in this run. The recorder may
 * start only for a participant whose latest decision here is `granted` and
 * who belongs to the signed-in account. The renderer cannot write to it.
 */
export interface ConsentGate {
  record(participant: MeetingParticipant): void;
  isGranted(participantId: string, userId: string): boolean;
  clear(): void;
}

export function createConsentGate(): ConsentGate {
  const decisions = new Map<
    string,
    { userId: string; consent: MeetingParticipant['consentState'] }
  >();
  return {
    record(participant) {
      decisions.set(participant.id.toLowerCase(), {
        userId: participant.userId.toLowerCase(),
        consent: participant.consentState,
      });
    },
    isGranted(participantId, userId) {
      const decision = decisions.get(participantId.toLowerCase());
      return (
        decision !== undefined &&
        decision.consent === 'granted' &&
        decision.userId === userId.toLowerCase()
      );
    },
    clear() {
      decisions.clear();
    },
  };
}

/**
 * Wraps the account service so every join result updates the gate and
 * sign-out forgets it. Other calls pass through unchanged.
 */
export function withConsentTracking(
  service: AccountService,
  gate: ConsentGate,
  beforeSignOut: () => Promise<void> = async () => undefined,
): AccountService {
  return {
    ...service,
    async joinMeeting(input) {
      const result = await service.joinMeeting(input);
      if (result.ok) gate.record(result.value.participant);
      return result;
    },
    async signOut() {
      await beforeSignOut();
      gate.clear();
      return service.signOut();
    },
  };
}
