import type { MeetingRecordingCoverage } from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  omissionReasonLabel,
  readinessText,
} from '../src/renderer/meetings/finalize-labels';
import {
  assessFinalization,
  availableAudioDetail,
  coverageRows,
  effectiveChoices,
  finalizeChoiceKey,
  groupOmissions,
  groupPartialInputs,
  hasUsableAudio,
  isUsableSession,
  leftOutGroups,
  partialInputDetail,
  recordingTime,
  sessionDetail,
  stageSteps,
  type FinalizeChoices,
} from '../src/renderer/meetings/finalize-model';
import {
  completeEntry,
  coverage,
  incompleteEntry,
  missingEntry,
  otherParticipantId,
  otherSessionId,
  participantId,
  processingJob,
  sessionId,
  thirdParticipantId,
} from './fakes/api';

const none: FinalizeChoices = new Map();
const choices = (entries: [string, 'available' | 'omit'][]): FinalizeChoices =>
  new Map(entries.map(([id, choice]) => [id.toLowerCase(), choice]));

/** An incomplete participant whose only session was recorded under an earlier grant. */
const earlierGrantEntry = (
  id = otherParticipantId,
): MeetingRecordingCoverage['expectedParticipants'][number] => ({
  participantId: id,
  uploadStatus: 'incomplete',
  sessions: [
    {
      sessionId: otherSessionId,
      uploadStatus: 'incomplete',
      expectedChunkCount: 4,
      receivedChunkCount: 4,
      missingSequenceRanges: [],
    },
  ],
});

describe('Finalize eligibility (Task 3.21, FIX-04)', () => {
  it('previews each server rule in order', () => {
    expect(
      assessFinalization(coverage([completeEntry()], 'in_progress'), none),
    ).toEqual({ kind: 'not-ended' });
    expect(assessFinalization(coverage([]), none)).toEqual({
      kind: 'nobody-expected',
    });
    expect(
      assessFinalization(coverage([missingEntry(), earlierGrantEntry()]), none),
    ).toEqual({ kind: 'no-complete' });
    expect(assessFinalization(coverage([completeEntry()]), none)).toEqual({
      kind: 'ready-complete',
    });
    expect(
      assessFinalization(
        coverage([completeEntry(), incompleteEntry(), missingEntry()]),
        choices([[otherParticipantId, 'omit']]),
      ),
    ).toEqual({ kind: 'blocked', undecided: [thirdParticipantId] });
  });

  it('never leaves anyone out or processes missing audio unless chosen, and ignores a stale choice', () => {
    const full = coverage([completeEntry(), incompleteEntry()]);
    expect(assessFinalization(full, none).kind).toBe('blocked');
    expect(
      assessFinalization(
        full,
        choices([[otherParticipantId.toUpperCase(), 'omit']]),
      ),
    ).toEqual({
      kind: 'ready-partial',
      omitted: [otherParticipantId],
      available: [],
    });
    expect(
      assessFinalization(full, choices([[otherParticipantId, 'available']])),
    ).toEqual({
      kind: 'ready-partial',
      omitted: [],
      available: [otherParticipantId],
    });
    // A complete participant can never be in the choice.
    expect(
      effectiveChoices(
        coverage([completeEntry()]),
        choices([[participantId, 'omit']]),
      ),
    ).toEqual({ omitted: [], available: [] });
  });

  it('processes available audio only where some audio can be used', () => {
    const meeting = coverage([
      completeEntry(),
      incompleteEntry(),
      missingEntry(),
    ]);
    // Nobody can be processed without audio: the choice does not count.
    expect(
      assessFinalization(
        meeting,
        choices([
          [otherParticipantId, 'available'],
          [thirdParticipantId, 'available'],
        ]),
      ),
    ).toEqual({ kind: 'blocked', undecided: [thirdParticipantId] });
    expect(
      assessFinalization(
        meeting,
        choices([
          [otherParticipantId, 'available'],
          [thirdParticipantId, 'omit'],
        ]),
      ),
    ).toEqual({
      kind: 'ready-partial',
      omitted: [thirdParticipantId],
      available: [otherParticipantId],
    });
    expect(hasUsableAudio(incompleteEntry())).toBe(true);
    expect(hasUsableAudio(missingEntry())).toBe(false);
    expect(hasUsableAudio(earlierGrantEntry())).toBe(false);
    expect(hasUsableAudio(completeEntry())).toBe(false);
    expect(
      isUsableSession({
        sessionId,
        uploadStatus: 'incomplete',
        expectedChunkCount: null,
        receivedChunkCount: 2,
        missingSequenceRanges: [],
      }),
    ).toBe(true);
  });

  it('can process a meeting where nobody is complete, but not one where nobody is included', () => {
    const meeting = coverage([incompleteEntry(), missingEntry()]);
    expect(assessFinalization(meeting, none)).toEqual({
      kind: 'blocked',
      undecided: [otherParticipantId, thirdParticipantId],
    });
    expect(
      assessFinalization(
        meeting,
        choices([
          [otherParticipantId, 'omit'],
          [thirdParticipantId, 'omit'],
        ]),
      ),
    ).toEqual({ kind: 'nothing-included' });
    const ready = assessFinalization(
      meeting,
      choices([
        [otherParticipantId, 'available'],
        [thirdParticipantId, 'omit'],
      ]),
    );
    expect(ready.kind).toBe('ready-partial');
    expect(readinessText(ready, 1, 1).title).toBe(
      'Ready with 1 incomplete recording and without 1 participant',
    );
    expect(readinessText({ kind: 'nothing-included' }, 1, 1).title).toBe(
      'No recording would be processed',
    );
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
    expect(
      finalizeChoiceKey([thirdParticipantId, otherParticipantId], []),
    ).toBe(
      finalizeChoiceKey(
        [otherParticipantId.toUpperCase(), thirdParticipantId],
        [],
      ),
    );
    expect(finalizeChoiceKey([], [])).not.toBe(
      finalizeChoiceKey([otherParticipantId], []),
    );
    // The same person left out or processed with their audio is another choice.
    expect(finalizeChoiceKey([otherParticipantId], [])).not.toBe(
      finalizeChoiceKey([], [otherParticipantId]),
    );
  });
});

