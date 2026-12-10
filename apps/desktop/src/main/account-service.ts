import type {
  AuthSession,
  OwnAttendance,
  ProjectRoleKey,
} from '@tracemate/contracts';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  SessionState,
  SessionSummary,
} from '../bridge';
import type { ApiRequest, ApiResponse, ApiTransport } from './api-client';
import {
  isAccountUser,
  isAuthSession,
  isConsentNotice,
  isConsentRecord,
  isMeeting,
  isMeetingPage,
  isMeetingParticipant,
  isProject,
  isProjectMemberPage,
  isProjectPage,
} from './api-validation';
import { apiOriginMessage } from './backend-health';
import type { SessionVault } from './session-vault';
import type { TransportDiagnostic } from './transport-diagnostic';

/** The account operations main performs for the renderer. */
export type AccountService = AccountBridge;

export interface RecordingAccount {
  userId: string;
  isCurrent(): boolean;
  isExpired(): boolean;
}

/**
 * The signed-in account for the upload queue. Main only: the bearer token
 * never leaves the main process, and the queue sends it to the pinned API
 * origin and nowhere else.
 */
export interface UploadAccount extends RecordingAccount {
  readonly accessToken: string;
  /** Ends this sign-in after a 401, exactly as any other rejected request. */
  reject(): Promise<void>;
}

/** Main-only request metadata. Keep raw errors and response bodies out of it. */
export interface AttendanceObservation {
  outcome:
    | 'valid_response'
    | 'invalid_response'
    | 'network_timeout'
    | 'transport_failure'
    | 'http_error'
    | 'authentication_rejected'
    | 'authentication_unavailable'
    | 'configuration';
  httpStatus?: number;
  transportDiagnostic?: TransportDiagnostic;
}

interface AttendanceRequestOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export interface AccountServiceOptions {
  transport: ApiTransport;
  vault: SessionVault;
  now?: () => number;
}

export const attendanceRequestTimeoutMs = 1_500;

const signedOutMessage = 'Your session has ended. Sign in again.';
const invalidResponseMessage =
  'The server returned an unexpected response. Check the TraceMate API URL.';

/** Member pages to read while looking for the caller's own role. */
const maxMemberPages = 20;

const conflictMessages: Record<string, string> = {
  meeting_not_live: 'This meeting is not live. Refresh the meeting list.',
  stale_consent_notice:
    'The recording notice has changed. Read the new notice, then choose again.',
  consent_withdrawn:
    'Recording consent was withdrawn for this attendance and cannot be granted again yet.',
  idempotency_key_conflict:
    'This request was already sent with different details. Try again.',
};

function fail<T>(
  kind: DesktopError['kind'],
  message: string,
  code?: string,
): DesktopResult<T> {
  return {
    ok: false,
    error: code ? { kind, message, code } : { kind, message },
  };
}

function invalidResponse<T>(): DesktopResult<T> {
  return fail('invalid-response', invalidResponseMessage);
}

/** Turns a failed API response into a message a member can act on. */
export function describeFailure(response: ApiResponse): DesktopError {
  switch (response.kind) {
    case 'timeout':
    case 'network':
      return {
        kind: 'network',
        message:
          'TraceMate cannot reach the server. Check your network connection and that the API is running, then try again.',
      };
    case 'configuration':
      return { kind: 'configuration', message: apiOriginMessage };
    case 'ok':
      return { kind: 'invalid-response', message: invalidResponseMessage };
  }

  const { status, error } = response;
  const code = error?.code;
  const withCode = (kind: DesktopError['kind'], message: string) =>
    code ? { kind, message, code } : { kind, message };

  if (status >= 500) {
    return withCode(
      'server-unavailable',
      'The TraceMate server is unavailable right now. Try again in a moment.',
    );
  }
  if (status === 401) return withCode('signed-out', signedOutMessage);
  if (status === 403) {
    return withCode('forbidden', 'Your project role does not allow this.');
  }
  if (status === 404) {
    return withCode(
      'not-found',
      'Not found. It may not exist, or you are not a member of its project.',
    );
  }
  if (status === 409) {
    return withCode(
      'conflict',
      (code && conflictMessages[code]) ??
        'The request conflicts with the current state. Refresh and try again.',
    );
  }
  if (status === 400 || status === 422) {
    return withCode(
      'invalid-input',
      error?.message || 'The server rejected the request. Check the details.',
    );
  }
  return withCode('invalid-response', `The server returned HTTP ${status}.`);
}

