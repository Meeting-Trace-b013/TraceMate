import type {
  AuthSession,
  ConsentRecord,
  Meeting,
  MeetingParticipant,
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
    ...overrides,
  };
}

export function meeting(overrides: Partial<Meeting> = {}): Meeting {
  return {
    id: meetingId,
    projectId,
    title: 'Weekly sync',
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

export function consentRecord(
  overrides: Partial<ConsentRecord> = {},
): ConsentRecord {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    participantId,
    decision: 'granted',
    noticeVersion: '2026-12-05',
    recordedAt: '2026-12-06T11:05:01.000Z',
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
