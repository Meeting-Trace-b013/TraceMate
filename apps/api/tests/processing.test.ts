import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { withheldFromViewer } from '../src/modules/processing/http.js';
import { missingSequenceRanges } from '../src/modules/recordings/coverage.js';
import { readRecordingFinalize } from '../src/modules/recordings/inputs.js';
import {
  isRetryableLockError,
  toJob,
} from '../src/modules/processing/store.js';
import {
  hasCapability,
  projectRoles,
} from '../src/modules/projects/capabilities.js';

const chunks = (...sequences: number[]) =>
  sequences.map((sequence) => ({ sequence }));

describe('withheldFromViewer (FIX-08)', () => {
  const body = {
    inputCoverage: 'partial' as const,
    omissions: [{ participantId: 'p1', sessionId: null, reason: 'no_audio' }],
    partialInputs: [{ participantId: 'p2' }],
  };
  const asRole = (role?: string) =>
    ({
      projectAccess: role ? { projectId: 'x', userId: 'y', role } : undefined,
    }) as unknown as FastifyRequest;

  it('gives the lists to Leaders and Co-Leaders', () => {
    for (const role of ['leader', 'co_leader'])
      expect(withheldFromViewer(asRole(role), body)).toBe(body);
  });

  it('keeps the coverage and empties the lists for anyone else', () => {
    for (const role of ['member', undefined])
      expect(withheldFromViewer(asRole(role), body)).toEqual({
        inputCoverage: 'partial',
        omissions: [],
        partialInputs: [],
      });
  });

  it('does not add partial inputs to a summary, which has none', () => {
    const summary = { inputCoverage: 'partial' as const, omissions: [] };
    expect(withheldFromViewer(asRole('member'), summary)).toEqual(summary);
    expect(withheldFromViewer(asRole('member'), summary)).not.toHaveProperty(
      'partialInputs',
    );
  });
});

describe('missingSequenceRanges', () => {
  it('reports nothing for an unsealed manifest', () => {
    expect(missingSequenceRanges(null, chunks(0, 2))).toEqual([]);
  });

  it('reports inclusive ranges for the holes in a sealed manifest', () => {
    expect(missingSequenceRanges(6, chunks(1, 2, 5))).toEqual([
      { first: 0, last: 0 },
      { first: 3, last: 4 },
    ]);
    expect(missingSequenceRanges(3, [])).toEqual([{ first: 0, last: 2 }]);
    expect(missingSequenceRanges(3, chunks(0, 1, 2))).toEqual([]);
    expect(missingSequenceRanges(0, [])).toEqual([]);
  });

  it('reports the tail and ignores receipts beyond the sealed count', () => {
    expect(missingSequenceRanges(4, chunks(0, 1))).toEqual([
      { first: 2, last: 3 },
    ]);
    expect(missingSequenceRanges(2, chunks(0, 1, 7))).toEqual([]);
  });
});

describe('readRecordingFinalize', () => {
  const valid = {
    expectedChunkCount: 3,
    captureGaps: [
      { startOffsetMs: 1_000, endOffsetMs: 2_000, kind: 'paused' },
      { startOffsetMs: 2_000, endOffsetMs: 3_000, kind: 'interrupted' },
    ],
    clockSamples: [
      {
        offsetMs: 0,
        estimatedServerTime: '2026-12-11T10:00:00.000Z',
        uncertaintyMs: 40,
      },
      {
        offsetMs: 5_000,
        estimatedServerTime: '2026-12-11T10:00:05.010Z',
        uncertaintyMs: 40,
      },
    ],
  };

  it('accepts ordered gaps of both kinds and increasing clock samples', () => {
    expect(readRecordingFinalize(valid)).toEqual(valid);
    expect(
      readRecordingFinalize({
        expectedChunkCount: 0,
        captureGaps: [],
        clockSamples: [],
      }),
    ).toBeDefined();
  });

  it.each([
    ['no body', undefined],
    ['an extra field', { ...valid, extra: 1 }],
    ['a negative count', { ...valid, expectedChunkCount: -1 }],
    ['a fractional count', { ...valid, expectedChunkCount: 1.5 }],
    ['missing gaps', { ...valid, captureGaps: undefined }],
    [
      'an empty gap',
      {
        ...valid,
        captureGaps: [{ startOffsetMs: 5, endOffsetMs: 5, kind: 'paused' }],
      },
    ],
    [
      'overlapping gaps',
      {
        ...valid,
        captureGaps: [
          { startOffsetMs: 0, endOffsetMs: 2_000, kind: 'paused' },
          { startOffsetMs: 1_000, endOffsetMs: 3_000, kind: 'paused' },
        ],
      },
    ],
    [
      'an unknown gap kind',
      {
        ...valid,
        captureGaps: [{ startOffsetMs: 0, endOffsetMs: 1, kind: 'muted' }],
      },
    ],
    [
      'repeated clock sample offsets',
      {
        ...valid,
        clockSamples: [valid.clockSamples[0], valid.clockSamples[0]],
      },
    ],
    [
      'a clock sample without a UTC time',
      {
        ...valid,
        clockSamples: [
          { offsetMs: 0, estimatedServerTime: 'noon', uncertaintyMs: 1 },
        ],
      },
    ],
  ])('rejects %s', (_name, value) => {
    expect(readRecordingFinalize(value)).toBeUndefined();
  });
});