describe('partial audio (FIX-04)', () => {
  it('counts what processing the received audio means for a participant', () => {
    const [row] = coverageRows(coverage([incompleteEntry()]), {});
    expect(availableAudioDetail(row!)).toBe(
      '7 of 10 chunks received · 3 missing',
    );
    const [open] = coverageRows(
      coverage([
        {
          participantId: otherParticipantId,
          uploadStatus: 'incomplete',
          sessions: [
            {
              sessionId,
              uploadStatus: 'incomplete',
              expectedChunkCount: null,
              receivedChunkCount: 1,
              missingSequenceRanges: [],
            },
          ],
        },
      ]),
      {},
    );
    expect(availableAudioDetail(open!)).toBe(
      '1 chunk received · total not known yet',
    );
  });

  it('describes the gaps a job has, on the recording clock', () => {
    expect(recordingTime(0)).toBe('0:00');
    expect(recordingTime(65_400)).toBe('1:05');
    expect(recordingTime(3_725_000)).toBe('1:02:05');
    const input = {
      participantId: otherParticipantId,
      sessionId: otherSessionId,
      includedChunkCount: 7,
      expectedChunkCount: 10,
      missingSequenceRanges: [
        { first: 3, last: 4 },
        { first: 9, last: 9 },
      ],
      missingIntervals: [
        { startOffsetMs: 30_000, endOffsetMs: 50_000 },
        { startOffsetMs: 90_000, endOffsetMs: null },
      ],
    };
    expect(partialInputDetail(input)).toBe(
      '7 of 10 chunks processed · no audio 0:30–0:50, from 1:30 to the end',
    );
    expect(
      partialInputDetail({
        ...input,
        includedChunkCount: 1,
        expectedChunkCount: null,
        missingSequenceRanges: [],
        missingIntervals: [],
      }),
    ).toBe('1 chunk processed · the end of the recording may be missing');
    const job = processingJob({
      inputCoverage: 'partial',
      partialInputs: [
        input,
        { ...input, participantId: otherParticipantId.toUpperCase() },
      ],
    });
    expect(groupPartialInputs(job)).toEqual([
      {
        participantId: otherParticipantId,
        details: [partialInputDetail(input), partialInputDetail(input)],
      },
    ]);
    // An unusable session of the same person is noted, not listed as left out.
    const mixed = processingJob({
      inputCoverage: 'partial',
      partialInputs: [input],
      omissions: [
        {
          participantId: otherParticipantId.toUpperCase(),
          sessionId,
          reason: 'participant_omitted',
        },
        {
          participantId: thirdParticipantId,
          sessionId: null,
          reason: 'no_audio',
        },
      ],
    });
    expect(groupPartialInputs(mixed)[0]?.details).toEqual([
      partialInputDetail(input),
      '1 other session could not be used',
    ]);
    expect(leftOutGroups(mixed)).toEqual([
      { participantId: thirdParticipantId, reasons: ['no_audio'] },
    ]);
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
