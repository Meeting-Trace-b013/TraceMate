import { fileURLToPath } from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import {
  healthPath,
  type AccountUser,
  type APIError,
  type ApprovedItem,
  type AudioChunkMetadata,
  type AuthSession,
  type ExtractedItem,
  type Meeting,
  type MeetingParticipant,
  type MeetingRecordingCoverage,
  type MeetingSummary,
  type MemberAddByEmail,
  type MemberRoleChange,
  type ProcessingJob,
  type ProcessingRequest,
  type Project,
  type ProjectAiSettings,
  type ProjectCreate,
  type ProjectMember,
  type ProjectMemberPage,
  type ProjectPage,
  type RecorderPresence,
  type RecordingConsentChange,
  type RecordingConsentStatus,
  type SummaryLanguagePreference,
  type RecordingHeartbeat,
  type RecordingSession,
  type RegisterAccount,
  type ServerTime,
  type ReviewPage,
  type ReviewResult,
  type ReviewWrite,
  type SignInRequest,
  type Task,
  type TaskChange,
  type TaskChangePage,
  type TaskCreate,
  type TaskPage,
  type ReviewQueueItem,
  type ApprovedProjectItem,
  type ApprovedProjectItemPage,
  type NoAudioConfirmation,
  type RejectedProjectItem,
  type RejectedProjectItemPage,
  type ReviewQueuePage,
  type TranscriptSegment,
  type TranscriptSegmentPage,
  type User,
} from '@tracemate/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { buildServer } from '../src/server.js';
import { readApiConfig } from '../src/config/environment.js';
import { currentAgreements } from './agreements.js';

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
const otherParticipantId = '3f2b157d-a112-4a23-a519-b6f66d6182aa';
const completedParticipant = {
  participantId: id,
  uploadStatus: 'complete',
  sessions: [
    {
      sessionId: '1e92cd31-e21b-4b82-a4b5-d0721dd5ceaa',
      uploadStatus: 'complete',
      expectedChunkCount: 2,
      receivedChunkCount: 2,
      missingSequenceRanges: [],
    },
  ],
} satisfies MeetingRecordingCoverage['expectedParticipants'][number];
const readyCoverage = {
  meetingId: id,
  meetingStatus: 'ended',
  expectedParticipants: [completedParticipant],
  uploadReady: true,
  eligibleForFinalization: true,
} satisfies MeetingRecordingCoverage;
const pausedHeartbeat = {
  status: 'paused',
  pauseReason: 'mute_unavailable',
  muteMode: 'default',
  chunksSaved: 2,
  chunksUploaded: 1,
  chunksWaiting: 1,
} satisfies RecordingHeartbeat;
const pausedPresence = {
  ...pausedHeartbeat,
  lastHeartbeatAt: now,
} satisfies RecorderPresence;
const accountUser = {
  id,
  displayName: 'Test member',
  email: 'test@example.test',
} satisfies AccountUser;
const signInRequest = {
  email: accountUser.email,
  password: 'example-only-password',
} satisfies SignInRequest;
const examples = {
  AccountUser: accountUser,
  SignInRequest: signInRequest,
  RegisterAccount: {
    ...signInRequest,
    displayName: accountUser.displayName,
    agreements: currentAgreements,
  } satisfies RegisterAccount,
  AuthSession: {
    accessToken: 'test-token-placeholder',
    expiresAt: now,
    user: accountUser,
  } satisfies AuthSession,
  User: { id, displayName: 'Test member' } satisfies User,
  ServerTime: { serverTime: now } satisfies ServerTime,
  Project: {
    id,
    name: 'Test project',
    createdAt: now,
    aiSettings: {
      speechLanguage: 'arabic',
      summaryLanguage: 'meeting_language',
      vocabulary: [],
    },
    archivedAt: now,
  } satisfies Project,
  ProjectMember: {
    projectId: id,
    userId: id,
    displayName: 'سارة أحمد',
    roleKey: 'member',
    joinedAt: now,
    canReview: false,
  } satisfies ProjectMember,
  ProjectCreate: { name: 'Test project' } satisfies ProjectCreate,
  ProjectAiSettings: {
    speechLanguage: 'mixed',
    summaryLanguage: 'english',
    vocabulary: ['TraceMate'],
  } satisfies ProjectAiSettings,
  MemberAddByEmail: {
    email: 'member@example.test',
  } satisfies MemberAddByEmail,
  MemberRoleChange: { roleKey: 'co_leader' } satisfies MemberRoleChange,
  ProjectPage: {
    items: [
      {
        id,
        name: 'Test project',
        createdAt: now,
        aiSettings: {
          speechLanguage: 'arabic',
          summaryLanguage: 'meeting_language',
          vocabulary: [],
        },
        archivedAt: null,
      },
    ],
    nextCursor: null,
  } satisfies ProjectPage,
  ProjectMemberPage: {
    items: [
      {
        projectId: id,
        userId: id,
        displayName: 'Mona Adel',
        roleKey: 'member',
        joinedAt: now,
        canReview: true,
      },
    ],
    nextCursor: 'opaque-cursor',
  } satisfies ProjectMemberPage,
  Meeting: {
    id,
    projectId: id,
    title: 'Demo',
    hostUserId: id,
    recordingStartedAt: null,
    status: 'scheduled',
    startsAt: now,
    startedAt: null,
    endedAt: null,
  } satisfies Meeting,
  MeetingParticipant: {
    id,
    meetingId: id,
    userId: id,
    displayName: 'Mona Adel',
    joinedAt: now,
    consentState: 'pending',
    conferenceApp: 'google_meet',
    recorderPresence: null,
    present: true,
    intervals: [{ joinedAt: now, leftAt: null, leaveReason: null }],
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
    // A session recorded before ADR 042 retired Strict.
    muteMode: 'strict',
    status: 'open',
    expectedChunkCount: null,
    captureGaps: [],
    continuesSessionId: null,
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
    partialInputs: [
      {
        participantId: id,
        sessionId: id,
        includedChunkCount: 8,
        expectedChunkCount: 10,
        missingSequenceRanges: [
          { first: 0, last: 0 },
          { first: 9, last: 9 },
        ],
        missingIntervals: [
          { startOffsetMs: 0, endOffsetMs: 30000 },
          { startOffsetMs: 270000, endOffsetMs: null },
        ],
      },
    ],
    createdAt: now,
    progressPercent: null,
    failure: null,
    previousJobId: null,
    rerunMode: null,
    supersededAt: null,
  } satisfies ProcessingJob,
  ProcessingOmission: {
    participantId: id,
    sessionId: null,
    reason: 'no_audio',
  } satisfies ProcessingJob['omissions'][number],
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
  TranscriptSegmentPage: {
    items: [
      {
        id,
        meetingId: id,
        processingJobId: id,
        participantId: id,
        startMs: 0,
        endMs: 900,
        clockUncertaintyMs: 12,
        speakerName: 'عضو تجريبي',
        originalText: 'نراجع the demo غداً',
        text: 'نراجع the demo غداً',
        languageTag: null,
        revision: 1,
      },
    ],
    nextCursor: null,
  } satisfies TranscriptSegmentPage,
  SummaryLanguagePreference: {
    language: 'ar',
  } satisfies SummaryLanguagePreference,
  MeetingSummary: {
    meetingId: id,
    processingJobId: id,
    inputCoverage: 'partial',
    omissions: [{ participantId: id, sessionId: null, reason: 'no_audio' }],
    approvedItemCount: 0,
    summary: 'The team reviewed the demo.',
    topics: [
      { title: 'Demo', summary: 'Ready for review.', evidenceSegmentIds: [id] },
    ],
    nextSteps: [{ text: 'Share the build.', evidenceSegmentIds: [id] }],
    languageTag: 'en',
    availableLanguages: ['ar', 'en'],
  } satisfies MeetingSummary,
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
  TaskPage: {
    items: [],
    nextCursor: null,
  } satisfies TaskPage,
  TaskCreate: { title: 'مراجعة the survey' } satisfies TaskCreate,
  TaskChange: {
    id,
    taskId: id,
    actorId: id,
    actorName: 'سارة أحمد',
    recordedAt: now,
    note: 'Waiting for the lab booking.',
    changes: { status: { from: 'todo', to: 'blocked' } },
  } satisfies TaskChange,
  TaskChangePage: { items: [], nextCursor: null } satisfies TaskChangePage,
  ReviewQueueItem: {
    item: {
      id,
      meetingId: id,
      processingJobId: id,
      typeKey: 'decision',
      title: 'Use the shared template',
      details: {},
      evidenceSegmentIds: [id],
      reviewStatus: 'pending',
      revision: 1,
      original: {
        title: 'Use the shared template',
        details: {},
        evidenceSegmentIds: [id],
      },
      warnings: [],
    },
    meetingTitle: 'Weekly sync',
    evidence: [
      {
        segmentId: id,
        speakerName: 'Mona Adel',
        startMs: 1200,
        text: 'Agreed.',
      },
    ],
  } satisfies ReviewQueueItem,
  ReviewQueuePage: { items: [], nextCursor: null } satisfies ReviewQueuePage,
  ApprovedProjectItem: {
    item: {
      id,
      meetingId: id,
      processingJobId: id,
      typeKey: 'decision',
      title: 'Use the shared template',
      details: {},
      evidenceSegmentIds: [id],
      reviewStatus: 'approved',
      revision: 2,
    },
    meetingTitle: 'Weekly sync',
    evidence: [],
    decision: { reviewerName: 'Mona Adel', recordedAt: now },
  } satisfies ApprovedProjectItem,
  ApprovedProjectItemPage: {
    items: [],
    nextCursor: null,
  } satisfies ApprovedProjectItemPage,
  RejectedProjectItem: {
    item: {
      id,
      meetingId: id,
      processingJobId: id,
      typeKey: 'question',
      title: 'Who books the lab?',
      details: {},
      evidenceSegmentIds: [],
      reviewStatus: 'rejected',
      revision: 2,
      original: {
        title: 'Who books the lab?',
        details: {},
        evidenceSegmentIds: [],
      },
      warnings: ['missing_evidence'],
    },
    meetingTitle: 'Weekly sync',
    evidence: [],
    decision: { reviewerName: 'Mona Adel', recordedAt: now, reason: null },
  } satisfies RejectedProjectItem,
  RejectedProjectItemPage: {
    items: [],
    nextCursor: null,
  } satisfies RejectedProjectItemPage,
  NoAudioConfirmation: {
    participantId: id,
    confirmedAt: now,
  } satisfies NoAudioConfirmation,
  APIError: {
    error: 'Conflict',
    message: 'Revision changed.',
    code: 'revision_conflict',
  } satisfies APIError,
  RecordingConsentStatus: {
    noticeVersion: 'recording-v2',
    state: 'consented',
    decidedAt: now,
  } satisfies RecordingConsentStatus,
};

