import type {
  AuthSession,
  Meeting,
  MeetingParticipantPage,
  OwnAttendance,
  OwnParticipant,
  ProcessingJob,
  Project,
  ProjectMember,
  ProjectMemberPage,
  ProjectRoleKey,
  RecordingConsentChange,
  RecordingConsentStatus,
  Task,
} from '@tracemate/contracts';
import type {
  AccountBridge,
  DesktopError,
  FinalizeBridge,
  MeetingResults,
  ResultPart,
  ResultsBridge,
  ReviewsBridge,
  TasksBridge,
  DesktopResult,
  FinalizeOverview,
  ProjectSummaryPage,
  SessionState,
  SessionSummary,
} from '../bridge';
import type { ApiRequest, ApiResponse, ApiTransport } from './api-client';
import {
  isAccountUser,
  isAgreementStatus,
  isAuthSession,
  isListedParticipantPage,
  isMeeting,
  isMeetingPage,
  isMeetingRecordingCoverage,
  isMeetingRosterPage,
  isMeetingSummaryFor,
  isOptionalMeetingEnd,
  isOwnParticipant,
  isPolicySet,
  isProcessingJob,
  isProject,
  isProjectAiSettings,
  isProjectMember,
  isProjectMemberPage,
  isProjectPage,
  isRecordingConsentStatus,
  isSavedSummaryLanguage,
  isSummaryLanguage,
  isTask,
  isTaskChangePageOf,
  isApprovedItemPageOf,
  isRejectedItemPage,
  isReviewQueuePage,
  isReviewResultFor,
  isTaskOf,
  isTaskPageOf,
  isTranscriptSegmentPageFor,
} from './api-validation';
import { apiOriginMessage } from './backend-health';
import type { SessionVault } from './session-vault';
import type { TransportDiagnostic } from './transport-diagnostic';

/** Settings → Privacy & recording on the server (ADR 037). */
const recordingConsentPath = '/api/v1/users/me/recording-consent';

/** The account operations main performs for the renderer. */
export type AccountService = AccountBridge &
  FinalizeBridge &
  ResultsBridge &
  TasksBridge &
  ReviewsBridge;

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
/** 100 pages of 50 is far beyond any meeting. Stops a cursor loop. */
export const maxFinalizeParticipantPages = 100;

const signedOutMessage = 'Your session has ended. Sign in again.';
const invalidResponseMessage =
  'The server returned an unexpected response. Check the TraceMate API URL.';

const conflictMessages: Record<string, string> = {
  meeting_not_live: 'This meeting is not live. Refresh the meeting list.',
  meeting_live: 'This meeting is live. End it before you delete it.',
  project_has_live_meeting:
    'A meeting in this project is live. End it first, then try again.',
  project_archived:
    'This project is archived. Reopen it from Settings before you change it.',
  invalid_meeting_transition:
    'This meeting has already moved to another state. Refresh to see its current status.',
  idempotency_key_conflict:
    'This request was already sent with different details. Try again.',
  meeting_not_ended: 'End the meeting before you finalize it.',
  recordings_incomplete:
    'Some expected recordings are still missing or incomplete. Check the updated list, wait for the uploads, process the audio that arrived or leave those participants out.',
  invalid_omission:
    'Someone you chose to leave out or process with the audio they have can no longer be chosen that way. Check the updated list and choose again.',
  no_recordings_to_process:
    'At least one complete recording, or audio that arrived for someone, is needed to process this meeting.',
  processing_already_requested:
    'Processing was already requested for this meeting.',
  processing_active: 'This meeting is already being processed.',
  job_superseded:
    'This meeting was processed again since. Refresh to see the latest run.',
  rerun_requires_failed_job:
    'Processing did not fail, so there is nothing to retry.',
  rerun_not_available: 'Cancelled processing cannot be retried.',
  policy_version_stale:
    'The Terms, Privacy Policy or recording consent changed. Read the new text and answer again.',
};

const processingBusyMessage =
  'The server is busy saving this meeting’s recordings. Try again in a moment.';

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

function projectPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}`;
}

function cursorQuery(cursor: string | null): string {
  return cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
}

function meetingPath(meetingId: string): string {
  return `/api/v1/meetings/${encodeURIComponent(meetingId)}`;
}

function matchesId(actual: string, expected: string): boolean {
  return actual.toLowerCase() === expected.toLowerCase();
}

function invalidResponse<T>(): DesktopResult<T> {
  return fail('invalid-response', invalidResponseMessage);
}

function taskPath(taskId: string): string {
  return `/api/v1/tasks/${encodeURIComponent(taskId)}`;
}

function itemPath(itemId: string): string {
  return `/api/v1/extracted-items/${encodeURIComponent(itemId)}`;
}

function jobPath(jobId: string): string {
  return `/api/v1/processing-jobs/${encodeURIComponent(jobId)}`;
}

const finishedJobStatuses: readonly ProcessingJob['status'][] = [
  'succeeded',
  'failed',
  'cancelled',
];

/**
 * Turns one results read into its part state. A 409 means the job has not
 * produced this part. A 404 without an API error code comes from the
 * server's unknown-route handler, so this server does not offer the read yet
 * (every TraceMate resource 404 carries a code).
 */
export function toResultPart<T>(result: DesktopResult<T>): ResultPart<T> {
  if (result.ok) return { status: 'ready', value: result.value };
  if (result.error.kind === 'conflict') return { status: 'not-ready' };
  if (result.error.kind === 'not-found' && !result.error.code)
    return { status: 'unavailable' };
  return { status: 'failed', error: result.error };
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

  if (status === 503 && code === 'processing_busy') {
    return withCode('server-unavailable', processingBusyMessage);
  }
  if (status >= 500) {
    return withCode(
      'server-unavailable',
      'The TraceMate server is unavailable right now. Try again in a moment.',
    );
  }
  if (status === 401) return withCode('signed-out', signedOutMessage);
  if (status === 403) {
    return withCode(
      'forbidden',
      code === 'policy_acceptance_required'
        ? 'Accept the current Terms and Privacy Policy before you agree to recording.'
        : code === 'meeting_host_required'
          ? 'Only the current Meeting Host can do this.'
          : code === 'project_archived'
            ? 'The project Leader archived this project.'
            : 'Your project role does not allow this.',
    );
  }
  if (status === 404) {
    return withCode(
      'not-found',
      'Not found. It may not exist, or you are not a member of its project.',
    );
  }
  if (status === 410) {
    return withCode(
      'gone',
      code === 'meeting_deleted'
        ? 'The project Leader deleted this meeting.'
        : code === 'project_deleted'
          ? 'The project Leader deleted this project.'
          : 'This is no longer available.',
    );
  }
  if (status === 409) {
    return withCode(
      'conflict',
      (code && conflictMessages[code]) ??
        error?.message ??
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
  /** Sends one recording consent change with its Idempotency-Key (ADR 037). */
  sendRecordingConsent(
    change: RecordingConsentChange,
    requestId: string,
  ): Promise<DesktopResult<RecordingConsentStatus>>;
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
    projectSession?: AuthSession,
  ): Promise<DesktopResult<T>> {
    const session = projectSession ?? (await activeSession());
    if (
      projectSession &&
      (current !== projectSession || isExpired(projectSession))
    ) {
      return fail('signed-out', signedOutMessage);
    }
    if (!session) {
      observe?.({ outcome: 'authentication_unavailable' });
      return fail('signed-out', signedOutMessage);
    }
    const response = await transport({
      ...request,
      token: session.accessToken,
    });
    if (
      projectSession &&
      (current !== projectSession || isExpired(projectSession))
    ) {
      return fail('signed-out', signedOutMessage);
    }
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

  async function projectRequest<T>(
    request: ApiRequest,
    isValid: (body: unknown) => body is T,
    session?: AuthSession,
  ): Promise<DesktopResult<T>> {
    const account = session ?? (await activeSession());
    return account
      ? authed(request, isValid, undefined, account)
      : fail('signed-out', signedOutMessage);
  }

  function membersPage(
    projectId: string,
    cursor: string | null,
    session?: AuthSession,
  ) {
    return projectRequest(
      {
        method: 'GET',
        path: `${projectPath(projectId)}/members${cursorQuery(cursor)}`,
      },
      (body): body is ProjectMemberPage =>
        isProjectMemberPage(body) &&
        body.items.every((member) => matchesId(member.projectId, projectId)),
      session,
    );
  }

  /**
   * One page of the account's open projects, or of the archived ones it leads
   * (FR-050), each with the caller's role.
   */
  async function projectsPage(
    cursor: string | null,
    archived: boolean,
  ): Promise<DesktopResult<ProjectSummaryPage>> {
    const session = await activeSession();
    if (!session) return fail('signed-out', signedOutMessage);
    const query = cursorQuery(cursor);
    const filter = archived ? `${query ? '&' : '?'}archived=true` : '';
    const page = await projectRequest(
      { method: 'GET', path: `/api/v1/projects${query}${filter}` },
      isProjectPage,
      session,
    );
    if (!page.ok) return page;

    const roles = await Promise.all(
      page.value.items.map((project) => roleIn(project.id, session)),
    );
    if (current !== session || isExpired(session)) {
      return fail('signed-out', signedOutMessage);
    }
    const items = [];
    for (const [index, project] of page.value.items.entries()) {
      const role = roles[index];
      if (!role) return invalidResponse();
      if (role.ok) items.push({ project, role: role.value });
      // The project may have been removed from this account, archived or
      // deleted since the list read.
      else if (
        role.error.kind !== 'not-found' &&
        role.error.kind !== 'gone' &&
        role.error.code !== 'project_archived'
      )
        return role;
    }
    return { ok: true, value: { items, nextCursor: page.value.nextCursor } };
  }

  async function roleIn(
    projectId: string,
    session: AuthSession,
  ): Promise<DesktopResult<ProjectRoleKey | null>> {
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const result = await membersPage(projectId, cursor, session);
      if (!result.ok) return result;
      const own = result.value.items.find(
        (item) => item.userId === session.user.id,
      );
      if (own) return { ok: true, value: own.roleKey };
      cursor = result.value.nextCursor;
      if (cursor) {
        if (cursors.has(cursor)) return invalidResponse();
        cursors.add(cursor);
      }
    } while (cursor);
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
        const {
          meetingStatus,
          meetingEndedAt,
          recordingStartedAt,
          recordingStoppedAt,
          participant,
        } = value as Partial<OwnAttendance>;
        return (
          (meetingStatus === 'scheduled' ||
            meetingStatus === 'in_progress' ||
            meetingStatus === 'ended') &&
          isOptionalMeetingEnd(meetingEndedAt) &&
          recordingStartedAt !== undefined &&
          isOptionalMeetingEnd(recordingStartedAt) &&
          isOptionalMeetingEnd(recordingStoppedAt) &&
          (participant === null ||
            (isOwnParticipant(participant) &&
              participant.meetingId === meetingId.toLowerCase()))
        );
      },
      observe,
    );
  }

  /** The latest job, or null when Finalize was never requested. */
  async function latestJob(
    meetingId: string,
    session?: AuthSession,
  ): Promise<DesktopResult<ProcessingJob | null>> {
    const result = await projectRequest(
      {
        method: 'GET',
        path: `${meetingPath(meetingId)}/processing-jobs/latest`,
      },
      (body): body is ProcessingJob =>
        isProcessingJob(body) && matchesId(body.meetingId, meetingId),
      session,
    );
    if (
      !result.ok &&
      result.error.kind === 'not-found' &&
      result.error.code === 'processing_job_not_found'
    )
      return { ok: true, value: null };
    return result;
  }

  /**
   * Display names for the expected participants only. The coverage never
   * names declined, pending or withdrawn attendees, so neither does this.
   */
  async function expectedNames(
    meetingId: string,
    expected: ReadonlySet<string>,
    session: AuthSession,
  ): Promise<DesktopResult<Record<string, string>>> {
    const names: Record<string, string> = {};
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < maxFinalizeParticipantPages; page += 1) {
      const read: DesktopResult<MeetingParticipantPage> = await projectRequest(
        {
          method: 'GET',
          path: `${meetingPath(meetingId)}/participants${cursorQuery(cursor)}`,
        },
        isListedParticipantPage,
        session,
      );
      if (!read.ok) return read;
      for (const participant of read.value.items) {
        const id = participant.id.toLowerCase();
        if (expected.has(id) && matchesId(participant.meetingId, meetingId))
          names[id] = participant.displayName;
      }
      cursor = read.value.nextCursor;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    // A name that is not found shows as "Participant". Coverage still decides.
    return { ok: true, value: names };
  }

  function sendRecordingConsent(
    change: RecordingConsentChange,
    requestId: string,
  ) {
    return authed(
      {
        method: 'POST',
        path: recordingConsentPath,
        body: change,
        idempotencyKey: requestId,
      },
      isRecordingConsentStatus,
    );
  }

  return {
    getOwnAttendance,
    sendRecordingConsent,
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
          agreements: input.agreements,
        },
      });
      if (response.kind === 'ok') {
        if (!isAccountUser(response.body)) return invalidResponse();
        return signIn({ email: input.email, password: input.password });
      }
      // Only an email conflict means "sign in instead". A changed text
      // (policy_version_stale) falls through to its own message.
      if (
        response.kind === 'error' &&
        response.status === 409 &&
        response.error?.code !== 'policy_version_stale'
      ) {
        return fail(
          'email-in-use',
          'An account with this email already exists. Sign in instead.',
          response.error?.code,
        );
      }
      return { ok: false, error: describeFailure(response) };
    },

    async getPolicies() {
      // The texts are public: a person reads them before an account exists.
      const response = await transport({
        method: 'GET',
        path: '/api/v1/policies/current',
      });
      if (response.kind === 'ok') {
        return isPolicySet(response.body)
          ? { ok: true, value: response.body }
          : invalidResponse();
      }
      return { ok: false, error: describeFailure(response) };
    },

    getAgreements() {
      return authed(
        { method: 'GET', path: '/api/v1/users/me/agreements' },
        isAgreementStatus,
      );
    },

    acceptAgreements(input) {
      return authed(
        { method: 'POST', path: '/api/v1/users/me/agreements', body: input },
        isAgreementStatus,
      );
    },

    async signOut() {
      await restore();
      const session = current;
      // The local session ends even when the server cannot be reached. The
      // server session then expires at its normal time.
      if (session) await revoke(session);
      return { ok: true, value: null };
    },

    listProjects(cursor) {
      return projectsPage(cursor, false);
    },

    listArchivedProjects(cursor) {
      return projectsPage(cursor, true);
    },

    archiveProject(projectId) {
      return projectRequest(
        { method: 'POST', path: `${projectPath(projectId)}/archive` },
        (body): body is Project =>
          isProject(body) &&
          matchesId(body.id, projectId) &&
          body.archivedAt !== null,
      );
    },

    reopenProject(projectId) {
      return projectRequest(
        { method: 'DELETE', path: `${projectPath(projectId)}/archive` },
        (body): body is Project =>
          isProject(body) &&
          matchesId(body.id, projectId) &&
          body.archivedAt === null,
      );
    },

    async createProject(input) {
      const session = await activeSession();
      if (!session) return fail('signed-out', signedOutMessage);
      const created = await projectRequest(
        {
          method: 'POST',
          path: '/api/v1/projects',
          body: { name: input.name },
          idempotencyKey: input.requestId,
        },
        isProject,
        session,
      );
      if (!created.ok) return created;
      // An idempotent replay can arrive after the creator transfers leadership.
      const role = await roleIn(created.value.id, session);
      return role.ok
        ? { ok: true, value: { project: created.value, role: role.value } }
        : role;
    },

    getProject(projectId) {
      return projectRequest(
        { method: 'GET', path: projectPath(projectId) },
        (body): body is Project =>
          isProject(body) && matchesId(body.id, projectId),
      );
    },

    // The caller's current role, read again from the server (FIX-06). A role
    // change then reaches the workspace without a new project list.
    async getProjectSummary(projectId) {
      const session = await activeSession();
      if (!session) return fail('signed-out', signedOutMessage);
      const [read, role] = await Promise.all([
        projectRequest(
          { method: 'GET', path: projectPath(projectId) },
          (body): body is Project =>
            isProject(body) && matchesId(body.id, projectId),
          session,
        ),
        roleIn(projectId, session),
      ]);
      if (current !== session || isExpired(session)) {
        return fail('signed-out', signedOutMessage);
      }
      if (!read.ok) return read;
      if (!role.ok) return role;
      return { ok: true, value: { project: read.value, role: role.value } };
    },

    listProjectMembers: membersPage,

    addProjectMember(projectId, { email, requestId }) {
      return projectRequest(
        {
          method: 'POST',
          path: `${projectPath(projectId)}/members`,
          body: { email },
          idempotencyKey: requestId,
        },
        (body): body is ProjectMember =>
          isProjectMember(body) &&
          matchesId(body.projectId, projectId) &&
          body.roleKey === 'member',
      );
    },

    updateProjectMemberRole(projectId, userId, roleKey) {
      return projectRequest(
        {
          method: 'PUT',
          path: `${projectPath(projectId)}/members/${encodeURIComponent(userId)}`,
          body: { roleKey },
        },
        (body): body is ProjectMember =>
          isProjectMember(body) &&
          matchesId(body.projectId, projectId) &&
          matchesId(body.userId, userId) &&
          body.roleKey === roleKey,
      );
    },

    deleteProject(projectId) {
      return projectRequest(
        { method: 'DELETE', path: projectPath(projectId) },
        (body): body is null => body === null,
      );
    },

    updateProjectSettings(projectId, settings) {
      return projectRequest(
        {
          method: 'PUT',
          path: `${projectPath(projectId)}/ai-settings`,
          body: settings,
        },
        isProjectAiSettings,
      );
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

    createMeeting(projectId, { title, startsAt, requestId }) {
      return projectRequest(
        {
          method: 'POST',
          path: `${projectPath(projectId)}/meetings`,
          body: { title, startsAt },
          idempotencyKey: requestId,
        },
        (body): body is Meeting =>
          isMeeting(body) && matchesId(body.projectId, projectId),
      );
    },

    transitionMeeting(meetingId, status) {
      return projectRequest(
        {
          method: 'PATCH',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}`,
          body: { status },
        },
        (body): body is Meeting =>
          isMeeting(body) &&
          matchesId(body.id, meetingId) &&
          body.status === status,
      );
    },

    deleteMeeting(meetingId) {
      return projectRequest(
        {
          method: 'DELETE',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}`,
        },
        (body): body is null => body === null,
      );
    },

    leaveMeeting(meetingId) {
      return projectRequest(
        {
          method: 'DELETE',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}/participants/me`,
        },
        (body): body is null => body === null,
      );
    },

    async attendMeeting(meetingId, conferenceApp) {
      const account = await activeSession();
      if (!account) return fail('signed-out', signedOutMessage);
      return projectRequest(
        {
          method: 'PUT',
          path: `/api/v1/meetings/${encodeURIComponent(meetingId)}/participants/me`,
          body: { conferenceApp },
        },
        (body): body is OwnParticipant =>
          isOwnParticipant(body) &&
          body.userId === account.user.id &&
          body.meetingId === meetingId.toLowerCase(),
        account,
      );
    },

    // Main wraps both: it adds the withdrawal kept on this computer, and turns
    // the microphone off before a withdrawal is sent.
    async getRecordingConsent() {
      const read = await authed(
        { method: 'GET', path: recordingConsentPath },
        isRecordingConsentStatus,
      );
      return read.ok
        ? { ok: true, value: { status: read.value, withdrawalPending: false } }
        : read;
    },

    async changeRecordingConsent(input) {
      const sent = await sendRecordingConsent(
        input.decision === 'granted'
          ? { decision: 'granted', noticeVersion: input.noticeVersion }
          : { decision: 'withdrawn' },
        input.requestId,
      );
      return sent.ok
        ? { ok: true, value: { status: sent.value, withdrawalPending: false } }
        : sent;
    },

    removeProjectMember(projectId, userId) {
      return projectRequest(
        {
          method: 'DELETE',
          path: `${projectPath(projectId)}/members/${encodeURIComponent(userId)}`,
        },
        (body): body is null => body === null,
      );
    },

    transferMeetingHost(meetingId, userId) {
      return projectRequest(
        {
          method: 'PUT',
          path: `${meetingPath(meetingId)}/host`,
          body: { userId },
        },
        (body): body is Meeting =>
          isMeeting(body) &&
          matchesId(body.id, meetingId) &&
          matchesId(body.hostUserId, userId),
      );
    },

    setGroupRecording(meetingId, recording) {
      return projectRequest(
        {
          method: 'PUT',
          path: `${meetingPath(meetingId)}/recording`,
          body: { recording },
        },
        (body): body is Meeting =>
          isMeeting(body) &&
          matchesId(body.id, meetingId) &&
          Boolean(body.recordingStartedAt) === recording,
      );
    },

    listMeetingParticipants(meetingId, cursor) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      return authed(
        {
          method: 'GET',
          path: `${meetingPath(meetingId)}/participants${query}`,
        },
        isListedParticipantPage,
      );
    },

    listMeetingRoster(meetingId, cursor) {
      return authed(
        {
          method: 'GET',
          path: `${meetingPath(meetingId)}/roster${cursorQuery(cursor)}`,
        },
        isMeetingRosterPage,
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

    async getFinalizeOverview(meetingId) {
      const account = await activeSession();
      if (!account) return fail('signed-out', signedOutMessage);
      const coverage = await projectRequest(
        {
          method: 'GET',
          path: `${meetingPath(meetingId)}/recording-coverage`,
        },
        (body): body is FinalizeOverview['coverage'] =>
          isMeetingRecordingCoverage(body) &&
          matchesId(body.meetingId, meetingId),
        account,
      );
      if (!coverage.ok) return coverage;
      // Everyone the screen names: whose recording is expected, and who joined
      // without recorded audio. Nobody else's name leaves the main process.
      const shown = new Set(
        [
          ...coverage.value.expectedParticipants.map(
            (entry) => entry.participantId,
          ),
          ...(coverage.value.noAudioParticipantIds ?? []),
        ].map((id) => id.toLowerCase()),
      );
      const names = shown.size
        ? await expectedNames(meetingId, shown, account)
        : { ok: true as const, value: {} };
      if (!names.ok) return names;
      const job = await latestJob(meetingId, account);
      if (!job.ok) return job;
      return {
        ok: true,
        value: {
          coverage: coverage.value,
          names: names.value,
          latestJob: job.value,
        },
      };
    },

    getLatestProcessingJob(meetingId) {
      return latestJob(meetingId);
    },

    requestProcessing({
      meetingId,
      omitParticipantIds,
      processAvailableParticipantIds,
      requestId,
    }) {
      const lower = (ids: readonly string[]) =>
        new Set(ids.map((id) => id.toLowerCase()));
      const omitted = lower(omitParticipantIds);
      const available = lower(processAvailableParticipantIds);
      return projectRequest(
        {
          method: 'POST',
          path: `${meetingPath(meetingId)}/processing-jobs`,
          body: {
            ...(omitParticipantIds.length ? { omitParticipantIds } : {}),
            ...(processAvailableParticipantIds.length
              ? { processAvailableParticipantIds }
              : {}),
          },
          idempotencyKey: requestId,
        },
        // A replayed key returns the original job, which had the same choice.
        (body): body is ProcessingJob => {
          if (!isProcessingJob(body) || !matchesId(body.meetingId, meetingId))
            return false;
          if (!omitted.size && !available.size)
            return (
              body.inputCoverage === 'complete' &&
              body.omissions.length === 0 &&
              body.partialInputs.length === 0
            );
          const named = lower(body.omissions.map((e) => e.participantId));
          const partial = lower(body.partialInputs.map((e) => e.participantId));
          // Everyone left out is named. A participant processed with their
          // audio is incomplete, so a session of theirs is partial or, when it
          // could not be used, omitted; a complete one is frozen whole.
          return (
            body.inputCoverage === 'partial' &&
            [...omitted].every((id) => named.has(id)) &&
            [...named].every((id) => omitted.has(id) || available.has(id)) &&
            [...partial].every((id) => available.has(id)) &&
            [...available].every((id) => partial.has(id) || named.has(id))
          );
        },
      );
    },

    resumeProcessing({ meetingId, jobId, requestId }) {
      return projectRequest(
        {
          method: 'POST',
          path: `${jobPath(jobId)}/reruns`,
          body: { mode: 'resume_from_checkpoint' },
          idempotencyKey: requestId,
        },
        (body): body is ProcessingJob =>
          isProcessingJob(body) &&
          matchesId(body.meetingId, meetingId) &&
          body.previousJobId !== null &&
          matchesId(body.previousJobId, jobId) &&
          body.rerunMode === 'resume_from_checkpoint',
      );
    },

    async getMeetingResults(meetingId): Promise<DesktopResult<MeetingResults>> {
      const account = await activeSession();
      if (!account) return fail('signed-out', signedOutMessage);
      const job = await latestJob(meetingId, account);
      if (!job.ok) return job;
      if (!job.value || !finishedJobStatuses.includes(job.value.status))
        return {
          ok: true,
          value: { job: job.value, summary: null, transcript: null },
        };
      const jobId = job.value.id;
      const [summary, transcript] = await Promise.all([
        projectRequest(
          { method: 'GET', path: `${jobPath(jobId)}/summary` },
          isMeetingSummaryFor(jobId, meetingId),
          account,
        ),
        projectRequest(
          { method: 'GET', path: `${jobPath(jobId)}/transcript-segments` },
          isTranscriptSegmentPageFor(jobId, meetingId),
          account,
        ),
      ]);
      // A session that ended during either read ends the whole screen.
      for (const read of [summary, transcript])
        if (!read.ok && read.error.kind === 'signed-out') return read;
      return {
        ok: true,
        value: {
          job: job.value,
          summary: toResultPart(summary),
          transcript: toResultPart(transcript),
        },
      };
    },

    getReadingLanguage() {
      return projectRequest(
        { method: 'GET', path: '/api/v1/users/me/summary-language' },
        isSavedSummaryLanguage,
      );
    },

    setReadingLanguage(language) {
      return projectRequest(
        {
          method: 'PUT',
          path: '/api/v1/users/me/summary-language',
          body: { language },
        },
        isSummaryLanguage(language),
      );
    },

    async setSummaryLanguage({ meetingId, jobId, language }) {
      const account = await activeSession();
      if (!account) return fail('signed-out', signedOutMessage);
      const saved = await projectRequest(
        {
          method: 'PUT',
          path: '/api/v1/users/me/summary-language',
          body: { language },
        },
        isSummaryLanguage(language),
        account,
      );
      if (!saved.ok) return saved;
      return projectRequest(
        {
          method: 'GET',
          path: `${jobPath(jobId)}/summary?language=${language}`,
        },
        isMeetingSummaryFor(jobId, meetingId),
        account,
      );
    },

    listTasks(projectId, { mine, includeCancelled, cursor }) {
      const query = new URLSearchParams();
      if (mine) query.set('mine', 'true');
      if (includeCancelled) query.set('includeCancelled', 'true');
      if (cursor) query.set('cursor', cursor);
      const search = query.size ? `?${query.toString()}` : '';
      return projectRequest(
        { method: 'GET', path: `${projectPath(projectId)}/tasks${search}` },
        isTaskPageOf(projectId),
      );
    },

    createTask(projectId, { requestId, ...body }) {
      return projectRequest(
        {
          method: 'POST',
          path: `${projectPath(projectId)}/tasks`,
          body,
          idempotencyKey: requestId,
        },
        isTaskOf(projectId),
      );
    },

    updateTask(taskId, { requestId, ...body }) {
      return projectRequest(
        {
          method: 'PATCH',
          path: taskPath(taskId),
          body,
          idempotencyKey: requestId,
        },
        (value): value is Task => isTask(value) && matchesId(value.id, taskId),
      );
    },

    listTaskHistory(taskId, cursor) {
      return projectRequest(
        {
          method: 'GET',
          path: `${taskPath(taskId)}/history${cursorQuery(cursor)}`,
        },
        isTaskChangePageOf(taskId),
      );
    },

    listReviewQueue(projectId, cursor) {
      return projectRequest(
        {
          method: 'GET',
          path: `${projectPath(projectId)}/review-queue${cursorQuery(cursor)}`,
        },
        isReviewQueuePage,
      );
    },

    listApprovedItems(projectId, { types, cursor }) {
      const query = new URLSearchParams({ types: types.join(',') });
      if (cursor !== null) query.set('cursor', cursor);
      return projectRequest(
        {
          method: 'GET',
          path: `${projectPath(projectId)}/approved-items?${query.toString()}`,
        },
        isApprovedItemPageOf(types),
      );
    },

    listRejectedItems(projectId, cursor) {
      return projectRequest(
        {
          method: 'GET',
          path: `${projectPath(projectId)}/rejected-items${cursorQuery(cursor)}`,
        },
        isRejectedItemPage,
      );
    },

    reviewItem(itemId, { requestId, ...body }) {
      return projectRequest(
        {
          method: 'POST',
          path: `${itemPath(itemId)}/reviews`,
          body,
          idempotencyKey: requestId,
        },
        isReviewResultFor(itemId),
      );
    },

    listTranscriptSegments({ meetingId, jobId, cursor }) {
      return projectRequest(
        {
          method: 'GET',
          path: `${jobPath(jobId)}/transcript-segments${cursorQuery(cursor)}`,
        },
        isTranscriptSegmentPageFor(jobId, meetingId),
      );
    },
  };
}
