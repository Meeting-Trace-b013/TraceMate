import { randomUUID } from 'node:crypto';
import type {
  ExpectedRecordingParticipant,
  RecordingSessionCoverage,
} from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  knownMissingRanges,
  missingIntervals,
  partialInputOf,
  planFinalize,
  type ReceivedChunk,
  type UsableSession,
} from '../src/modules/processing/partial-inputs.js';

const chunkMs = 30_000;
/** Chunks of 30 s at their own offsets, the way a recorder writes them. */
const chunks = (...sequences: number[]): ReceivedChunk[] =>
  sequences.map((sequence) => ({
    sequence,
    startOffsetMs: sequence * chunkMs,
    durationMs: chunkMs,
  }));

function session(
  participantId: string,
  expectedChunkCount: number | null,
  received: ReceivedChunk[],
): UsableSession {
  return {
    sessionId: randomUUID(),
    participantId,
    expectedChunkCount,
    startedAt: new Date('2026-12-15T10:00:00.000Z'),
    clockUncertaintyMs: 40,
    captureGaps: [],
    clockSamples: [],
    chunks: received,
  };
}

/** The coverage entry the API derives for a usable session. */
function coverageOf(usable: UsableSession): RecordingSessionCoverage {
  const missing = knownMissingRanges(usable.expectedChunkCount, usable.chunks);
  return usable.expectedChunkCount !== null &&
    missing.length === 0 &&
    usable.chunks.length === usable.expectedChunkCount
    ? {
        sessionId: usable.sessionId,
        uploadStatus: 'complete',
        receivedChunkCount: usable.chunks.length,
        expectedChunkCount: usable.expectedChunkCount,
        missingSequenceRanges: [],
      }
    : {
        sessionId: usable.sessionId,
        uploadStatus: 'incomplete',
        receivedChunkCount: usable.chunks.length,
        expectedChunkCount: usable.expectedChunkCount,
        // Coverage reports ranges only against a sealed manifest.
        missingSequenceRanges:
          usable.expectedChunkCount === null ? [] : missing,
      };
}

function participant(...sessions: UsableSession[]) {
  const entries = sessions.map(coverageOf);
  const participantId = sessions[0]!.participantId;
  return entries.every((entry) => entry.uploadStatus === 'complete') &&
    entries.length > 0
    ? ({
        participantId,
        uploadStatus: 'complete',
        sessions: entries as [
          Extract<RecordingSessionCoverage, { uploadStatus: 'complete' }>,
        ],
      } satisfies ExpectedRecordingParticipant)
    : ({
        participantId,
        uploadStatus: 'incomplete',
        sessions: entries as [RecordingSessionCoverage],
      } satisfies ExpectedRecordingParticipant);
}

