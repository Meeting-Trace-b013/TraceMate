import type { ProcessingJob } from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  createAccountService,
  describeFailure,
  maxFinalizeParticipantPages,
} from '../src/main/account-service';
import type { ApiResponse } from '../src/main/api-client';
import {
  isMeetingRecordingCoverage,
  isProcessingJob,
} from '../src/main/api-validation';
import {
  apiError,
  authSession,
  completeEntry,
  coverage,
  fakeTransport,
  fakeVault,
  incompleteEntry,
  meetingId,
  missingEntry,
  now,
  ok,
  otherParticipantId,
  otherSessionId,
  participant,
  participantId,
  processingJob,
  secretToken,
  thirdParticipantId,
  user,
} from './fakes/api';

const meetingPath = `/api/v1/meetings/${meetingId}`;
const coveragePath = `GET ${meetingPath}/recording-coverage`;
const participantsPath = `GET ${meetingPath}/participants`;
const latestPath = `GET ${meetingPath}/processing-jobs/latest`;
const finalizePath = `POST ${meetingPath}/processing-jobs`;
const otherMeetingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

async function signedIn(routes: Parameters<typeof fakeTransport>[0]) {
  const api = fakeTransport({
    'POST /api/v1/auth/sessions': ok(authSession(), 201),
    ...routes,
  });
  const accounts = createAccountService({
    transport: api.transport,
    vault: fakeVault(),
    now: () => now,
  });
  await accounts.signIn({ email: user.email, password: 'pw' });
  api.requests.length = 0;
  return { ...api, accounts };
}

const page = (items: unknown[], nextCursor: string | null = null) =>
  ok({ items, nextCursor });

describe('reading the Finalize overview (Task 3.21)', () => {
  it('reads coverage, names only expected participants and the latest job', async () => {
    const { accounts, requests } = await signedIn({
      [coveragePath]: ok(
        coverage([completeEntry(), incompleteEntry(), missingEntry()]),
      ),
      [participantsPath]: page([
        participant({ consentState: 'granted', displayName: 'Mona Adel' }),
        participant({
          id: otherParticipantId,
          consentState: 'granted',
          displayName: 'Omar',
        }),
        // Declined: never expected, so never named on this screen.
        participant({
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          consentState: 'declined',
          displayName: 'Declined Dana',
        }),
      ]),
      [latestPath]: apiError(404, 'processing_job_not_found'),
    });

    const result = await accounts.getFinalizeOverview(meetingId);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.latestJob).toBeNull();
    expect(result.value.names).toEqual({
      [participantId]: 'Mona Adel',
      [otherParticipantId]: 'Omar',
    });
    expect(JSON.stringify(result)).not.toContain('Declined Dana');
    expect(JSON.stringify(result)).not.toContain(secretToken);
    expect(result.value.coverage.expectedParticipants).toHaveLength(3);
    expect(
      requests.map((request) => `${request.method} ${request.path}`),
    ).toEqual([coveragePath, participantsPath, latestPath]);
    expect(requests.every((request) => request.token === secretToken)).toBe(
      true,
    );
  });

  it('also names who joined without recorded audio', async () => {
    const { accounts } = await signedIn({
      [coveragePath]: ok({
        ...coverage([completeEntry()]),
        noAudioParticipantIds: [otherParticipantId],
      }),
      [participantsPath]: page([
        participant({ displayName: 'Mona Adel' }),
        participant({ id: otherParticipantId, displayName: 'Omar' }),
      ]),
      [latestPath]: apiError(404, 'processing_job_not_found'),
    });
    const result = await accounts.getFinalizeOverview(meetingId);
    expect(result.ok && result.value.names).toEqual({
      [participantId]: 'Mona Adel',
      [otherParticipantId]: 'Omar',
    });
  });

  it('skips the participant list when nobody is expected', async () => {
    const { accounts, requests } = await signedIn({
      [coveragePath]: ok(coverage([])),
      [latestPath]: ok(processingJob()),
    });
    const result = await accounts.getFinalizeOverview(meetingId);
    expect(result.ok && result.value.names).toEqual({});
    expect(result.ok && result.value.latestJob?.status).toBe('queued');
    expect(requests).toHaveLength(2);
  });

  it('follows participant pages and stops at a repeating cursor', async () => {
    let calls = 0;
    const { accounts } = await signedIn({
      [coveragePath]: ok(coverage([completeEntry(), incompleteEntry()])),
      [participantsPath]: () => {
        calls += 1;
        return page([participant({ displayName: 'Mona Adel' })], 'again');
      },
      [`${participantsPath}?cursor=again`]: () => {
        calls += 1;
        return page(
          [participant({ id: otherParticipantId, displayName: 'Omar' })],
          'again',
        );
      },
      [latestPath]: apiError(404, 'processing_job_not_found'),
    });
    const result = await accounts.getFinalizeOverview(meetingId);
    expect(result.ok && result.value.names).toEqual({
      [participantId]: 'Mona Adel',
      [otherParticipantId]: 'Omar',
    });
    expect(calls).toBe(2);
    expect(calls).toBeLessThanOrEqual(maxFinalizeParticipantPages);
  });

  it('refuses coverage for another meeting or with broken readiness', async () => {
    const broken = {
      ...coverage([incompleteEntry()]),
      uploadReady: true,
    };
    for (const body of [
      { ...coverage([completeEntry()]), meetingId: otherMeetingId },
      broken,
      {
        ...coverage([completeEntry()], 'in_progress'),
        eligibleForFinalization: true,
        uploadReady: true,
      },
      coverage([completeEntry(), completeEntry()]),
      {
        ...coverage([]),
        expectedParticipants: [
          { participantId, uploadStatus: 'missing', sessions: [{}] },
        ],
      },
    ]) {
      const { accounts } = await signedIn({ [coveragePath]: ok(body) });
      const result = await accounts.getFinalizeOverview(meetingId);
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
  });

  it('passes on the role and missing-meeting refusals', async () => {
    const forbidden = await signedIn({
      [coveragePath]: apiError(403, 'forbidden'),
    });
    const result = await forbidden.accounts.getFinalizeOverview(meetingId);
    expect(!result.ok && result.error.kind).toBe('forbidden');

    // A 404 for the meeting is not "no job yet".
    const gone = await signedIn({
      [coveragePath]: ok(coverage([])),
      [latestPath]: apiError(404, 'meeting_not_found'),
    });
    const missing = await gone.accounts.getFinalizeOverview(meetingId);
    expect(!missing.ok && missing.error.kind).toBe('not-found');
  });

  it('ends the sign-in on a 401', async () => {
    const { accounts } = await signedIn({
      [coveragePath]: apiError(401, 'unauthorized'),
    });
    const result = await accounts.getFinalizeOverview(meetingId);
    expect(!result.ok && result.error.kind).toBe('signed-out');
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
  });
});

