import type {
  ExpectedRecordingParticipant,
  ProcessingOmission,
  ProcessingOmissionReason,
  RecordingSessionCoverage,
} from '@tracemate/contracts';
import { isUuid } from '../projects/authorization.js';
import type { FinalizeChoice } from './partial-inputs.js';

/**
 * Partial finalize (Task 3.4, ADR 030 D9). The leader names whom to leave out.
 * Nothing here ever drops a participant on its own.
 */

export const maxOmittedParticipants = 50;

/** Reads one list of participant IDs: lowercase, sorted, distinct, at most 50. */
function readIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > maxOmittedParticipants)
    return undefined;
  if (!value.every(isUuid)) return undefined;
  const ids = value.map((id) => id.toLowerCase());
  return new Set(ids).size === ids.length ? ids.sort() : undefined;
}

const choiceFields = new Set([
  'omitParticipantIds',
  'processAvailableParticipantIds',
]);

/**
 * Reads the optional Finalize body. Returns the participants to leave out and
 * those to process with the audio they have (FIX-04), each in lowercase and
 * sorted, or undefined when the body is malformed. No body, `{}` and empty
 * lists ask for complete coverage. The sorted form makes the same choice in
 * another order the same idempotent request. A participant cannot be in both
 * lists.
 */
export function readFinalizeRequest(body: unknown): FinalizeChoice | undefined {
  if (body === undefined) return { omit: [], available: [] };
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return undefined;
  const fields = Object.keys(body);
  if (!fields.every((field) => choiceFields.has(field))) return undefined;
  const values = body as Record<string, unknown>;
  const omit =
    'omitParticipantIds' in values ? readIds(values.omitParticipantIds) : [];
  const available =
    'processAvailableParticipantIds' in values
      ? readIds(values.processAvailableParticipantIds)
      : [];
  if (!omit || !available) return undefined;
  if (available.some((id) => omit.includes(id))) return undefined;
  return { omit, available };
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
