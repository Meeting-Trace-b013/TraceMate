import { describe, expect, it } from 'vitest';
import {
  omissionReasonLabel,
  readinessText,
} from '../src/renderer/meetings/finalize-labels';
import {
  assessFinalization,
  effectiveOmissions,
  groupOmissions,
  omissionChoiceKey,
  sessionDetail,
  stageSteps,
} from '../src/renderer/meetings/finalize-model';
import {
  completeEntry,
  coverage,
  incompleteEntry,
  missingEntry,
  otherParticipantId,
  otherSessionId,
  processingJob,
  sessionId,
  thirdParticipantId,
} from './fakes/api';

const none = new Set<string>();

describe('Finalize eligibility (Task 3.21)', () => {
  it('previews each server rule in order', () => {
    expect(
      assessFinalization(coverage([completeEntry()], 'in_progress'), none),
    ).toEqual({ kind: 'not-ended' });
    expect(assessFinalization(coverage([]), none)).toEqual({
      kind: 'nobody-expected',
    });
    expect(
      assessFinalization(coverage([missingEntry(), incompleteEntry()]), none),
    ).toEqual({ kind: 'no-complete' });
    expect(assessFinalization(coverage([completeEntry()]), none)).toEqual({
      kind: 'ready-complete',
    });
    expect(
      assessFinalization(
        coverage([completeEntry(), incompleteEntry(), missingEntry()]),
        new Set([otherParticipantId]),
      ),
    ).toEqual({ kind: 'blocked', undecided: [thirdParticipantId] });
  });

  it('never leaves anyone out unless chosen, and ignores a stale choice', () => {
    const full = coverage([completeEntry(), incompleteEntry()]);
    expect(assessFinalization(full, none).kind).toBe('blocked');
    expect(
      assessFinalization(full, new Set([otherParticipantId.toUpperCase()])),
    ).toEqual({ kind: 'ready-partial', omitted: [otherParticipantId] });
    // A complete participant can never be in the choice.
    expect(
      effectiveOmissions(
        coverage([completeEntry()]),
        new Set([completeEntry().participantId]),
      ),
    ).toEqual([]);
  });

  it('reports complete coverage the server will not accept as unavailable', () => {
    const refused = {
      ...coverage([completeEntry()]),
      eligibleForFinalization: false,
    } as ReturnType<typeof coverage>;
    const readiness = assessFinalization(refused, none);
    expect(readiness).toEqual({ kind: 'unavailable' });
    expect(readinessText(readiness, 0, 0).title).toBe(
      'Processing is not available',
    );
  });

  it('gives one key per choice regardless of order and case', () => {
    expect(omissionChoiceKey([thirdParticipantId, otherParticipantId])).toBe(
      omissionChoiceKey([otherParticipantId.toUpperCase(), thirdParticipantId]),
    );
    expect(omissionChoiceKey([])).not.toBe(
      omissionChoiceKey([otherParticipantId]),
    );
  });
});

describe('session detail', () => {
  it('describes complete, unsealed, empty and gapped sessions', () => {
    expect(sessionDetail(completeEntry().sessions[0])).toBe(
      '12 of 12 chunks received',
    );
    expect(
      sessionDetail({
        sessionId,
        uploadStatus: 'incomplete',
        expectedChunkCount: null,
        receivedChunkCount: 1,
        missingSequenceRanges: [],
      }),
    ).toBe('1 chunk received · recording not finished on the laptop');
    expect(
      sessionDetail({
        sessionId,
        uploadStatus: 'incomplete',
        expectedChunkCount: 0,
        receivedChunkCount: 0,
        missingSequenceRanges: [],
      }),
    ).toBe('Finished with no audio');
    // The server marks a sealed empty session complete, but not its owner.
    expect(
      sessionDetail({
        sessionId,
        uploadStatus: 'complete',
        expectedChunkCount: 0,
        receivedChunkCount: 0,
        missingSequenceRanges: [],
      }),
    ).toBe('Finished with no audio');
    expect(
      sessionDetail({
        sessionId,
        uploadStatus: 'incomplete',
        expectedChunkCount: 4,
        receivedChunkCount: 4,
        missingSequenceRanges: [],
      }),
    ).toBe(
      '4 of 4 chunks received · recorded under an earlier consent decision',
    );
    expect(
      sessionDetail({
        sessionId,
        uploadStatus: 'incomplete',
        expectedChunkCount: 3,
        receivedChunkCount: 2,
        missingSequenceRanges: [{ first: 1, last: 1 }],
      }),
    ).toBe('2 of 3 chunks received · missing chunk 1');
    expect(sessionDetail(incompleteEntry().sessions[0])).toBe(
      '7 of 10 chunks received · missing chunks 3–4, 9',
    );
  });
});

describe('processing progress', () => {
  it('shows a queued job with every stage waiting', () => {
    expect(
      stageSteps(processingJob()).every((step) => step.state === 'waiting'),
    ).toBe(true);
  });

  it('groups omissions by participant and keeps unknown reasons readable', () => {
    const job = processingJob({
      inputCoverage: 'partial',
      omissions: [
        {
          participantId: otherParticipantId,
          sessionId,
          reason: 'participant_omitted',
        },
        {
          participantId: otherParticipantId,
          sessionId: otherSessionId,
          reason: 'missing_chunks',
        },
        {
          participantId: otherParticipantId.toUpperCase(),
          sessionId: null,
          reason: 'missing_chunks',
        },
      ],
    });
    expect(groupOmissions(job)).toEqual([
      {
        participantId: otherParticipantId,
        reasons: ['participant_omitted', 'missing_chunks'],
      },
    ]);
    expect(omissionReasonLabel('participant_omitted')).toBe(
      'left out by choice',
    );
    expect(omissionReasonLabel('interrupted_capture')).toBe('left out');
  });
});
