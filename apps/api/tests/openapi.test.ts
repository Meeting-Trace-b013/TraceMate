import { fileURLToPath } from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import {
  healthPath,
  type APIError,
  type AudioChunkMetadata,
  type ExtractedItem,
  type Meeting,
  type MeetingParticipant,
  type ProcessingJob,
  type Project,
  type ProjectMember,
  type RecordingSession,
  type Task,
  type TranscriptSegment,
  type User,
} from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.js';
import { readApiConfig } from '../src/config/environment.js';

const specPath = fileURLToPath(
  new URL('../../../docs/api/openapi.yaml', import.meta.url),
);
const api = await SwaggerParser.validate(specPath, {
  resolve: { external: false },
});
if (!('components' in api) || !api.components?.schemas || !api.paths) {
  throw new Error('Expected OpenAPI v3 components and paths');
}
const schemas = api.components.schemas;
const jsonSchema = new Ajv2020({ formats: fullFormats });
function validate(name: string, value: unknown) {
  const schema = schemas[name];
  if (!schema) throw new Error('Missing contract schema ' + name);
  return jsonSchema.validate(schema, value);
}

const id = '83a376b2-aece-464e-8e9c-6cd355f35bf7';
const now = '2026-12-02T12:00:00.000Z';
const examples = {
  User: { id, displayName: 'Test member' } satisfies User,
  Project: {
    id,
    name: 'Test project',
    createdAt: now,
    aiSettings: {
      speechLanguage: 'arabic',
      summaryLanguage: 'meeting_language',
      vocabulary: [],
    },
  } satisfies Project,
  ProjectMember: {
    projectId: id,
    userId: id,
    roleKey: 'member',
    joinedAt: now,
  } satisfies ProjectMember,
  Meeting: {
    id,
    projectId: id,
    title: 'Demo',
    status: 'scheduled',
    startsAt: now,
    startedAt: null,
    endedAt: null,
  } satisfies Meeting,
  MeetingParticipant: {
    id,
    meetingId: id,
    userId: id,
    joinedAt: now,
    consentState: 'pending',
    conferenceApp: 'google_meet',
    recorderPresence: null,
  } satisfies MeetingParticipant,
  RecordingSession: {
    id,
    participantId: id,
    consentId: id,
    startedAt: now,
    clockUncertaintyMs: 12,
    mediaType: 'audio/flac',
    sampleRateHz: 16000,
    channelCount: 1,
    muteMode: 'strict',
    status: 'open',
    expectedChunkCount: null,
    captureGaps: [],
  } satisfies RecordingSession,
  AudioChunkMetadata: {
    sessionId: id,
    sequence: 0,
    startOffsetMs: 0,
    durationMs: 1200,
    byteLength: 128,
    sha256: 'a'.repeat(64),
    receivedAt: now,
  } satisfies AudioChunkMetadata,
  ProcessingJob: {
    id,
    meetingId: id,
    status: 'synchronizing',
    inputCoverage: 'complete',
    omissions: [],
    createdAt: now,
    progressPercent: null,
    failure: null,
  } satisfies ProcessingJob,
  TranscriptSegment: {
    id,
    meetingId: id,
    processingJobId: id,
    participantId: id,
    startMs: 0,
    endMs: 900,
    clockUncertaintyMs: 12,
    speakerName: 'Test member',
    originalText: 'Demo',
    text: 'Demo',
    languageTag: 'en',
    revision: 1,
  } satisfies TranscriptSegment,
  ExtractedItem: {
    id,
    meetingId: id,
    processingJobId: id,
    typeKey: 'task',
    title: 'Check the example',
    details: {},
    evidenceSegmentIds: [id],
    reviewStatus: 'pending',
    revision: 1,
    original: {
      title: 'Check the example',
      details: {},
      evidenceSegmentIds: [id],
    },
    warnings: [],
  } satisfies ExtractedItem,
  Task: {
    id,
    projectId: id,
    sourceItemId: id,
    sourceMeetingId: id,
    evidenceSegmentIds: [id],
    title: 'Check the example',
    description: null,
    assigneeId: null,
    dueAt: null,
    status: 'todo',
    priority: null,
    overdue: false,
    revision: 1,
  } satisfies Task,
  APIError: {
    error: 'Conflict',
    message: 'Revision changed.',
    code: 'revision_conflict',
  } satisfies APIError,
};