describe('v1 design contracts', () => {
  it('matches the documented scheduling input formats', () => {
    const startsAt = '2028-02-29t12:30:00.125456Z';
    expect(validate('MeetingCreate', { title: '  مشروع  ', startsAt })).toBe(
      true,
    );
    expect(
      validate('MeetingCreate', {
        title: '\tMeeting\n',
        startsAt: '2028-02-29T12:30:00z',
      }),
    ).toBe(true);
    for (const title of ['   ', '\t\n', 'Line\nbreak', '\ud800']) {
      expect(validate('MeetingCreate', { title, startsAt })).toBe(false);
    }
    for (const value of [
      '2027-02-29T12:30:00Z',
      '2028-02-29T24:00:00Z',
      '2028-02-29T12:30:60Z',
      '2028-02-29T12:30:00+00:00',
      '0000-01-01T00:00:00Z',
    ]) {
      expect(
        validate('MeetingCreate', { title: 'Meeting', startsAt: value }),
      ).toBe(false);
    }
  });

  it('documents the realtime stream as an authenticated event stream (ADR 038)', () => {
    const operation = api.paths?.['/events']?.get;
    expect(operation).toMatchObject({
      operationId: 'streamEvents',
      'x-tracemate-status': 'implemented',
      'x-authorization': 'Authenticated user',
      responses: {
        '200': {
          content: { 'text/event-stream': { schema: { type: 'string' } } },
        },
        '401': {},
      },
    });
    // The description names every topic a signal can carry.
    for (const topic of [
      'projects',
      'members',
      'meetings',
      'attendance',
      'processing',
      'consent',
    ]) {
      expect(operation?.description).toContain(topic);
    }
  });

  it('accepts only a grant with a notice or a withdrawal with an optional time (ADR 037)', () => {
    const accepted: RecordingConsentChange[] = [
      { decision: 'granted', noticeVersion: 'recording-v2' },
      { decision: 'withdrawn' },
      { decision: 'withdrawn', decidedAt: now },
    ];
    for (const value of accepted)
      expect(validate('RecordingConsentChange', value)).toBe(true);
    for (const value of [
      { decision: 'granted' },
      { decision: 'granted', noticeVersion: '' },
      { decision: 'granted', noticeVersion: 'recording-v2', decidedAt: now },
      { decision: 'withdrawn', noticeVersion: 'recording-v2' },
      { decision: 'declined', noticeVersion: 'recording-v2' },
      { decision: 'withdrawn', decidedAt: 'yesterday' },
    ])
      expect(validate('RecordingConsentChange', value)).toBe(false);
    expect(
      validate('RecordingConsentStatus', {
        noticeVersion: 'recording-v2',
        state: 'never_asked',
        decidedAt: null,
      }),
    ).toBe(true);
  });

  it('documents the meeting panel roster and a microphone report with no device detail (FR-039)', () => {
    const notJoined = {
      userId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      displayName: 'Lina',
      projectRole: 'leader',
      isHost: false,
      participantId: null,
      joinedAt: null,
      conferenceApp: null,
      consent: 'consented',
      microphone: 'unknown',
      recorderPresence: null,
      online: false,
      connectionLost: false,
      present: false,
      intervals: [],
    };
    expect(
      validate('MeetingRosterPage', { items: [notJoined], nextCursor: null }),
    ).toBe(true);
    // FEAT-09: each stay names why it ended, or nothing while it is open.
    const left = {
      ...notJoined,
      participantId: '0f8fad5b-d9cb-469f-a165-70867728950f',
      joinedAt: '2026-12-25T10:00:00.000Z',
      conferenceApp: 'zoom',
      intervals: [
        {
          joinedAt: '2026-12-25T10:00:00.000Z',
          leftAt: '2026-12-25T10:15:00.000Z',
          leaveReason: 'disconnected',
        },
      ],
    };
    expect(validate('MeetingRosterEntry', left)).toBe(true);
    expect(
      validate('MeetingRosterEntry', {
        ...left,
        intervals: [{ ...left.intervals[0], leaveReason: 'kicked' }],
      }),
    ).toBe(false);
    expect(
      validate('MeetingRosterEntry', {
        ...left,
        intervals: [{ joinedAt: '2026-12-25T10:00:00.000Z' }],
      }),
    ).toBe(false);
    expect(
      validate('MeetingRosterEntry', { ...notJoined, present: undefined }),
    ).toBe(false);
    // FEAT-08: online is a plain flag, never the report time.
    expect(
      validate('MeetingRosterEntry', { ...notJoined, online: undefined }),
    ).toBe(false);
    expect(
      validate('MeetingRosterEntry', {
        ...notJoined,
        appSeenAt: '2026-12-22T17:00:00.000Z',
      }),
    ).toBe(false);
    expect(
      validate('MeetingRosterEntry', { ...notJoined, consent: 'granted' }),
    ).toBe(false);
    expect(
      validate('MicrophoneReadinessReport', { microphone: 'no_device' }),
    ).toBe(true);
    expect(
      validate('MicrophoneReadinessReport', {
        microphone: 'ready',
        deviceName: 'USB Mic',
      }),
    ).toBe(false);
    expect(
      validate('MicrophoneReadinessReport', { microphone: 'unknown' }),
    ).toBe(false);
  });

  it('documents app presence as a bodiless, uncached report per device (FEAT-08)', () => {
    const resource = api.paths?.['/users/me/presence/{deviceId}'];
    for (const operation of [resource?.put, resource?.delete]) {
      expect(operation).toMatchObject({
        'x-tracemate-status': 'implemented',
        responses: {
          '204': {
            headers: { 'Cache-Control': { schema: { enum: ['no-store'] } } },
          },
        },
      });
      expect(operation?.requestBody).toBeUndefined();
    }
    expect(resource?.put?.operationId).toBe('reportAppPresence');
    expect(resource?.delete?.operationId).toBe('removeAppPresence');
    expect(resource?.put?.description).toContain('45');
    expect(
      api.paths?.['/meetings/{meetingId}/host']?.put?.description,
    ).toContain('host_active');
  });

  it('documents server time as an uncached authenticated reading in UTC', () => {
    expect(api.paths?.['/time']?.get).toMatchObject({
      operationId: 'sampleServerTime',
      'x-tracemate-status': 'implemented',
      'x-authorization': 'Authenticated user',
      responses: {
        '200': {
          content: { 'application/json': { schema: schemas.ServerTime } },
          headers: {
            'Cache-Control': { schema: { enum: ['no-store'] } },
          },
        },
      },
    });
    expect(api.paths?.['/time']?.get?.requestBody).toBeUndefined();
    expect(
      validate('ServerTime', { serverTime: '2026-12-02T12:00:00+02:00' }),
    ).toBe(false);
    expect(validate('ServerTime', { serverTime: now, extra: 1 })).toBe(false);
  });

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

  it('declares access policies and identifies the implemented health, account, project and meeting routes', () => {
    expect(api.security).toEqual([{ bearerAuth: [] }]);
    const implemented = new Set([
      'getHealth',
      'registerAccount',
      'signIn',
      'signOut',
      'getCurrentUser',
      'getAgreements',
      'acceptAgreements',
      'getCurrentPolicies',
      'getRecordingConsent',
      'changeRecordingConsent',
      'getSummaryLanguage',
      'setSummaryLanguage',
      'listProjects',
      'createProject',
      'getProject',
      'listMembers',
      'addProjectMemberByEmail',
      'changeMemberRole',
      'removeProjectMember',
      'deleteProject',
      'archiveProject',
      'reopenProject',
      'setProjectAiSettings',
      'listMeetings',
      'createMeeting',
      'getMeeting',
      'deleteMeeting',
      'transitionMeeting',
      'transferMeetingHost',
      'changeGroupRecording',
      'joinMeeting',
      'leaveMeeting',
      'getOwnAttendance',
      'listParticipants',
      'getMeetingRoster',
      'reportMicrophoneReadiness',
      'reportAppPresence',
      'removeAppPresence',
      'openRecordingSession',
      'getRecordingEvidence',
      'uploadAudioChunk',
      'reportRecordingPresence',
      'finalizeRecordingSession',
      'getRecordingStatus',
      'getMeetingRecordingCoverage',
      'requestProcessing',
      'getProcessingJob',
      'getLatestProcessingJob',
      'listTranscriptSegments',
      'getMeetingSummary',
      'rerunProcessing',
      'sampleServerTime',
      'streamEvents',
      'listReviews',
      'reviewExtractedItem',
      'listTasks',
      'createManualTask',
      'updateTask',
      'listTaskHistory',
      'listReviewQueue',
      'listProjectApprovedItems',
      'listProjectRejectedItems',
      'confirmNoAudio',
    ]);
    for (const [path, resource] of Object.entries(api.paths ?? {})) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const operation = resource?.[method];
        if (!operation) continue;
        const publicOperation =
          operation.operationId === 'getHealth' ||
          operation.operationId === 'signIn' ||
          operation.operationId === 'registerAccount' ||
          operation.operationId === 'getCurrentPolicies';
        const live = implemented.has(operation.operationId ?? '');
        expect(operation, method + ' ' + path).toMatchObject({
          'x-tracemate-status': live ? 'implemented' : 'proposed',
          'x-authorization': expect.stringMatching(/\S/),
        });
        expect(operation.security ?? api.security).toEqual(
          publicOperation ? [] : [{ bearerAuth: [] }],
        );
        if (!publicOperation) {
          expect(operation.responses).toHaveProperty('401');
          if (!live) expect(operation.responses).toHaveProperty('403');
        }
      }
    }
  });

  it('bounds project names and vocabulary like the server and documents project management routes', () => {
    expect(validate('ProjectCreate', { name: 'x'.repeat(101) })).toBe(false);
    expect(
      validate('ProjectAiSettings', {
        ...examples.ProjectAiSettings,
        vocabulary: Array.from({ length: 201 }, (_, index) => `term-${index}`),
      }),
    ).toBe(false);
    expect(
      validate('ProjectAiSettings', {
        ...examples.ProjectAiSettings,
        vocabulary: ['same', 'same'],
      }),
    ).toBe(false);
    expect(
      validate('MemberAddByEmail', {
        email: 'x@example.test',
        roleKey: 'admin',
      }),
    ).toBe(false);
    for (const [path, method, role] of [
      ['/projects/{projectId}/members', 'post', 'Project Leader or Co-Leader'],
      ['/projects/{projectId}/members/{userId}', 'put', 'Project Leader'],
      ['/projects/{projectId}/ai-settings', 'put', 'Project Leader'],
      ['/projects/{projectId}', 'delete', 'Project Leader'],
    ] as const) {
      expect(api.paths?.[path]?.[method]).toMatchObject({
        'x-authorization': role,
        'x-tracemate-status': 'implemented',
      });
    }
  });

  it('requires evidence for each proposed summary topic and next step', () => {
    const summary = examples.MeetingSummary as MeetingSummary;
    const noEvidence = { title: 'Demo', summary: '', evidenceSegmentIds: [] };
    expect(
      validate('MeetingSummary', { ...summary, topics: [noEvidence] }),
    ).toBe(false);
    expect(
      validate('MeetingSummary', {
        ...summary,
        nextSteps: [{ text: 'Share', evidenceSegmentIds: [] }],
      }),
    ).toBe(false);
    expect(
      validate('MeetingSummary', { ...summary, topics: ['Plain topic'] }),
    ).toBe(false);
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

  it('exposes meeting coverage to the Host and identifies missing inputs', () => {
    expect(
      api.paths?.['/meetings/{meetingId}/recording-coverage']?.get,
    ).toMatchObject({
      operationId: 'getMeetingRecordingCoverage',
      'x-authorization': 'Current Meeting Host',
      responses: {
        '200': {
          content: {
            'application/json': { schema: schemas.MeetingRecordingCoverage },
          },
        },
      },
    });
    const missingParticipant = {
      participantId: otherParticipantId,
      uploadStatus: 'missing',
      sessions: [],
    } satisfies MeetingRecordingCoverage['expectedParticipants'][number];
    const incompleteParticipant = {
      participantId: otherParticipantId,
      uploadStatus: 'incomplete',
      sessions: [
        {
          sessionId: '99b59a01-f233-4db3-ab12-8805d964c85d',
          uploadStatus: 'incomplete',
          expectedChunkCount: 3,
          receivedChunkCount: 2,
          missingSequenceRanges: [{ first: 1, last: 1 }],
        },
      ],
    } satisfies MeetingRecordingCoverage['expectedParticipants'][number];
    for (const participant of [missingParticipant, incompleteParticipant]) {
      const waiting = {
        ...readyCoverage,
        expectedParticipants: [completedParticipant, participant],
        uploadReady: false,
        eligibleForFinalization: false,
      } satisfies MeetingRecordingCoverage;
      expect(validate('MeetingRecordingCoverage', waiting)).toBe(true);
      expect(
        validate('MeetingRecordingCoverage', { ...waiting, uploadReady: true }),
      ).toBe(false);
    }
    expect(
      validate('ExpectedRecordingParticipant', {
        ...completedParticipant,
        sessions: incompleteParticipant.sessions,
      }),
    ).toBe(false);
  });

  it('ties finalization eligibility to a complete upload set and an ended meeting', () => {
    expect(validate('MeetingRecordingCoverage', readyCoverage)).toBe(true);
    expect(
      validate('MeetingRecordingCoverage', {
        ...readyCoverage,
        noAudioParticipantIds: [otherParticipantId],
      } satisfies MeetingRecordingCoverage),
    ).toBe(true);
    expect(
      validate('MeetingRecordingCoverage', {
        ...readyCoverage,
        meetingStatus: 'in_progress',
        eligibleForFinalization: false,
      }),
    ).toBe(true);
    expect(
      validate('MeetingRecordingCoverage', {
        ...readyCoverage,
        meetingStatus: 'in_progress',
      }),
    ).toBe(false);
    expect(
      validate('MeetingRecordingCoverage', {
        ...readyCoverage,
        uploadReady: false,
      }),
    ).toBe(false);
    expect(
      validate('MeetingRecordingCoverage', {
        ...readyCoverage,
        expectedParticipants: [],
      }),
    ).toBe(false);
    const silentMeeting = {
      ...readyCoverage,
      expectedParticipants: [
        {
          ...completedParticipant,
          sessions: [
            {
              ...completedParticipant.sessions[0],
              receivedChunkCount: 0,
              expectedChunkCount: 0,
            },
          ],
        },
      ],
    };
    expect(validate('MeetingRecordingCoverage', silentMeeting)).toBe(false);
    expect(
      validate('MeetingRecordingCoverage', {
        ...silentMeeting,
        eligibleForFinalization: false,
      }),
    ).toBe(true);
  });

  it('requires a pause reason in a paused heartbeat and paused presence', () => {
    const invalidHeartbeat = { ...pausedHeartbeat, pauseReason: null };
    const invalidPresence = { ...pausedPresence, pauseReason: null };
    expectTypeOf<typeof invalidHeartbeat>().not.toExtend<RecordingHeartbeat>();
    expectTypeOf<typeof invalidPresence>().not.toExtend<RecorderPresence>();
    expect(validate('RecordingHeartbeat', pausedHeartbeat)).toBe(true);
    expect(validate('RecorderPresence', pausedPresence)).toBe(true);
    expect(validate('RecordingHeartbeat', invalidHeartbeat)).toBe(false);
    expect(validate('RecorderPresence', invalidPresence)).toBe(false);
    expect(
      validate('RecordingHeartbeat', {
        ...pausedHeartbeat,
        pauseReason: undefined,
      }),
    ).toBe(false);
    expect(
      validate('RecorderPresence', {
        ...pausedPresence,
        pauseReason: undefined,
      }),
    ).toBe(false);
    expect(
      validate('RecordingHeartbeat', {
        ...invalidHeartbeat,
        status: 'recording',
      }),
    ).toBe(true);
    expect(
      validate('RecorderPresence', { ...invalidPresence, status: 'no_signal' }),
    ).toBe(true);
    expect(
      validate('RecordingHeartbeat', {
        ...invalidHeartbeat,
        status: 'no_signal',
      }),
    ).toBe(false);
  });

  it('keeps raw mute text and device details out of a heartbeat (Task 3.3)', () => {
    const recording = {
      ...pausedHeartbeat,
      status: 'recording',
      pauseReason: null,
    };
    expect(validate('RecordingHeartbeat', recording)).toBe(true);
    for (const extra of [
      { buttonText: 'Unmute (Ctrl+D)' },
      { deviceLabel: 'Realtek Microphone' },
      { lastHeartbeatAt: now },
    ])
      expect(validate('RecordingHeartbeat', { ...recording, ...extra })).toBe(
        false,
      );
    for (const status of ['idle', 'recording', 'paused'] as const) {
      expect(validate('RecorderPresence', { ...pausedPresence, status })).toBe(
        true,
      );
    }
    expect(
      validate('RecorderPresence', {
        ...pausedPresence,
        status: 'no_signal',
        pauseReason: null,
      }),
    ).toBe(true);
  });

  it('requires a missing-evidence warning on pending candidates without references', () => {
    const candidate = {
      ...examples.ExtractedItem,
      evidenceSegmentIds: [],
      warnings: ['unclear_owner', 'missing_evidence'],
    } satisfies ExtractedItem;
    const unwarned = { ...candidate, warnings: [] };
    expectTypeOf<typeof unwarned>().not.toExtend<ExtractedItem>();
    expect(validate('ExtractedItem', candidate)).toBe(true);
    expect(validate('ExtractedItem', unwarned)).toBe(false);
    expect(
      validate('ExtractedItem', { ...candidate, warnings: ['unclear_owner'] }),
    ).toBe(false);
  });

  it('requires nonempty, unique UUID references for approved results', () => {
    const approved = {
      ...examples.ExtractedItem,
      reviewStatus: 'approved',
    } satisfies ExtractedItem;
    const publicItem: ApprovedItem = {
      id: approved.id,
      meetingId: approved.meetingId,
      processingJobId: approved.processingJobId,
      typeKey: approved.typeKey,
      title: approved.title,
      details: approved.details,
      evidenceSegmentIds: approved.evidenceSegmentIds,
      reviewStatus: approved.reviewStatus,
      revision: approved.revision,
    };
    const missingEvidence = { ...approved, evidenceSegmentIds: [] };
    expectTypeOf<typeof missingEvidence>().not.toExtend<ExtractedItem>();
    expect(validate('ExtractedItem', approved)).toBe(true);
    expect(validate('ApprovedItem', publicItem)).toBe(true);
    expect(validate('ExtractedItem', missingEvidence)).toBe(false);
    expect(
      validate('ApprovedItem', { ...publicItem, evidenceSegmentIds: [] }),
    ).toBe(false);
    for (const references of [['not-a-uuid'], [id, id]]) {
      expect(
        validate('ExtractedItem', {
          ...approved,
          evidenceSegmentIds: references,
        }),
      ).toBe(false);
      expect(
        validate('ApprovedItem', {
          ...publicItem,
          evidenceSegmentIds: references,
        }),
      ).toBe(false);
    }
  });

  it('allows manual tasks without an AI source and rejects injecting one into manual creation', () => {
    const manualRequest = { title: 'Prepare the agenda' };
    const manualTask = {
      ...examples.Task,
      ...manualRequest,
      sourceItemId: null,
      sourceMeetingId: null,
      evidenceSegmentIds: [],
    } satisfies Task;
    expect(validate('TaskCreate', manualRequest)).toBe(true);
    expect(validate('TaskCreate', { ...manualRequest, sourceItemId: id })).toBe(
      false,
    );
    expect(validate('Task', manualTask)).toBe(true);
    // A task whose source meeting the Leader deleted (FR-048).
    expect(
      validate('Task', {
        ...manualTask,
        sourceMeetingDeletedAt: '2026-12-25T10:00:00.000Z',
      }),
    ).toBe(true);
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

  it('matches review edit, history and result wire shapes', () => {
    const edit = {
      action: 'edit',
      expectedRevision: 1,
      title: 'Updated title',
      details: {},
      reason: 'Verified evidence',
      evidenceSegmentIds: [id],
    } satisfies ReviewWrite;
    const review = {
      id,
      extractedItemId: id,
      reviewerId: id,
      action: 'edit',
      resultingRevision: 2,
      recordedAt: now,
      reason: edit.reason,
    } as const;
    expect(validate('ReviewWrite', edit)).toBe(true);
    expect(validate('ReviewWrite', { ...edit, action: 'approve' })).toBe(false);
    expect(validate('ReviewWrite', { ...edit, reason: null })).toBe(false);
    expect(
      validate('ReviewPage', {
        items: [review],
        nextCursor: null,
      } satisfies ReviewPage),
    ).toBe(true);
    expect(
      validate('ReviewResult', {
        item: { ...examples.ExtractedItem, title: edit.title, revision: 2 },
        review,
        task: null,
      } satisfies ReviewResult),
    ).toBe(true);
  });

  it('limits the Finalize body and lists every omission reason', () => {
    for (const body of [
      {},
      { omitParticipantIds: [] },
      { omitParticipantIds: [id] },
    ] satisfies ProcessingRequest[])
      expect(validate('ProcessingRequest', body)).toBe(true);
    for (const body of [
      { omitParticipantIds: [id, id] },
      { omitParticipantIds: ['not-a-uuid'] },
      { omitParticipantIds: null },
      { omitParticipantIds: [id], force: true },
    ])
      expect(validate('ProcessingRequest', body)).toBe(false);
    for (const reason of [
      'no_audio',
      'missing_chunks',
      'unfinished_session',
      'participant_omitted',
      'interrupted_capture',
    ] satisfies ProcessingJob['omissions'][number]['reason'][])
      expect(
        validate('ProcessingOmission', {
          participantId: id,
          sessionId: id,
          reason,
        }),
      ).toBe(true);
    expect(
      validate('ProcessingOmission', {
        participantId: id,
        sessionId: null,
        reason: 'other',
      }),
    ).toBe(false);
  });

  it('defines the approved vocabulary and the optional Finalize body', () => {
    expect(schemas.ProjectRoleKey).toMatchObject({
      enum: ['leader', 'co_leader', 'member'],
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
    ).toHaveProperty('requestBody.required', false);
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

  it('limits task priority to low, medium and high and names each history field (FR-016, FR-030)', () => {
    expect(validate('TaskCreate', { title: 'A', priority: 'urgent' })).toBe(
      false,
    );
    expect(
      validate('TaskCreate', {
        title: 'A',
        description: null,
        assigneeId: id,
        dueAt: now,
        priority: 'medium',
      }),
    ).toBe(true);
    const change = examples.TaskChange as TaskChange;
    expect(
      validate('TaskChange', {
        ...change,
        changes: { colour: { from: 'red', to: 'blue' } },
      }),
    ).toBe(false);
    expect(
      validate('TaskChange', {
        ...change,
        changes: { status: { from: 'todo' } },
      }),
    ).toBe(false);
    expect(validate('TaskChange', { ...change, changes: {} })).toBe(false);
  });
});