describe('reading the latest processing job', () => {
  it('returns the job, null before Finalize, and refuses another meeting', async () => {
    const running = await signedIn({
      [latestPath]: ok(
        processingJob({ status: 'transcribing', progressPercent: 40 }),
      ),
    });
    const job = await running.accounts.getLatestProcessingJob(meetingId);
    expect(job.ok && job.value?.progressPercent).toBe(40);

    const none = await signedIn({
      [latestPath]: apiError(404, 'processing_job_not_found'),
    });
    expect(await none.accounts.getLatestProcessingJob(meetingId)).toEqual({
      ok: true,
      value: null,
    });

    const foreign = await signedIn({
      [latestPath]: ok(processingJob({ meetingId: otherMeetingId })),
    });
    const refused = await foreign.accounts.getLatestProcessingJob(meetingId);
    expect(!refused.ok && refused.error.kind).toBe('invalid-response');
  });
});

describe('retrying a failed job (ADR 033)', () => {
  const jobId = processingJob().id;
  const path = `POST /api/v1/processing-jobs/${jobId}/reruns`;
  const input = { meetingId, jobId, requestId: 'retry-1' };
  const resumed = (values: Partial<ProcessingJob> = {}) =>
    processingJob({
      id: '99999999-9999-4999-8999-999999999999',
      previousJobId: jobId,
      rerunMode: 'resume_from_checkpoint',
      ...values,
    });

  it('asks to resume with the submission key and returns the new job', async () => {
    const { accounts, requests } = await signedIn({
      [path]: ok(resumed(), 202),
    });
    const result = await accounts.resumeProcessing(input);
    expect(result.ok && result.value.previousJobId).toBe(jobId);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      body: { mode: 'resume_from_checkpoint' },
      idempotencyKey: 'retry-1',
      token: secretToken,
    });
  });

  it('refuses a job that does not continue the failed one', async () => {
    for (const wrong of [
      resumed({ meetingId: otherMeetingId }),
      resumed({ previousJobId: null }),
      resumed({ rerunMode: 'from_start' }),
    ]) {
      const { accounts } = await signedIn({ [path]: ok(wrong, 202) });
      const result = await accounts.resumeProcessing(input);
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
  });

  it('explains a job that was already replaced', async () => {
    const { accounts } = await signedIn({
      [path]: apiError(409, 'job_superseded'),
    });
    const result = await accounts.resumeProcessing(input);
    expect(!result.ok && result.error).toMatchObject({
      kind: 'conflict',
      code: 'job_superseded',
      message: expect.stringContaining('processed again'),
    });
  });
});

