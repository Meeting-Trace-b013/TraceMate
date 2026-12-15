import { randomUUID } from 'node:crypto';
import type {
  ExpectedRecordingParticipant,
  RecordingSessionCoverage,
} from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  maxOmittedParticipants,
  omissionReason,
  omissionsFor,
  readFinalizeRequest,
} from '../src/modules/processing/omissions.js';
import { planFinalize } from '../src/modules/processing/partial-inputs.js';

/** Leave-out only, as before FIX-04 added processing available audio. */
const planOmissions = (
  expected: ExpectedRecordingParticipant[],
  omit: string[],
) => planFinalize(expected, { omit, available: [] }, new Map());

const complete = (chunks = 3) =>
  ({
    sessionId: randomUUID(),
    uploadStatus: 'complete',
    receivedChunkCount: chunks,
    expectedChunkCount: chunks,
    missingSequenceRanges: [],
  }) satisfies RecordingSessionCoverage;
/** An `incomplete` coverage entry: unsealed, missing chunks, or neither. */
const incomplete = (
  expectedChunkCount: number | null,
  receivedChunkCount: number,
  missingSequenceRanges: { first: number; last: number }[] = [],
) =>
  ({
    sessionId: randomUUID(),
    uploadStatus: 'incomplete',
    receivedChunkCount,
    expectedChunkCount,
    missingSequenceRanges,
  }) satisfies RecordingSessionCoverage;

const done = (...sessions: ReturnType<typeof complete>[]) => {
  const first = sessions[0] ?? complete();
  return {
    participantId: randomUUID(),
    uploadStatus: 'complete',
    sessions: [first, ...sessions.slice(1)],
  } satisfies ExpectedRecordingParticipant;
};
const behind = (
  first: RecordingSessionCoverage,
  ...rest: RecordingSessionCoverage[]
) =>
  ({
    participantId: randomUUID(),
    uploadStatus: 'incomplete',
    sessions: [first, ...rest],
  }) satisfies ExpectedRecordingParticipant;
const absent = () =>
  ({
    participantId: randomUUID(),
    uploadStatus: 'missing',
    sessions: [],
  }) satisfies ExpectedRecordingParticipant;

describe('readFinalizeRequest', () => {
  const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('treats no body, an empty object and an empty list as complete coverage', () => {
    for (const body of [
      undefined,
      {},
      { omitParticipantIds: [] },
      { processAvailableParticipantIds: [] },
    ])
      expect(readFinalizeRequest(body)).toEqual({ omit: [], available: [] });
  });

  it('returns the IDs in lowercase and in one order', () => {
    expect(
      readFinalizeRequest({ omitParticipantIds: [b.toUpperCase(), a] }),
    ).toEqual({ omit: [a, b], available: [] });
    expect(readFinalizeRequest({ omitParticipantIds: [a, b] })).toEqual({
      omit: [a, b],
      available: [],
    });
    expect(
      readFinalizeRequest({
        omitParticipantIds: [b],
        processAvailableParticipantIds: [a.toUpperCase()],
      }),
    ).toEqual({ omit: [b], available: [a] });
  });

  it('accepts 50 IDs and refuses 51', () => {
    const ids = Array.from({ length: maxOmittedParticipants }, () =>
      randomUUID(),
    );
    expect(maxOmittedParticipants).toBe(50);
    expect(readFinalizeRequest({ omitParticipantIds: ids })?.omit).toHaveLength(
      50,
    );
    expect(
      readFinalizeRequest({ omitParticipantIds: [...ids, randomUUID()] }),
    ).toBeUndefined();
    expect(
      readFinalizeRequest({
        processAvailableParticipantIds: [...ids, randomUUID()],
      }),
    ).toBeUndefined();
  });

  it('refuses malformed bodies', () => {
    for (const body of [
      null,
      [],
      [a],
      'text',
      7,
      { partial: true },
      { omitParticipantIds: [a], partial: true },
      { omitParticipantIds: a },
      { omitParticipantIds: null },
      { omitParticipantIds: {} },
      { omitParticipantIds: ['not-a-uuid'] },
      { omitParticipantIds: [a, 3] },
      { omitParticipantIds: [null] },
      { omitParticipantIds: [a, a] },
      // The same ID in another case is still a duplicate.
      { omitParticipantIds: [a, a.toUpperCase()] },
      { processAvailableParticipantIds: a },
      { processAvailableParticipantIds: [a, a] },
      { processAvailableParticipantIds: ['not-a-uuid'] },
      // One participant cannot be both left out and processed (FIX-04).
      { omitParticipantIds: [a], processAvailableParticipantIds: [a] },
      {
        omitParticipantIds: [a],
        processAvailableParticipantIds: [a.toUpperCase()],
      },
    ])
      expect(readFinalizeRequest(body), JSON.stringify(body)).toBeUndefined();
  });
});