describe('missing ranges and intervals (FIX-04)', () => {
  it('finds a missing first chunk and starts its interval at the session start', () => {
    const received = chunks(1, 2, 3);
    const ranges = knownMissingRanges(4, received);
    expect(ranges).toEqual([{ first: 0, last: 0 }]);
    expect(missingIntervals(ranges, received)).toEqual([
      { startOffsetMs: 0, endOffsetMs: chunkMs },
    ]);
  });

  it('finds a missing middle chunk between its neighbours', () => {
    const received = chunks(0, 1, 3);
    const ranges = knownMissingRanges(4, received);
    expect(ranges).toEqual([{ first: 2, last: 2 }]);
    expect(missingIntervals(ranges, received)).toEqual([
      { startOffsetMs: 2 * chunkMs, endOffsetMs: 3 * chunkMs },
    ]);
  });

  it('finds missing final chunks and leaves their end open', () => {
    const received = chunks(0, 1);
    const ranges = knownMissingRanges(4, received);
    expect(ranges).toEqual([{ first: 2, last: 3 }]);
    expect(missingIntervals(ranges, received)).toEqual([
      { startOffsetMs: 2 * chunkMs, endOffsetMs: null },
    ]);
  });

  it('keeps several missing ranges apart', () => {
    const received = chunks(1, 3, 4, 7);
    const ranges = knownMissingRanges(9, received);
    expect(ranges).toEqual([
      { first: 0, last: 0 },
      { first: 2, last: 2 },
      { first: 5, last: 6 },
      { first: 8, last: 8 },
    ]);
    expect(missingIntervals(ranges, received)).toEqual([
      { startOffsetMs: 0, endOffsetMs: chunkMs },
      { startOffsetMs: 2 * chunkMs, endOffsetMs: 3 * chunkMs },
      { startOffsetMs: 5 * chunkMs, endOffsetMs: 7 * chunkMs },
      { startOffsetMs: 8 * chunkMs, endOffsetMs: null },
    ]);
  });

  it('keeps a pause inside a missing interval rather than closing it early', () => {
    // Chunk 2 is missing and chunk 3 started after a 10 s pause.
    const received: ReceivedChunk[] = [
      { sequence: 0, startOffsetMs: 0, durationMs: chunkMs },
      { sequence: 1, startOffsetMs: chunkMs, durationMs: chunkMs },
      { sequence: 3, startOffsetMs: 100_000, durationMs: chunkMs },
    ];
    expect(missingIntervals(knownMissingRanges(4, received), received)).toEqual(
      [{ startOffsetMs: 2 * chunkMs, endOffsetMs: 100_000 }],
    );
  });

  it('shows only the holes it knows of in an unsealed session', () => {
    const received = chunks(0, 2, 3);
    expect(knownMissingRanges(null, received)).toEqual([{ first: 1, last: 1 }]);
    expect(knownMissingRanges(null, chunks(2))).toEqual([
      { first: 0, last: 1 },
    ]);
    expect(knownMissingRanges(null, chunks(0, 1))).toEqual([]);
  });

  it('marks an unsealed session partial even without a known hole', () => {
    const open = session(randomUUID(), null, chunks(0, 1));
    expect(partialInputOf(open)).toMatchObject({
      includedChunkCount: 2,
      expectedChunkCount: null,
      missingSequenceRanges: [],
      missingIntervals: [],
    });
    expect(
      partialInputOf(session(randomUUID(), 2, chunks(0, 1))),
    ).toBeUndefined();
  });
});