describe('requesting Finalize & process', () => {
  it('asks for complete coverage with an empty body and the submission key', async () => {
    const { accounts, requests } = await signedIn({
      [finalizePath]: ok(processingJob(), 202),
    });
    const result = await accounts.requestProcessing({
      meetingId,
      omitParticipantIds: [],
      processAvailableParticipantIds: [],
      requestId: 'finalize-1',
    });
    expect(result.ok && result.value.status).toBe('queued');
    expect(requests[0]).toMatchObject({
      method: 'POST',
      body: {},
      idempotencyKey: 'finalize-1',
      token: secretToken,
    });
  });

  it('names the participants to leave out and checks the partial job', async () => {
    const partial = processingJob({
      inputCoverage: 'partial',
      omissions: [
        {
          participantId: otherParticipantId,
          sessionId: otherSessionId,
          reason: 'missing_chunks',
        },
        {
          participantId: thirdParticipantId,
          sessionId: null,
          reason: 'no_audio',
        },
      ],
    });
    const { accounts, requests } = await signedIn({
      [finalizePath]: ok(partial, 202),
    });
    const result = await accounts.requestProcessing({
      meetingId,
      omitParticipantIds: [otherParticipantId, thirdParticipantId],
      processAvailableParticipantIds: [],
      requestId: 'finalize-2',
    });
    expect(result.ok && result.value.inputCoverage).toBe('partial');
    expect(requests[0]?.body).toEqual({
      omitParticipantIds: [otherParticipantId, thirdParticipantId],
    });
  });

  const partialInput = {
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

  it('accepts a participant whose usable session was complete and other session left out (FIX-04)', async () => {
    const job = processingJob({
      inputCoverage: 'partial',
      omissions: [
        {
          participantId: otherParticipantId,
          sessionId: otherSessionId,
          reason: 'participant_omitted',
        },
      ],
    });
    const { accounts } = await signedIn({ [finalizePath]: ok(job, 202) });
    const result = await accounts.requestProcessing({
      meetingId,
      omitParticipantIds: [],
      processAvailableParticipantIds: [otherParticipantId],
      requestId: 'finalize-5',
    });
    expect(result.ok).toBe(true);
  });

  it('names the participants to process with their audio and checks the gaps (FIX-04)', async () => {
    const partial = processingJob({
      inputCoverage: 'partial',
      omissions: [
        {
          participantId: thirdParticipantId,
          sessionId: null,
          reason: 'no_audio',
        },
      ],
      partialInputs: [partialInput],
    });
    const { accounts, requests } = await signedIn({
      [finalizePath]: ok(partial, 202),
    });
    const result = await accounts.requestProcessing({
      meetingId,
      omitParticipantIds: [thirdParticipantId],
      processAvailableParticipantIds: [otherParticipantId],
      requestId: 'finalize-4',
    });
    expect(result.ok && result.value.partialInputs).toEqual([partialInput]);
    expect(requests[0]).toMatchObject({
      body: {
        omitParticipantIds: [thirdParticipantId],
        processAvailableParticipantIds: [otherParticipantId],
      },
      idempotencyKey: 'finalize-4',
    });
  });

  it('refuses a job that does not match the choice sent', async () => {
    const partialOf = (inputs: unknown[]) =>
      processingJob({
        inputCoverage: 'partial',
        partialInputs: inputs as ProcessingJob['partialInputs'],
      });
    const cases: [string[], unknown, string[]?][] = [
      [[], processingJob({ inputCoverage: 'partial' })],
      [[otherParticipantId], processingJob()],
      [
        [otherParticipantId],
        processingJob({
          inputCoverage: 'partial',
          omissions: [
            {
              participantId: thirdParticipantId,
              sessionId: null,
              reason: 'no_audio',
            },
          ],
        }),
      ],
      [[], processingJob({ meetingId: otherMeetingId })],
      [[], { ...processingJob(), progressPercent: 101 }],
      // FIX-04: a job without the chosen audio, with someone else's, with
      // malformed gaps, or a complete job that claims gaps.
      [[], processingJob(), [otherParticipantId]],
      [
        [],
        partialOf([{ ...partialInput, participantId: thirdParticipantId }]),
        [otherParticipantId],
      ],
      [[], partialOf([partialInput]), []],
      [
        [],
        partialOf([
          {
            ...partialInput,
            missingIntervals: [{ startOffsetMs: 5, endOffsetMs: 5 }],
          },
        ]),
        [otherParticipantId],
      ],
      [
        [],
        partialOf([{ ...partialInput, includedChunkCount: 0 }]),
        [otherParticipantId],
      ],
      [
        [],
        { ...processingJob(), partialInputs: [partialInput] },
        [otherParticipantId],
      ],
      [[], { ...processingJob(), partialInputs: undefined }],
    ];
    for (const [omitParticipantIds, body, available = []] of cases) {
      const { accounts } = await signedIn({ [finalizePath]: ok(body, 202) });
      const result = await accounts.requestProcessing({
        meetingId,
        omitParticipantIds,
        processAvailableParticipantIds: available,
        requestId: 'finalize-3',
      });
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
  });

  it('explains each Finalize refusal in words', async () => {
    const expectations: [ApiResponse, string, RegExp][] = [
      [
        apiError(409, 'recordings_incomplete'),
        'conflict',
        /missing or incomplete/u,
      ],
      [apiError(409, 'meeting_not_ended'), 'conflict', /End the meeting/u],
      [
        apiError(409, 'processing_already_requested'),
        'conflict',
        /already requested/u,
      ],
      [apiError(409, 'invalid_omission'), 'conflict', /choose again/u],
      [
        apiError(409, 'no_recordings_to_process'),
        'conflict',
        /At least one complete recording, or audio that arrived/u,
      ],
      [apiError(503, 'processing_busy'), 'server-unavailable', /busy/u],
      [apiError(403, 'forbidden'), 'forbidden', /role/u],
    ];
    for (const [response, kind, message] of expectations) {
      const error = describeFailure(response);
      expect(error.kind).toBe(kind);
      expect(error.message).toMatch(message);
      expect(error.code).toBe(
        response.kind === 'error' ? response.error?.code : undefined,
      );
    }
  });
});

describe('processing response validators', () => {
  it('accepts an unknown omission reason and rejects malformed jobs', () => {
    expect(
      isProcessingJob(
        processingJob({
          inputCoverage: 'partial',
          omissions: [
            { participantId, sessionId: null, reason: 'new_reason' as never },
          ],
        }),
      ),
    ).toBe(true);
    for (const bad of [
      { ...processingJob(), status: 'paused' },
      { ...processingJob(), progressPercent: -1 },
      {
        ...processingJob(),
        failure: { stage: 'nowhere', code: 'x', message: '' },
      },
      {
        ...processingJob(),
        omissions: [{ participantId, sessionId: null, reason: 'Bad Reason' }],
      },
      { ...processingJob(), rerunMode: 'sometimes' },
      { ...processingJob(), createdAt: 'yesterday' },
    ]) {
      expect(isProcessingJob(bad)).toBe(false);
    }
  });

  it('rejects coverage whose complete session still lists missing chunks', () => {
    const entry = completeEntry();
    const bad = coverage([
      {
        ...entry,
        sessions: [
          {
            ...entry.sessions[0],
            missingSequenceRanges: [{ first: 1, last: 1 }],
          },
        ],
      } as never,
    ]);
    expect(isMeetingRecordingCoverage(bad)).toBe(false);
    expect(isMeetingRecordingCoverage(coverage([completeEntry()]))).toBe(true);
    // Who recorded nothing: known IDs, once each and never also expected.
    const silent = (noAudioParticipantIds: unknown) =>
      isMeetingRecordingCoverage({
        ...coverage([entry]),
        noAudioParticipantIds,
      });
    expect(silent([])).toBe(true);
    expect(silent([otherParticipantId])).toBe(true);
    expect(silent([entry.participantId.toUpperCase()])).toBe(false);
    expect(silent([otherParticipantId, otherParticipantId])).toBe(false);
    expect(silent(['nobody'])).toBe(false);
    expect(
      isMeetingRecordingCoverage(
        coverage([
          {
            ...incompleteEntry(),
            sessions: [
              {
                ...incompleteEntry().sessions[0],
                missingSequenceRanges: [{ first: 4, last: 3 }],
              },
            ],
          } as never,
        ]),
      ),
    ).toBe(false);
  });
});
