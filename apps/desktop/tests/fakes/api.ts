import type {
  AuthSession,
  Meeting,
  MeetingParticipant,
  MeetingRosterEntry,
  OwnParticipant,
  MeetingRecordingCoverage,
  ProcessingJob,
  Project,
} from '@tracemate/contracts';
import type {
  ApiRequest,
  ApiResponse,
  ApiTransport,
} from '../../src/main/api-client';
import type { SessionVault } from '../../src/main/session-vault';

export const userId = '11111111-1111-4111-8111-111111111111';
export const otherUserId = '22222222-2222-4222-8222-222222222222';
export const projectId = '33333333-3333-4333-8333-333333333333';
export const meetingId = '44444444-4444-4444-8444-444444444444';
export const participantId = '55555555-5555-4555-8555-555555555555';
export const secretToken = 'header.payload.signature-never-in-renderer';

export const now = Date.parse('2026-12-06T12:00:00.000Z');

export const user = {
  id: userId,
  displayName: 'Mona Member',
  email: 'mona@example.test',
};

export function authSession(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    accessToken: secretToken,
    expiresAt: '2026-12-07T12:00:00.000Z',
    user,
    ...overrides,
  };
}

export function project(overrides: Partial<Project> = {}): Project {
  return {
    id: projectId,
    name: 'Graduation project',
    createdAt: '2026-12-01T09:00:00.000Z',
    aiSettings: {
      speechLanguage: 'auto',
      summaryLanguage: 'meeting_language',
      vocabulary: [],
    },
    archivedAt: null,
    ...overrides,
  };
}

export function meeting(overrides: Partial<Meeting> = {}): Meeting {
  return {
    id: meetingId,
    projectId,
    title: 'Weekly sync',
    hostUserId: userId,
    recordingStartedAt: '2026-12-06T11:02:00.000Z',
    status: 'in_progress',
    startsAt: '2026-12-06T11:00:00.000Z',
    startedAt: '2026-12-06T11:02:00.000Z',
    endedAt: null,
    ...overrides,
  };
}

export function participant(
  overrides: Partial<MeetingParticipant> = {},
): MeetingParticipant {
  return {
    id: participantId,
    meetingId,
    userId,
    displayName: 'Mona Adel',
    joinedAt: '2026-12-06T11:05:00.000Z',
    consentState: 'pending',
    conferenceApp: 'zoom',
    recorderPresence: null,
    ...overrides,
  };
}

/**
 * One member of the meeting panel's roster (FR-039): joined, consented, with
 * a ready microphone and no recorder report, unless overridden. An override
 * of `participantId: null` is a member who has not joined.
 */
export function rosterEntry(
  overrides: Partial<MeetingRosterEntry> = {},
): MeetingRosterEntry {
  const joined = overrides.participantId !== null;
  return {
    userId,
    displayName: 'Mona Adel',
    projectRole: 'member',
    isHost: false,
    participantId: joined ? participantId : null,
    joinedAt: joined ? '2026-12-06T11:05:00.000Z' : null,
    conferenceApp: joined ? 'zoom' : null,
    consent: 'consented',
    microphone: joined ? 'ready' : 'unknown',
    recorderPresence: null,
    online: true,
    ...overrides,
  };
}

/** The grant that opened the participant's consent window (ADR 037). */
export const grantId = '66666666-6666-4666-8666-666666666666';

/** The signed-in participant as their own attendance shows them. */
export function ownParticipant(
  overrides: Partial<OwnParticipant> = {},
): OwnParticipant {
  const base = participant(overrides);
  return {
    ...base,
    consentId: base.consentState === 'granted' ? grantId : null,
    ...('consentId' in overrides ? { consentId: overrides.consentId } : {}),
  } as OwnParticipant;
}

export const otherParticipantId = '77777777-7777-4777-8777-777777777777';
export const thirdParticipantId = '88888888-8888-4888-8888-888888888888';
export const sessionId = '99999999-9999-4999-8999-999999999999';
export const otherSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type ExpectedParticipant =
  MeetingRecordingCoverage['expectedParticipants'][number];