describe('processing capabilities', () => {
  it('lets only Leaders and Co-Leaders read coverage and request processing', () => {
    for (const role of projectRoles) {
      const manager = role === 'co_leader' || role === 'leader';
      expect(hasCapability(role, 'recordings.readCoverage')).toBe(manager);
      expect(hasCapability(role, 'processing.request')).toBe(manager);
      expect(hasCapability(role, 'processing.read')).toBe(true);
    }
  });
});

describe('isRetryableLockError', () => {
  it.each(['55P03', '40P01', '40001'])('retries SQLSTATE %s', (code) => {
    expect(isRetryableLockError({ code })).toBe(true);
    expect(
      isRetryableLockError(new Error('wrapped', { cause: { code } })),
    ).toBe(true);
  });

  it('does not retry other failures', () => {
    for (const error of [
      undefined,
      null,
      new Error('boom'),
      { code: '23505' },
      { cause: { cause: { code: '42P01' } } },
    ])
      expect(isRetryableLockError(error)).toBe(false);
  });
});

describe('toJob', () => {
  const row = {
    id: '11111111-1111-4111-8111-111111111111',
    meetingId: '22222222-2222-4222-8222-222222222222',
    requestedBy: '33333333-3333-4333-8333-333333333333',
    status: 'failed' as const,
    inputCoverage: 'complete' as const,
    omissions: [],
    progressPercent: 40,
    currentStage: 'transcribing' as const,
    stageCheckpoints: { transcribing: { done: 1 } },
    attemptCount: 2,
    leaseOwner: 'worker-secret-name',
    leaseUntil: new Date('2026-12-11T10:00:00.000Z'),
    errorStage: 'transcribing' as const,
    errorCode: 'worker_error',
    errorMessage: 'Stopped.',
    internalWithdrawals: [{ participantId: 'p', at: '2026-12-11T10:00:00Z' }],
    leaseEpoch: 7,
    partialInputs: [],
    previousJobId: null,
    rerunMode: null,
    supersededAt: null,
    transcriptSealedAt: new Date('2026-12-11T09:20:00.000Z'),
    transcriptLineCount: 3,
    itemsSealedAt: null,
    createdAt: new Date('2026-12-11T09:00:00.000Z'),
    updatedAt: new Date('2026-12-11T09:30:00.000Z'),
  };

  it('returns only the public job fields and never internal state', () => {
    const job = toJob(row as Parameters<typeof toJob>[0]);
    expect(Object.keys(job).sort()).toEqual(
      [
        'createdAt',
        'failure',
        'id',
        'inputCoverage',
        'meetingId',
        'omissions',
        'partialInputs',
        'previousJobId',
        'progressPercent',
        'rerunMode',
        'status',
        'supersededAt',
      ].sort(),
    );
    expect(job.failure).toEqual({
      stage: 'transcribing',
      code: 'worker_error',
      message: 'Stopped.',
    });
    expect(job.createdAt).toBe('2026-12-11T09:00:00.000Z');
    const text = JSON.stringify(job);
    for (const hidden of [
      'worker-secret-name',
      'internalWithdrawals',
      'requestedBy',
      row.requestedBy,
      'leaseOwner',
      'leaseEpoch',
    ])
      expect(text).not.toContain(hidden);
  });

  it('has no failure for a job that did not fail', () => {
    const job = toJob({
      ...row,
      status: 'queued',
      errorStage: null,
      errorCode: null,
      errorMessage: null,
    } as Parameters<typeof toJob>[0]);
    expect(job.failure).toBeNull();
  });
});