describe('v1 design contracts', () => {
  it('keeps the live health response compatible with its published schema', async () => {
    const app = buildServer(readApiConfig({ API_LOG_LEVEL: 'silent' }));
    try {
      const response = await app.inject(healthPath);
      expect(response.statusCode).toBe(200);
      expect(validate('HealthResponseV1', response.json())).toBe(true);
      expect(api.paths?.['/health']?.get?.responses).toMatchObject({
        '200': {
          content: { 'application/json': { schema: schemas.HealthResponseV1 } },
        },
      });
    } finally {
      await app.close();
    }
  });

  it('declares an access policy for each operation and identifies the sole live route', () => {
    expect(api.security).toEqual([{ bearerAuth: [] }]);
    for (const [path, resource] of Object.entries(api.paths ?? {})) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const operation = resource?.[method];
        if (!operation) continue;
        const publicOperation =
          operation.operationId === 'getHealth' ||
          operation.operationId === 'signIn' ||
          operation.operationId === 'registerAccount';
        expect(operation, method + ' ' + path).toMatchObject({
          'x-tracemate-status':
            method === 'get' && path === '/health' ? 'implemented' : 'proposed',
          'x-authorization': expect.stringMatching(/\S/),
        });
        expect(operation.security ?? api.security).toEqual(
          publicOperation ? [] : [{ bearerAuth: [] }],
        );
        if (!publicOperation) {
          expect(operation.responses).toHaveProperty('401');
          expect(operation.responses).toHaveProperty('403');
        }
      }
    }
  });

  it.each(Object.entries(examples))(
    'accepts the TypeScript %s fixture and requires its fields',
    (name, value) => {
      expect(validate(name, value), JSON.stringify(jsonSchema.errors)).toBe(
        true,
      );
      expect(schemas[name]).toMatchObject({
        required: expect.arrayContaining(Object.keys(value)),
      });
    },
  );

  it('rejects invalid chunk receipts and unsupported recording formats', () => {
    expect(
      validate('AudioChunkMetadata', {
        ...examples.AudioChunkMetadata,
        sequence: -1,
      }),
    ).toBe(false);
    expect(
      validate('AudioChunkMetadata', {
        ...examples.AudioChunkMetadata,
        sha256: 'invalid',
      }),
    ).toBe(false);
    for (const format of [
      { mediaType: 'audio/webm' },
      { sampleRateHz: 48000 },
      { channelCount: 2 },
    ]) {
      expect(
        validate('RecordingSession', {
          ...examples.RecordingSession,
          ...format,
        }),
      ).toBe(false);
    }
    expect(
      api.paths?.['/recording-sessions/{sessionId}/chunks/{sequence}']?.put,
    ).toHaveProperty('requestBody.content.application/octet-stream');
  });

  it('allows warned candidates and requires evidence for approved results', () => {
    const candidate = {
      ...examples.ExtractedItem,
      evidenceSegmentIds: [],
      warnings: ['missing_evidence'],
    };
    expect(validate('ExtractedItem', candidate)).toBe(true);
    expect(
      validate('ExtractedItem', { ...candidate, reviewStatus: 'approved' }),
    ).toBe(false);
  });

  it('requires a review revision and permits an optional review note', () => {
    expect(
      validate('ReviewWrite', { action: 'approve', expectedRevision: 1 }),
    ).toBe(true);
    expect(validate('ReviewWrite', { action: 'approve' })).toBe(false);
    expect(
      validate('ReviewWrite', { action: 'reject', expectedRevision: 1 }),
    ).toBe(true);
    expect(validate('ReviewStatus', 'published')).toBe(false);
  });

  it('defines the approved vocabulary and the complete-input processing request', () => {
    expect(schemas.ProjectRoleKey).toMatchObject({
      enum: ['owner', 'leader', 'reviewer', 'member'],
    });
    expect(schemas.ExtractionTypeKey).toMatchObject({
      enum: [
        'task',
        'decision',
        'agreement',
        'problem',
        'question',
        'progress',
      ],
    });
    expect(schemas.TaskStatus).toMatchObject({
      enum: ['todo', 'in_progress', 'blocked', 'done', 'cancelled'],
    });
    expect(
      api.paths?.['/meetings/{meetingId}/processing-jobs']?.post,
    ).toMatchObject({
      operationId: 'requestProcessing',
      responses: expect.objectContaining({ '409': expect.anything() }),
    });
    expect(
      api.paths?.['/meetings/{meetingId}/processing-jobs']?.post,
    ).not.toHaveProperty('requestBody');
  });

  it('requires evidence for grounded chat and a writable field for task edits', () => {
    const turn = {
      id,
      question: 'Who owns the task?',
      answer: 'I could not find enough evidence.',
      sources: [],
      createdAt: now,
    };
    expect(
      validate('ChatTurn', { ...turn, outcome: 'insufficient_evidence' }),
    ).toBe(true);
    expect(validate('ChatTurn', { ...turn, outcome: 'grounded' })).toBe(false);
    expect(
      validate('TaskUpdate', { expectedRevision: 1, note: 'A note' }),
    ).toBe(false);
    expect(
      validate('TaskUpdate', { expectedRevision: 1, status: 'blocked' }),
    ).toBe(true);
  });
});