describe('planFinalize with processing available audio (FIX-04)', () => {
  const none = { omit: [], available: [] };

  it('takes the chunks a named participant has and records what is missing', () => {
    const complete = session(randomUUID(), 2, chunks(0, 1));
    const gappy = session(randomUUID(), 4, chunks(0, 2));
    const plan = planFinalize(
      [participant(complete), participant(gappy)],
      { omit: [], available: [gappy.participantId] },
      new Map([[gappy.participantId, [gappy]]]),
    );
    expect(plan).toEqual({
      kind: 'freeze',
      sessionIds: [complete.sessionId],
      partial: [
        {
          session: gappy,
          input: {
            participantId: gappy.participantId,
            sessionId: gappy.sessionId,
            includedChunkCount: 2,
            expectedChunkCount: 4,
            missingSequenceRanges: [
              { first: 1, last: 1 },
              { first: 3, last: 3 },
            ],
            missingIntervals: [
              { startOffsetMs: chunkMs, endOffsetMs: 2 * chunkMs },
              { startOffsetMs: 3 * chunkMs, endOffsetMs: null },
            ],
          },
        },
      ],
      omissions: [],
    });
  });

  it('lets a meeting with no complete recording process what it has', () => {
    const a = session(randomUUID(), 3, chunks(0, 1));
    const b = session(randomUUID(), null, chunks(0));
    const plan = planFinalize(
      [participant(a), participant(b)],
      { omit: [], available: [a.participantId, b.participantId] },
      new Map([
        [a.participantId, [a]],
        [b.participantId, [b]],
      ]),
    );
    expect(plan.kind).toBe('freeze');
    if (plan.kind === 'freeze') expect(plan.partial).toHaveLength(2);
  });

  it('mixes the three choices and still blocks on anyone left waiting', () => {
    const kept = session(randomUUID(), 1, chunks(0));
    const gappy = session(randomUUID(), 3, chunks(0, 2));
    const left = session(randomUUID(), 3, chunks(0));
    const waiting = session(randomUUID(), 2, chunks(0));
    const expected = [kept, gappy, left, waiting].map((s) => participant(s));
    const usable = new Map([[gappy.participantId, [gappy]]]);
    expect(
      planFinalize(
        expected,
        { omit: [left.participantId], available: [gappy.participantId] },
        usable,
      ),
    ).toEqual({ kind: 'recordings_incomplete' });
    const plan = planFinalize(
      expected,
      {
        omit: [left.participantId, waiting.participantId],
        available: [gappy.participantId],
      },
      usable,
    );
    expect(plan.kind).toBe('freeze');
    if (plan.kind !== 'freeze') return;
    expect(plan.sessionIds).toEqual([kept.sessionId]);
    expect(plan.partial.map((p) => p.session.sessionId)).toEqual([
      gappy.sessionId,
    ]);
    expect(plan.omissions.map((o) => o.participantId).sort()).toEqual(
      [left.participantId, waiting.participantId].sort(),
    );
  });

  it('takes the usable sessions of a participant and names the others', () => {
    const id = randomUUID();
    const sealedWhole = session(id, 2, chunks(0, 1));
    const gappy = session(id, 3, chunks(1));
    const empty = session(id, 2, []);
    // Opened under an earlier grant, before a withdrawal and a new grant. It
    // was stranded before ADR 037 and is now part of the same track (C3, C4).
    const earlierGrant = session(id, 2, chunks(0, 1));
    const plan = planFinalize(
      [participant(sealedWhole, gappy, empty, earlierGrant)],
      { omit: [], available: [id] },
      new Map([[id, [sealedWhole, gappy, empty, earlierGrant]]]),
    );
    expect(plan.kind).toBe('freeze');
    if (plan.kind !== 'freeze') return;
    expect(plan.sessionIds).toEqual([
      sealedWhole.sessionId,
      earlierGrant.sessionId,
    ]);
    expect(plan.partial.map((p) => p.session.sessionId)).toEqual([
      gappy.sessionId,
    ]);
    expect(plan.omissions).toEqual([
      {
        participantId: id,
        sessionId: empty.sessionId,
        reason: 'missing_chunks',
      },
    ]);
  });

  it('gives one refusal for a named participant without usable audio', () => {
    const kept = session(randomUUID(), 1, chunks(0));
    const empty = session(randomUUID(), 2, []);
    const absentId = randomUUID();
    const expected = [
      participant(kept),
      participant(empty),
      {
        participantId: absentId,
        uploadStatus: 'missing',
        sessions: [],
      } satisfies ExpectedRecordingParticipant,
    ];
    const usable = new Map([[empty.participantId, [empty]]]);
    for (const available of [
      [kept.participantId], // complete
      [randomUUID()], // unknown, declined, pending or withdrawn
      [empty.participantId], // no chunk
      [absentId], // no session at all
    ])
      expect(
        planFinalize(expected, { omit: [], available }, usable),
        JSON.stringify(available),
      ).toEqual({ kind: 'invalid_omission' });
  });

  it('processes the available audio of a session from an earlier grant (ADR 037)', () => {
    // Before ADR 037 this participant was refused: their only audio was opened
    // under a grant that a later one replaced.
    const earlier = session(randomUUID(), 2, chunks(0));
    const plan = planFinalize(
      [participant(earlier)],
      { omit: [], available: [earlier.participantId] },
      new Map([[earlier.participantId, [earlier]]]),
    );
    expect(plan.kind).toBe('freeze');
    if (plan.kind !== 'freeze') return;
    expect(plan.partial.map((p) => p.session.sessionId)).toEqual([
      earlier.sessionId,
    ]);
  });

  it('keeps the earlier answers when nobody is processed', () => {
    expect(planFinalize([], none, new Map())).toEqual({
      kind: 'recordings_incomplete',
    });
    const gone = session(randomUUID(), 2, chunks(0));
    expect(
      planFinalize(
        [participant(gone)],
        { omit: [gone.participantId], available: [] },
        new Map(),
      ),
    ).toEqual({ kind: 'no_recordings_to_process' });
  });
});