describe('omission reasons', () => {
  it('uses unfinished_session for a session that is not sealed', () => {
    expect(omissionReason(incomplete(null, 0))).toBe('unfinished_session');
    expect(omissionReason(incomplete(null, 4))).toBe('unfinished_session');
  });

  it('uses missing_chunks for a sealed session with holes', () => {
    expect(omissionReason(incomplete(3, 2, [{ first: 1, last: 1 }]))).toBe(
      'missing_chunks',
    );
    expect(omissionReason(incomplete(3, 0, [{ first: 0, last: 2 }]))).toBe(
      'missing_chunks',
    );
  });

  it('uses participant_omitted for a session with no fault of its own', () => {
    // Complete beside an incomplete one.
    expect(omissionReason(complete())).toBe('participant_omitted');
    // Sealed with zero chunks.
    expect(omissionReason(complete(0))).toBe('participant_omitted');
    // Sealed with every chunk under a consent grant that is no longer current:
    // coverage reports it incomplete with nothing missing.
    expect(omissionReason(incomplete(3, 3))).toBe('participant_omitted');
  });

  it('writes one entry without a session for a participant who has none', () => {
    const participant = absent();
    expect(omissionsFor(participant)).toEqual([
      {
        participantId: participant.participantId,
        sessionId: null,
        reason: 'no_audio',
      },
    ]);
  });

  it('writes one entry per session, the complete ones too, and never interrupted_capture', () => {
    const sessions = [
      complete(),
      incomplete(null, 1),
      incomplete(2, 1, [{ first: 1, last: 1 }]),
    ] as const;
    const participant = behind(...sessions);
    expect(omissionsFor(participant)).toEqual(
      ['participant_omitted', 'unfinished_session', 'missing_chunks'].map(
        (reason, index) => ({
          participantId: participant.participantId,
          sessionId: sessions[index]!.sessionId,
          reason,
        }),
      ),
    );
  });
});

describe('planFinalize with participants left out', () => {
  it('freezes every session when nobody is named and everybody is complete', () => {
    const a = done(complete(), complete());
    const b = done();
    expect(planOmissions([a, b], [])).toEqual({
      kind: 'freeze',
      sessionIds: [...a.sessions, ...b.sessions].map((s) => s.sessionId),
      partial: [],
      omissions: [],
    });
  });

  it('leaves out every session of a named participant', () => {
    const kept = done();
    const good = complete();
    const bad = incomplete(null, 1);
    const left = behind(good, bad);
    const gone = absent();
    expect(
      planOmissions(
        [kept, left, gone],
        [left.participantId, gone.participantId],
      ),
    ).toEqual({
      kind: 'freeze',
      sessionIds: [kept.sessions[0].sessionId],
      partial: [],
      omissions: [...omissionsFor(left), ...omissionsFor(gone)],
    });
  });

  it('gives one answer for a complete or an unknown ID', () => {
    const kept = done();
    const gone = absent();
    for (const omitted of [
      [kept.participantId],
      [randomUUID()],
      [gone.participantId, kept.participantId],
    ])
      expect(planOmissions([kept, gone], omitted)).toEqual({
        kind: 'invalid_omission',
      });
  });

  it('still blocks on an incomplete participant who was not named', () => {
    const kept = done();
    const first = absent();
    const second = behind(incomplete(null, 1));
    expect(planOmissions([kept, first, second], [first.participantId])).toEqual(
      { kind: 'recordings_incomplete' },
    );
  });

  it('refuses to process nothing', () => {
    const first = absent();
    const second = behind(incomplete(null, 1));
    expect(
      planOmissions(
        [first, second],
        [first.participantId, second.participantId],
      ),
    ).toEqual({ kind: 'no_recordings_to_process' });
    // An empty expected set keeps the answer it had before partial finalize.
    expect(planOmissions([], [])).toEqual({ kind: 'recordings_incomplete' });
    expect(planOmissions([], [randomUUID()])).toEqual({
      kind: 'invalid_omission',
    });
  });
});