export function completeEntry(id = participantId, session = sessionId) {
  return {
    participantId: id,
    uploadStatus: 'complete',
    sessions: [
      {
        sessionId: session,
        uploadStatus: 'complete',
        expectedChunkCount: 12,
        receivedChunkCount: 12,
        missingSequenceRanges: [],
      },
    ],
  } as const satisfies ExpectedParticipant;
}

export function incompleteEntry(
  id = otherParticipantId,
  session = otherSessionId,
) {
  return {
    participantId: id,
    uploadStatus: 'incomplete',
    sessions: [
      {
        sessionId: session,
        uploadStatus: 'incomplete',
        expectedChunkCount: 10,
        receivedChunkCount: 7,
        missingSequenceRanges: [
          { first: 3, last: 4 },
          { first: 9, last: 9 },
        ],
      },
    ],
  } as const satisfies ExpectedParticipant;
}

export function missingEntry(id = thirdParticipantId) {
  return {
    participantId: id,
    uploadStatus: 'missing',
    sessions: [],
  } as const satisfies ExpectedParticipant;
}

/** Coverage with readiness derived the way the server derives it. */
export function coverage(
  expectedParticipants: ExpectedParticipant[],
  meetingStatus: MeetingRecordingCoverage['meetingStatus'] = 'ended',
): MeetingRecordingCoverage {
  const uploadReady =
    expectedParticipants.length > 0 &&
    expectedParticipants.every((entry) => entry.uploadStatus === 'complete');
  return {
    meetingId,
    meetingStatus,
    uploadReady,
    eligibleForFinalization: uploadReady && meetingStatus === 'ended',
    expectedParticipants,
  } as MeetingRecordingCoverage;
}

export function processingJob(
  overrides: Partial<ProcessingJob> = {},
): ProcessingJob {
  return {
    id: jobId,
    meetingId,
    status: 'queued',
    inputCoverage: 'complete',
    omissions: [],
    partialInputs: [],
    createdAt: '2026-12-06T12:30:00.000Z',
    progressPercent: 0,
    failure: null,
    previousJobId: null,
    rerunMode: null,
    supersededAt: null,
    ...overrides,
  };
}

export const ok = (body: unknown, status = 200): ApiResponse => ({
  kind: 'ok',
  status,
  body,
});

export const apiError = (status: number, code: string): ApiResponse => ({
  kind: 'error',
  status,
  error: { error: 'Error', message: `Server says ${code}`, code },
});

type Route = (request: ApiRequest) => ApiResponse | Promise<ApiResponse>;

/**
 * A scripted API. Routes are keyed by "METHOD path" and the requests made are
 * recorded for assertions.
 */
export function fakeTransport(routes: Record<string, Route | ApiResponse>) {
  const requests: ApiRequest[] = [];
  const transport: ApiTransport = async (request) => {
    requests.push(request);
    const route = routes[`${request.method} ${request.path}`];
    if (!route) {
      throw new Error(`Unexpected request ${request.method} ${request.path}`);
    }
    return typeof route === 'function' ? route(request) : route;
  };
  return { transport, requests };
}

export function fakeVault(
  initial: AuthSession | null = null,
  durable = true,
): SessionVault & { stored: AuthSession | null } {
  const vault = {
    durable,
    stored: initial,
    load: async () => vault.stored,
    save: async (session: AuthSession) => {
      vault.stored = session;
    },
    clear: async () => {
      vault.stored = null;
    },
  };
  return vault;
}

/** The agreements of an account that has answered everything (ADR 037). */
export const answeredAgreements = {
  terms: { version: 'terms-v1', accepted: true },
  privacy: { version: 'privacy-v1', accepted: true },
  recording: { version: 'recording-v2', state: 'consented' },
  pending: [],
} as const;

/** The three texts as the public route serves them (ADR 037). */
export const policySet = {
  terms: {
    version: 'terms-v1',
    text: '## Terms\n\nYou agree to **these terms**.',
  },
  privacy: {
    version: 'privacy-v1',
    text: '## Privacy\n\n- We keep your audio.\n- See [Terms](terms-of-service.md).',
  },
  recording: {
    version: 'recording-v2',
    text: '**Recording and AI processing**\n\nTraceMate records your own microphone.',
  },
} as const;
