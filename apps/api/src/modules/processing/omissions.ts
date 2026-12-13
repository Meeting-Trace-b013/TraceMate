import type {
  ExpectedRecordingParticipant,
  ProcessingOmission,
  ProcessingOmissionReason,
  RecordingSessionCoverage,
} from '@tracemate/contracts';
import { isUuid } from '../projects/authorization.js';

/**
 * Partial finalize (Task 3.4, ADR 030 D9). The leader names whom to leave out.
 * Nothing here ever drops a participant on its own.
 */

export const maxOmittedParticipants = 50;

/**
 * Reads the optional Finalize body. Returns the named participant IDs in
 * lowercase and sorted, an empty list for complete coverage (no body, `{}` or
 * an empty list), or undefined when the body is malformed. The sorted form
 * makes the same choice in another order the same idempotent request.
 */
export function readFinalizeRequest(body: unknown): string[] | undefined {
  if (body === undefined) return [];
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return undefined;
  const fields = Object.keys(body);
  if (fields.length === 0) return [];
  if (fields.length !== 1 || fields[0] !== 'omitParticipantIds')
    return undefined;
  const value = (body as { omitParticipantIds: unknown }).omitParticipantIds;
  if (!Array.isArray(value) || value.length > maxOmittedParticipants)
    return undefined;
  if (!value.every(isUuid)) return undefined;
  const ids = value.map((id) => id.toLowerCase());
  return new Set(ids).size === ids.length ? ids.sort() : undefined;
}

/**
 * Why one session of a left-out participant is not an input. A specific reason
 * is used whenever it is true. `participant_omitted` covers the rest: a complete
 * session beside an incomplete one, a sealed session with no chunk, and a sealed
 * session whose consent grant is no longer the current one.
 */
export function omissionReason(
  session: RecordingSessionCoverage,
): ProcessingOmissionReason {
  if (session.expectedChunkCount === null) return 'unfinished_session';
  if (session.missingSequenceRanges.length > 0) return 'missing_chunks';
  return 'participant_omitted';
}

/** One entry for each session, or one with no session for a participant without any. */
export function omissionsFor(
  participant: ExpectedRecordingParticipant,
): ProcessingOmission[] {
  const { participantId } = participant;
  if (participant.sessions.length === 0)
    return [{ participantId, sessionId: null, reason: 'no_audio' }];
  return participant.sessions.map((session) => ({
    participantId,
    sessionId: session.sessionId,
    reason: omissionReason(session),
  }));
}

export type OmissionPlan =
  | { kind: 'invalid_omission' }
  | { kind: 'recordings_incomplete' }
  | { kind: 'no_recordings_to_process' }
  | {
      kind: 'freeze';
      sessionIds: string[];
      omissions: ProcessingOmission[];
    };

/**
 * Decides what Finalize does with the expected set it read under the meeting
 * lock. `omitted` comes from `readFinalizeRequest`, so it has no duplicates.
 */
export function planOmissions(
  expected: readonly ExpectedRecordingParticipant[],
  omitted: readonly string[],
): OmissionPlan {
  const incomplete = new Set(
    expected
      .filter(({ uploadStatus }) => uploadStatus !== 'complete')
      .map(({ participantId }) => participantId),
  );
  // One answer for a complete, unknown, foreign, declined, pending or withdrawn
  // ID, so a refusal says nothing about anyone's consent.
  if (!omitted.every((id) => incomplete.has(id)))
    return { kind: 'invalid_omission' };
  // Everyone who is not complete has to be named.
  if (incomplete.size > omitted.length)
    return { kind: 'recordings_incomplete' };
  if (expected.length === incomplete.size)
    // With nobody named this is the empty expected set, answered as before.
    return omitted.length
      ? { kind: 'no_recordings_to_process' }
      : { kind: 'recordings_incomplete' };
  const named = new Set(omitted);
  return {
    kind: 'freeze',
    sessionIds: expected
      .filter(({ participantId }) => !named.has(participantId))
      .flatMap(({ sessions }) => sessions.map(({ sessionId }) => sessionId)),
    omissions: expected
      .filter(({ participantId }) => named.has(participantId))
      .flatMap(omissionsFor),
  };
}