/**
 * Holds the bearer token in the main process and exposes only typed results.
 * A 401 on any authenticated request ends the local session so the renderer
 * returns to sign-in.
 */
export function createAccountService({
  transport,
  vault,
  now = Date.now,
}: AccountServiceOptions): AccountService & {
  getRecordingAccount(): Promise<RecordingAccount | null>;
  getUploadAccount(): Promise<UploadAccount | null>;
  getOwnAttendance(
    meetingId: string,
    observe?: (observation: AttendanceObservation) => void,
    options?: AttendanceRequestOptions,
  ): Promise<DesktopResult<OwnAttendance>>;
} {
  let current: AuthSession | null = null;
  let remembered = false;
  let restoring: Promise<void> | null = null;

  const isExpired = (session: AuthSession) =>
    Date.parse(session.expiresAt) <= now();

  function summary(session: AuthSession): SessionSummary {
    return { user: session.user, expiresAt: session.expiresAt, remembered };
  }

  async function forget(session: AuthSession | null = current): Promise<void> {
    if (session && current !== session) return;
    current = null;
    remembered = false;
    await vault.clear();
  }

  async function adopt(session: AuthSession): Promise<SessionSummary> {
    current = session;
    remembered = false;
    if (vault.durable) {
      try {
        await vault.save(session);
        remembered = true;
      } catch {
        // Keep the session for this launch only.
      }
    }
    return summary(session);
  }

  /** Restores a stored session once and rechecks it with the server. */
  function restore(): Promise<void> {
    restoring ??= (async () => {
      const stored = await vault.load();
      if (!stored) return;
      if (isExpired(stored)) {
        await vault.clear();
        return;
      }
      current = stored;
      remembered = true;
      const response = await transport({
        method: 'GET',
        path: '/api/v1/users/me',
        token: stored.accessToken,
      });
      if (response.kind === 'error' && response.status === 401) {
        await forget(stored);
      } else if (response.kind === 'ok' && isAccountUser(response.body)) {
        current = { ...stored, user: response.body };
      }
      // Offline: keep the stored session. The next request rechecks it.
    })();
    return restoring;
  }

  async function activeSession(): Promise<AuthSession | null> {
    await restore();
    if (current && isExpired(current)) await forget(current);
    return current;
  }

  /** Sends an authenticated request and validates the success body. */
  async function authed<T>(
    request: ApiRequest,
    isValid: (body: unknown) => body is T,
    observe?: (observation: AttendanceObservation) => void,
  ): Promise<DesktopResult<T>> {
    const session = await activeSession();
    if (!session) {
      observe?.({ outcome: 'authentication_unavailable' });
      return fail('signed-out', signedOutMessage);
    }
    const response = await transport({
      ...request,
      token: session.accessToken,
    });
    if (response.kind === 'ok') {
      if (isValid(response.body)) {
        observe?.({ outcome: 'valid_response', httpStatus: response.status });
        return { ok: true, value: response.body };
      }
      observe?.({ outcome: 'invalid_response', httpStatus: response.status });
      return invalidResponse();
    }
    switch (response.kind) {
      case 'error':
        observe?.({
          outcome:
            response.status === 401 ? 'authentication_rejected' : 'http_error',
          httpStatus: response.status,
        });
        break;
      case 'network':
      case 'timeout':
        observe?.({
          outcome:
            response.kind === 'network'
              ? 'transport_failure'
              : 'network_timeout',
          httpStatus: response.status,
          transportDiagnostic: response.transportDiagnostic,
        });
        break;
      case 'configuration':
        observe?.({ outcome: 'configuration' });
        break;
    }
    const error = describeFailure(response);
    if (error.kind === 'signed-out') await forget(session);
    return { ok: false, error };
  }

  async function roleIn(
    projectId: string,
    userId: string,
  ): Promise<DesktopResult<ProjectRoleKey | null>> {
    let cursor: string | null = null;
    for (let page = 0; page < maxMemberPages; page += 1) {
      const query: string = cursor
        ? `?cursor=${encodeURIComponent(cursor)}`
        : '';
      const result = await authed(
        {
          method: 'GET',
          path: `/api/v1/projects/${encodeURIComponent(projectId)}/members${query}`,
        },
        isProjectMemberPage,
      );
      if (!result.ok) {
        // Membership changed after the project list was read.
        return result.error.kind === 'not-found'
          ? { ok: true, value: null }
          : result;
      }
      const own = result.value.items.find((item) => item.userId === userId);
      if (own) return { ok: true, value: own.roleKey };
      cursor = result.value.nextCursor;
      if (!cursor) break;
    }
    return { ok: true, value: null };
  }

  async function signIn(input: {
    email: string;
    password: string;
  }): Promise<DesktopResult<SessionSummary>> {
    // Settle any stored session first so it is revoked, not restored later.
    await restore();
    const response = await transport({
      method: 'POST',
      path: '/api/v1/auth/sessions',
      body: { email: input.email, password: input.password },
    });
    if (response.kind === 'ok') {
      if (!isAuthSession(response.body)) return invalidResponse();
      const previous = current;
      if (previous) await revoke(previous);
      return { ok: true, value: await adopt(response.body) };
    }
    if (response.kind === 'error' && response.status === 401) {
      return fail(
        'invalid-credentials',
        'The email or password is incorrect.',
        response.error?.code,
      );
    }
    return { ok: false, error: describeFailure(response) };
  }

  async function revoke(session: AuthSession): Promise<void> {
    await transport({
      method: 'DELETE',
      path: '/api/v1/auth/sessions/current',
      token: session.accessToken,
    });
    await forget(session);
  }

  function getOwnAttendance(
    meetingId: string,
    observe?: (observation: AttendanceObservation) => void,
    options?: AttendanceRequestOptions,
  ) {
    return authed(
      {
        method: 'GET',
        path: `/api/v1/meetings/${encodeURIComponent(meetingId)}/participants/me`,
        timeoutMs: attendanceRequestTimeoutMs,
        ...options,
      },
      (value): value is OwnAttendance => {
        if (!value || typeof value !== 'object') return false;
        const { meetingStatus, participant } = value as Partial<OwnAttendance>;
        return (
          (meetingStatus === 'scheduled' ||
            meetingStatus === 'in_progress' ||
            meetingStatus === 'ended') &&
          (participant === null ||
            (isMeetingParticipant(participant) &&
              participant.meetingId === meetingId.toLowerCase()))
        );
      },
      observe,
    );
  }

  return {
    getOwnAttendance,
    async getRecordingAccount() {
      const session = await activeSession();
      return session
        ? {
            userId: session.user.id,
            isCurrent: () => current === session && !isExpired(session),
            isExpired: () => isExpired(session),
          }
        : null;
    },
    async getUploadAccount() {
      const session = await activeSession();
      return session
        ? {
            userId: session.user.id,
            accessToken: session.accessToken,
            isCurrent: () => current === session && !isExpired(session),
            isExpired: () => isExpired(session),
            reject: () => forget(session),
          }
        : null;
    },
    async getSession(): Promise<SessionState> {
      const session = await activeSession();
      return session
        ? { status: 'signed-in', session: summary(session) }
        : { status: 'signed-out' };
    },

    signIn,

    async register(input) {
      const response = await transport({
        method: 'POST',
        path: '/api/v1/auth/accounts',
        body: {
          email: input.email,
          password: input.password,
          displayName: input.displayName,
        },
      });
      if (response.kind === 'ok') {
        if (!isAccountUser(response.body)) return invalidResponse();
        return signIn(input);
      }
      if (response.kind === 'error' && response.status === 409) {
        return fail(
          'email-in-use',
          'An account with this email already exists. Sign in instead.',
          response.error?.code,
        );
      }
      return { ok: false, error: describeFailure(response) };
    },

    async signOut() {
      await restore();
      const session = current;
      // The local session ends even when the server cannot be reached. The
      // server session then expires at its normal time.
      if (session) await revoke(session);
      return { ok: true, value: null };
    },

    async listProjects(cursor) {
      const session = await activeSession();
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const page = await authed(
        { method: 'GET', path: `/api/v1/projects${query}` },
        isProjectPage,
      );
      if (!page.ok || !session) return page.ok ? invalidResponse() : page;

      const roles = await Promise.all(
        page.value.items.map((project) => roleIn(project.id, session.user.id)),
      );
      const failed = roles.find((role) => !role.ok);
      if (failed && !failed.ok) return failed;
      return {
        ok: true,
        value: {
          items: page.value.items.map((project, index) => {
            const role = roles[index];
            return { project, role: role?.ok ? role.value : null };
          }),
          nextCursor: page.value.nextCursor,
        },
      };
    },

    async createProject(input) {
      const created = await authed(
        {
          method: 'POST',
          path: '/api/v1/projects',
          body: { name: input.name },
          idempotencyKey: input.requestId,
        },
        isProject,
      );
      // The API makes the creator the project's owner.
      return created.ok
        ? { ok: true, value: { project: created.value, role: 'owner' } }
        : created;
    },

    listMeetings(projectId, cursor) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      return authed(
        {
          method: 'GET',
          path: `/api/v1/projects/${encodeURIComponent(projectId)}/meetings${query}`,
        },
        isMeetingPage,
      );
    },

    getMeeting(meetingId) {
      return authed(
        {
          method: 'GET',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}`,
        },
        isMeeting,
      );
    },

    getConsentNotice(meetingId) {
      return authed(
        {
          method: 'GET',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}/consent-notice`,
        },
        isConsentNotice,
      );
    },

    async joinMeeting(input) {
      const account = await activeSession();
      if (!account) return fail('signed-out', signedOutMessage);
      const attendance = await getOwnAttendance(input.meetingId);
      if (!attendance.ok) return attendance;
      let participant = attendance.value.participant;
      if (!participant) {
        if (input.decision === 'withdrawn')
          return fail(
            'not-found',
            'Join the meeting before withdrawing consent.',
          );
        const joined = await authed(
          {
            method: 'PUT',
            path: `/api/v1/meetings/${encodeURIComponent(input.meetingId)}/participants/me`,
            body: { conferenceApp: input.conferenceApp },
          },
          isMeetingParticipant,
        );
        if (!joined.ok) return joined;
        participant = joined.value;
      }
      if (
        participant.userId !== account.user.id ||
        participant.meetingId !== input.meetingId.toLowerCase()
      )
        return invalidResponse();
      if (
        participant.consentState === input.decision ||
        participant.consentState === 'withdrawn'
      ) {
        return { ok: true, value: { participant, consent: null } };
      }

      const consent = await authed(
        {
          method: 'POST',
          path: `/api/v1/participants/${encodeURIComponent(participant.id)}/consents`,
          body: {
            decision: input.decision,
            noticeVersion: input.noticeVersion,
          },
          idempotencyKey: input.requestId,
        },
        isConsentRecord,
      );
      if (!consent.ok) return consent;
      // An idempotent response can describe an older event. Show current state.
      const latest = await getOwnAttendance(input.meetingId);
      if (!latest.ok) return latest;
      const confirmed = latest.value.participant;
      if (
        !confirmed ||
        confirmed.id !== participant.id ||
        confirmed.userId !== account.user.id
      )
        return invalidResponse();
      if (
        input.decision !== 'granted' &&
        confirmed.consentState === 'granted'
      ) {
        return fail(
          'conflict',
          'Your choice could not be confirmed. The microphone is off. Try again.',
        );
      }
      return {
        ok: true,
        value: { participant: confirmed, consent: consent.value },
      };
    },
  };
}
