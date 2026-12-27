import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import type { DesktopBridge } from '../src/bridge';
import {
  createAccountHandlers,
  readCreateMeetingInput,
  readCreateTaskInput,
  readReviewItemInput,
  readUpdateTaskInput,
  readRecordingConsentInput,
  readRequestProcessingInput,
  readTranscriptPageInput,
  registerTrustedHandlers,
  type IpcHandler,
} from '../src/main/account-ipc';
import type { AccountService } from '../src/main/account-service';
import { isTrustedIpcSender } from '../src/main/permissions';
import { meetingId, project, projectId, userId } from './fakes/api';

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(async (...args: unknown[]): Promise<unknown> => args),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
  },
}));

const accountChannels = [
  bridgeModule.getSessionChannel,
  bridgeModule.signInChannel,
  bridgeModule.registerChannel,
  bridgeModule.getPoliciesChannel,
  bridgeModule.getAgreementsChannel,
  bridgeModule.acceptAgreementsChannel,
  bridgeModule.signOutChannel,
  bridgeModule.listProjectsChannel,
  bridgeModule.createProjectChannel,
  bridgeModule.getProjectChannel,
  bridgeModule.getProjectSummaryChannel,
  bridgeModule.listProjectMembersChannel,
  bridgeModule.addProjectMemberChannel,
  bridgeModule.deleteProjectChannel,
  bridgeModule.archiveProjectChannel,
  bridgeModule.reopenProjectChannel,
  bridgeModule.listArchivedProjectsChannel,
  bridgeModule.updateProjectMemberRoleChannel,
  bridgeModule.removeProjectMemberChannel,
  bridgeModule.updateProjectSettingsChannel,
  bridgeModule.listMeetingsChannel,
  bridgeModule.getMeetingChannel,
  bridgeModule.getOwnAttendanceChannel,
  bridgeModule.getRecordingConsentChannel,
  bridgeModule.changeRecordingConsentChannel,
  bridgeModule.createMeetingChannel,
  bridgeModule.transitionMeetingChannel,
  bridgeModule.transferMeetingHostChannel,
  bridgeModule.setGroupRecordingChannel,
  bridgeModule.listMeetingParticipantsChannel,
  bridgeModule.listMeetingRosterChannel,
  bridgeModule.attendMeetingChannel,
  bridgeModule.leaveMeetingChannel,
  bridgeModule.deleteMeetingChannel,
  bridgeModule.getFinalizeOverviewChannel,
  bridgeModule.getLatestProcessingJobChannel,
  bridgeModule.requestProcessingChannel,
  bridgeModule.resumeProcessingChannel,
  bridgeModule.getMeetingResultsChannel,
  bridgeModule.getReadingLanguageChannel,
  bridgeModule.setReadingLanguageChannel,
  bridgeModule.setSummaryLanguageChannel,
  bridgeModule.listTranscriptSegmentsChannel,
  bridgeModule.listTasksChannel,
  bridgeModule.createTaskChannel,
  bridgeModule.updateTaskChannel,
  bridgeModule.listTaskHistoryChannel,
  bridgeModule.listReviewQueueChannel,
  bridgeModule.listApprovedItemsChannel,
  bridgeModule.listRejectedItemsChannel,
  bridgeModule.reviewItemChannel,
];

function fakeService(): AccountService &
  Record<string, ReturnType<typeof vi.fn>> {
  const result = { ok: true, value: 'done' };
  return {
    getSession: vi.fn(async () => ({ status: 'signed-out' as const })),
    signIn: vi.fn(async () => result),
    register: vi.fn(async () => result),
    getPolicies: vi.fn(async () => result),
    getAgreements: vi.fn(async () => result),
    acceptAgreements: vi.fn(async () => result),
    signOut: vi.fn(async () => result),
    listProjects: vi.fn(async () => result),
    createProject: vi.fn(async () => result),
    getProject: vi.fn(async () => result),
    getProjectSummary: vi.fn(async () => result),
    listProjectMembers: vi.fn(async () => result),
    addProjectMember: vi.fn(async () => result),
    deleteProject: vi.fn(async () => result),
    archiveProject: vi.fn(async () => result),
    reopenProject: vi.fn(async () => result),
    listArchivedProjects: vi.fn(async () => result),
    updateProjectMemberRole: vi.fn(async () => result),
    removeProjectMember: vi.fn(async () => result),
    updateProjectSettings: vi.fn(async () => result),
    listMeetings: vi.fn(async () => result),
    getMeeting: vi.fn(async () => result),
    getOwnAttendance: vi.fn(async () => result),
    getRecordingConsent: vi.fn(async () => result),
    changeRecordingConsent: vi.fn(async () => result),
    createMeeting: vi.fn(async () => result),
    transitionMeeting: vi.fn(async () => result),
    transferMeetingHost: vi.fn(async () => result),
    setGroupRecording: vi.fn(async () => result),
    listMeetingParticipants: vi.fn(async () => result),
    attendMeeting: vi.fn(async () => result),
    leaveMeeting: vi.fn(async () => result),
    deleteMeeting: vi.fn(async () => result),
    listMeetingRoster: vi.fn(async () => result),
    getFinalizeOverview: vi.fn(async () => result),
    getLatestProcessingJob: vi.fn(async () => result),
    requestProcessing: vi.fn(async () => result),
    resumeProcessing: vi.fn(async () => result),
    getMeetingResults: vi.fn(async () => result),
    setSummaryLanguage: vi.fn(async () => result),
    getReadingLanguage: vi.fn(async () => result),
    setReadingLanguage: vi.fn(async () => result),
    listTranscriptSegments: vi.fn(async () => result),
    listTasks: vi.fn(async () => result),
    createTask: vi.fn(async () => result),
    updateTask: vi.fn(async () => result),
    listTaskHistory: vi.fn(async () => result),
    listReviewQueue: vi.fn(async () => result),
    listApprovedItems: vi.fn(async () => result),
    listRejectedItems: vi.fn(async () => result),
    reviewItem: vi.fn(async () => result),
  } as never;
}

const invalid = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
};

const addMember = {
  email: 'new@example.test',
  requestId: 'member-1',
} as const;
const settings = project().aiSettings;

const validMeeting = {
  title: 'مراجعة المقابلات · Weekly review',
  startsAt: '2026-12-08T09:30:00.000Z',
  requestId: 'meeting-1',
};

const validGrant = {
  decision: 'granted',
  noticeVersion: 'recording-v2',
  requestId: '8b3b2b1e-6f7a-4b8e-9a52-6f0f4c9d3e21',
};
const validWithdrawal = {
  decision: 'withdrawn',
  requestId: '8b3b2b1e-6f7a-4b8e-9a52-6f0f4c9d3e22',
};

describe('account IPC handlers', () => {
  it('covers every account channel', () => {
    expect(Object.keys(createAccountHandlers(fakeService())).sort()).toEqual(
      [...accountChannels].sort(),
    );
  });

  it('passes valid arguments to the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);

    await call(bridgeModule.signInChannel, {
      email: 'a@b.test',
      password: 'pw',
    });
    await call(bridgeModule.listMeetingsChannel, projectId, null);
    await call(bridgeModule.listProjectsChannel, 'cursor');
    await call(bridgeModule.changeRecordingConsentChannel, validGrant);
    await call(bridgeModule.changeRecordingConsentChannel, validWithdrawal);
    await call(bridgeModule.getRecordingConsentChannel);

    expect(service.signIn).toHaveBeenCalledWith({
      email: 'a@b.test',
      password: 'pw',
    });
    expect(service.listMeetings).toHaveBeenCalledWith(projectId, null);
    expect(service.listProjects).toHaveBeenCalledWith('cursor');
    expect(service.changeRecordingConsent).toHaveBeenNthCalledWith(
      1,
      validGrant,
    );
    expect(service.changeRecordingConsent).toHaveBeenNthCalledWith(
      2,
      validWithdrawal,
    );
    expect(service.getRecordingConsent).toHaveBeenCalledTimes(1);
  });

  it('passes the three agreed versions with a registration (ADR 037)', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const agreements = {
      termsVersion: 'terms-v1',
      privacyVersion: 'privacy-v1',
      recordingVersion: 'recording-v2',
    };
    const registration = {
      email: 'a@b.test',
      password: 'a long enough password',
      displayName: 'Mona',
      agreements,
    };

    await call(bridgeModule.registerChannel, registration);
    expect(service.register).toHaveBeenCalledWith(registration);

    // A registration without all three versions never reaches the API.
    const two = {
      termsVersion: agreements.termsVersion,
      privacyVersion: agreements.privacyVersion,
    };
    for (const bad of [
      { ...registration, agreements: two },
      { ...registration, agreements: { ...agreements, extra: 'x' } },
      { ...registration, agreements: { ...agreements, termsVersion: '' } },
      { ...registration, agreements: undefined },
      { email: 'a@b.test', password: 'x', displayName: 'Mona' },
    ]) {
      expect(await call(bridgeModule.registerChannel, bad)).toEqual(invalid);
    }
    expect(service.register).toHaveBeenCalledTimes(1);
  });

  it('reads the texts and answers the agreements', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const answer = {
      termsVersion: 'terms-v1',
      privacyVersion: 'privacy-v1',
      recording: { version: 'recording-v2', decision: 'declined' },
    };

    await call(bridgeModule.getPoliciesChannel);
    await call(bridgeModule.getAgreementsChannel);
    await call(bridgeModule.acceptAgreementsChannel, answer);
    expect(service.getPolicies).toHaveBeenCalledTimes(1);
    expect(service.getAgreements).toHaveBeenCalledTimes(1);
    expect(service.acceptAgreements).toHaveBeenCalledWith(answer);

    for (const bad of [
      undefined,
      {},
      {
        ...answer,
        recording: { version: 'recording-v2', decision: 'withdrawn' },
      },
      { ...answer, recording: { version: 'recording-v2' } },
      { ...answer, termsVersion: 7 },
      { ...answer, extra: true },
    ]) {
      expect(await call(bridgeModule.acceptAgreementsChannel, bad)).toEqual(
        invalid,
      );
    }
    expect(service.acceptAgreements).toHaveBeenCalledTimes(1);
  });

  it('refuses malformed arguments before they reach the API', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);

    expect(
      await call(bridgeModule.signInChannel, { email: 'a@b.test' }),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.signInChannel, {
        email: 'a@b.test',
        password: 'pw',
        token: 'injected',
      }),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.listMeetingsChannel, '../users', null),
    ).toEqual(invalid);
    expect(await call(bridgeModule.listProjectsChannel, 42)).toEqual(invalid);
    expect(await call(bridgeModule.getMeetingChannel, 'not-a-uuid')).toEqual(
      invalid,
    );
    expect(
      await call(bridgeModule.createProjectChannel, {
        name: 'P',
        requestId: 'has space',
      }),
    ).toEqual(invalid);
    expect(service.signIn).not.toHaveBeenCalled();
    expect(service.listMeetings).not.toHaveBeenCalled();
    expect(service.createProject).not.toHaveBeenCalled();
  });

  it('validates project management arguments before calling the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const invalidCalls = [
      [bridgeModule.getProjectChannel, '../projects'],
      [bridgeModule.getProjectSummaryChannel, '../projects'],
      [bridgeModule.getProjectSummaryChannel, projectId, 'extra'],
      [bridgeModule.listProjectMembersChannel, projectId, ''],
      [bridgeModule.deleteProjectChannel, 'invalid'],
      [bridgeModule.archiveProjectChannel, 'invalid'],
      [bridgeModule.archiveProjectChannel, projectId, 'extra'],
      [bridgeModule.reopenProjectChannel, 'invalid'],
      [bridgeModule.listArchivedProjectsChannel, ''],
      [bridgeModule.listArchivedProjectsChannel, null, 'extra'],
      [
        bridgeModule.addProjectMemberChannel,
        projectId,
        { ...addMember, roleKey: 'owner' },
      ],
      [
        bridgeModule.addProjectMemberChannel,
        projectId,
        { ...addMember, accessToken: 'extra' },
      ],
      [
        bridgeModule.updateProjectMemberRoleChannel,
        projectId,
        '../accounts',
        'leader',
      ],
      [bridgeModule.updateProjectMemberRoleChannel, projectId, userId, 'owner'],
      [
        bridgeModule.updateProjectSettingsChannel,
        projectId,
        { ...settings, vocabulary: Array(201).fill('x') },
      ],
      [
        bridgeModule.updateProjectSettingsChannel,
        projectId,
        { ...settings, speechLanguage: 'unsupported' },
      ],
    ] as const;
    for (const [channel, ...args] of invalidCalls) {
      expect(await call(channel, ...args)).toEqual(invalid);
    }
    expect(service.getProject).not.toHaveBeenCalled();
    expect(service.getProjectSummary).not.toHaveBeenCalled();
    expect(service.listProjectMembers).not.toHaveBeenCalled();
    expect(service.addProjectMember).not.toHaveBeenCalled();
    expect(service.updateProjectMemberRole).not.toHaveBeenCalled();
    expect(service.updateProjectSettings).not.toHaveBeenCalled();
    await call(bridgeModule.getProjectChannel, projectId);
    await call(bridgeModule.getProjectSummaryChannel, projectId);
    expect(service.getProjectSummary).toHaveBeenCalledWith(projectId);
    await call(bridgeModule.listProjectMembersChannel, projectId, 'cursor');
    await call(bridgeModule.addProjectMemberChannel, projectId, addMember);
    await call(
      bridgeModule.updateProjectMemberRoleChannel,
      projectId,
      userId,
      'leader',
    );
    await call(bridgeModule.deleteProjectChannel, projectId);
    expect(service.deleteProject).toHaveBeenCalledWith(projectId);
    await call(bridgeModule.archiveProjectChannel, projectId);
    expect(service.archiveProject).toHaveBeenCalledWith(projectId);
    await call(bridgeModule.reopenProjectChannel, projectId);
    expect(service.reopenProject).toHaveBeenCalledWith(projectId);
    await call(bridgeModule.listArchivedProjectsChannel, null);
    expect(service.listArchivedProjects).toHaveBeenCalledWith(null);
    await call(bridgeModule.updateProjectSettingsChannel, projectId, settings);
    expect(service.getProject).toHaveBeenCalledWith(projectId);
    expect(service.listProjectMembers).toHaveBeenCalledWith(
      projectId,
      'cursor',
    );
    expect(service.addProjectMember).toHaveBeenCalledWith(projectId, addMember);
    expect(service.updateProjectMemberRole).toHaveBeenCalledWith(
      projectId,
      userId,
      'leader',
    );
    expect(service.updateProjectSettings).toHaveBeenCalledWith(
      projectId,
      settings,
    );
  });

  it('validates meeting scheduling, start, end and attendance before calling the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const invalidCalls = [
      [bridgeModule.createMeetingChannel, '../projects', validMeeting],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, extra: 1 },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, title: '' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, title: ' padded ' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, title: 'a\u0007b' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, title: '\ud800' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, title: 'x'.repeat(401) },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, startsAt: '2026-12-08T09:30:00Z' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, startsAt: '2026-02-30T09:30:00.000Z' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, startsAt: '2026-12-08T09:30:00.000+02:00' },
      ],
      [
        bridgeModule.createMeetingChannel,
        projectId,
        { ...validMeeting, requestId: 'has space' },
      ],
      [bridgeModule.transitionMeetingChannel, meetingId, 'scheduled'],
      [bridgeModule.transitionMeetingChannel, meetingId, 'IN_PROGRESS'],
      [bridgeModule.transitionMeetingChannel, '../meetings', 'ended'],
      [bridgeModule.attendMeetingChannel, meetingId, 'webex'],
      [bridgeModule.attendMeetingChannel, meetingId, null],
      [bridgeModule.attendMeetingChannel, 'not-a-uuid', 'zoom'],
      [bridgeModule.leaveMeetingChannel, 'not-a-uuid'],
      [bridgeModule.leaveMeetingChannel],
      [bridgeModule.leaveMeetingChannel, meetingId, 'extra'],
      [bridgeModule.deleteMeetingChannel, '../meetings'],
      [bridgeModule.deleteMeetingChannel],
      [bridgeModule.deleteMeetingChannel, meetingId, 'extra'],
      [bridgeModule.listMeetingRosterChannel, 'not-a-uuid', null],
      [bridgeModule.listMeetingRosterChannel, meetingId, 'x'.repeat(513)],
      [bridgeModule.listMeetingRosterChannel, meetingId, 7],
    ] as const;
    for (const [channel, ...args] of invalidCalls) {
      expect(await call(channel, ...args)).toEqual(invalid);
    }
    expect(service.createMeeting).not.toHaveBeenCalled();
    expect(service.transitionMeeting).not.toHaveBeenCalled();
    expect(service.attendMeeting).not.toHaveBeenCalled();
    expect(service.leaveMeeting).not.toHaveBeenCalled();
    expect(service.deleteMeeting).not.toHaveBeenCalled();
    expect(service.listMeetingRoster).not.toHaveBeenCalled();

    await call(bridgeModule.createMeetingChannel, projectId, validMeeting);
    await call(bridgeModule.transitionMeetingChannel, meetingId, 'in_progress');
    await call(bridgeModule.transitionMeetingChannel, meetingId, 'ended');
    await call(bridgeModule.attendMeetingChannel, meetingId, 'google_meet');
    expect(service.createMeeting).toHaveBeenCalledWith(projectId, validMeeting);
    expect(service.transitionMeeting).toHaveBeenNthCalledWith(
      1,
      meetingId,
      'in_progress',
    );
    expect(service.transitionMeeting).toHaveBeenNthCalledWith(
      2,
      meetingId,
      'ended',
    );
    expect(service.attendMeeting).toHaveBeenCalledWith(
      meetingId,
      'google_meet',
    );
    await call(bridgeModule.leaveMeetingChannel, meetingId);
    expect(service.leaveMeeting).toHaveBeenCalledWith(meetingId);
    await call(bridgeModule.deleteMeetingChannel, meetingId);
    expect(service.deleteMeeting).toHaveBeenCalledWith(meetingId);
    await call(bridgeModule.listMeetingRosterChannel, meetingId, 'c2');
    expect(service.listMeetingRoster).toHaveBeenCalledWith(meetingId, 'c2');
    expect(
      readCreateMeetingInput({ ...validMeeting, title: 'x'.repeat(400) }),
    ).toBeDefined();
  });

  it('validates membership removal, Host transfer, group recording and participant listing (ADR 040)', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const invalidCalls = [
      [bridgeModule.removeProjectMemberChannel, '../projects', userId],
      [bridgeModule.removeProjectMemberChannel, projectId, 'not-a-uuid'],
      [bridgeModule.removeProjectMemberChannel, projectId],
      [bridgeModule.transferMeetingHostChannel, '../meetings', userId],
      [bridgeModule.transferMeetingHostChannel, meetingId, { userId }],
      [bridgeModule.transferMeetingHostChannel, meetingId, null],
      [bridgeModule.setGroupRecordingChannel, meetingId, 'true'],
      [bridgeModule.setGroupRecordingChannel, meetingId, 1],
      [bridgeModule.setGroupRecordingChannel, 'not-a-uuid', true],
      [bridgeModule.listMeetingParticipantsChannel, '../meetings', null],
      [bridgeModule.listMeetingParticipantsChannel, meetingId, 42],
      [bridgeModule.listMeetingParticipantsChannel, meetingId, 'c'.repeat(513)],
      [bridgeModule.listMeetingParticipantsChannel, meetingId],
    ] as const;
    for (const [channel, ...args] of invalidCalls) {
      expect(await call(channel, ...args)).toEqual(invalid);
    }
    expect(service.removeProjectMember).not.toHaveBeenCalled();
    expect(service.transferMeetingHost).not.toHaveBeenCalled();
    expect(service.setGroupRecording).not.toHaveBeenCalled();
    expect(service.listMeetingParticipants).not.toHaveBeenCalled();

    await call(bridgeModule.removeProjectMemberChannel, projectId, userId);
    await call(bridgeModule.transferMeetingHostChannel, meetingId, userId);
    await call(bridgeModule.setGroupRecordingChannel, meetingId, true);
    await call(bridgeModule.setGroupRecordingChannel, meetingId, false);
    await call(bridgeModule.listMeetingParticipantsChannel, meetingId, null);
    await call(
      bridgeModule.listMeetingParticipantsChannel,
      meetingId,
      'c'.repeat(512),
    );
    expect(service.removeProjectMember).toHaveBeenCalledWith(projectId, userId);
    expect(service.transferMeetingHost).toHaveBeenCalledWith(meetingId, userId);
    expect(service.setGroupRecording).toHaveBeenNthCalledWith(
      1,
      meetingId,
      true,
    );
    expect(service.setGroupRecording).toHaveBeenNthCalledWith(
      2,
      meetingId,
      false,
    );
    expect(service.listMeetingParticipants).toHaveBeenNthCalledWith(
      1,
      meetingId,
      null,
    );
    expect(service.listMeetingParticipants).toHaveBeenNthCalledWith(
      2,
      meetingId,
      'c'.repeat(512),
    );
  });

  it('validates a grant and a withdrawal from Settings (ADR 037)', () => {
    expect(readRecordingConsentInput(validGrant)).toEqual(validGrant);
    expect(readRecordingConsentInput(validWithdrawal)).toEqual(validWithdrawal);
    // A decline is an answer only the sign-in prompt gives.
    expect(
      readRecordingConsentInput({ ...validWithdrawal, decision: 'declined' }),
    ).toBeUndefined();
    expect(
      readRecordingConsentInput({ ...validGrant, noticeVersion: '' }),
    ).toBeUndefined();
    expect(
      readRecordingConsentInput({
        ...validGrant,
        noticeVersion: 'v'.repeat(65),
      }),
    ).toBeUndefined();
    // A withdrawal carries no notice, and no time: main adds the time.
    expect(
      readRecordingConsentInput({ ...validWithdrawal, noticeVersion: 'x' }),
    ).toBeUndefined();
    expect(
      readRecordingConsentInput({
        ...validWithdrawal,
        decidedAt: '2026-12-06T11:05:01.000Z',
      }),
    ).toBeUndefined();
    const withoutKey: Record<string, unknown> = { ...validGrant };
    delete withoutKey.requestId;
    expect(readRecordingConsentInput(withoutKey)).toBeUndefined();
    expect(readRecordingConsentInput(null)).toBeUndefined();
  });

  it('refuses an invalid consent change before the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    expect(
      await (
        handlers[bridgeModule.changeRecordingConsentChannel] as IpcHandler
      )({ decision: 'granted', requestId: 'x' }),
    ).toEqual(invalid);
    expect(service.changeRecordingConsent).not.toHaveBeenCalled();
  });
});

describe('Finalize & process IPC (Task 3.21)', () => {
  const omitted = '77777777-7777-4777-8777-777777777777';
  const available = '66666666-6666-4666-8666-666666666666';
  const validRequest = {
    meetingId,
    omitParticipantIds: [omitted],
    processAvailableParticipantIds: [available],
    requestId: 'finalize-1',
  };

  it('passes a valid meeting ID and request to the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);

    await call(bridgeModule.getFinalizeOverviewChannel, meetingId);
    await call(bridgeModule.getLatestProcessingJobChannel, meetingId);
    await call(bridgeModule.requestProcessingChannel, validRequest);
    const empty = {
      ...validRequest,
      omitParticipantIds: [],
      processAvailableParticipantIds: [],
    };
    await call(bridgeModule.requestProcessingChannel, empty);

    expect(service.getFinalizeOverview).toHaveBeenCalledWith(meetingId);
    expect(service.getLatestProcessingJob).toHaveBeenCalledWith(meetingId);
    expect(service.requestProcessing).toHaveBeenNthCalledWith(1, validRequest);
    expect(service.requestProcessing).toHaveBeenNthCalledWith(2, empty);
  });

  it('refuses malformed IDs, keys and omission lists before the API', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const fifty = Array.from(
      { length: 51 },
      (_, index) =>
        `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
    );

    for (const bad of ['not-a-uuid', null, 42, `${meetingId}/x`]) {
      expect(await call(bridgeModule.getFinalizeOverviewChannel, bad)).toEqual(
        invalid,
      );
      expect(
        await call(bridgeModule.getLatestProcessingJobChannel, bad),
      ).toEqual(invalid);
    }
    for (const bad of [
      null,
      { ...validRequest, meetingId: 'x' },
      { ...validRequest, requestId: '' },
      { ...validRequest, requestId: 'has space' },
      { ...validRequest, omitParticipantIds: 'all' },
      { ...validRequest, omitParticipantIds: ['x'] },
      { ...validRequest, omitParticipantIds: [omitted, omitted.toUpperCase()] },
      { ...validRequest, omitParticipantIds: fifty },
      // FIX-04: the second list follows the same rules, and nobody is in both.
      { ...validRequest, processAvailableParticipantIds: 'all' },
      { ...validRequest, processAvailableParticipantIds: ['x'] },
      { ...validRequest, processAvailableParticipantIds: fifty },
      {
        ...validRequest,
        processAvailableParticipantIds: [available, available.toUpperCase()],
      },
      {
        ...validRequest,
        processAvailableParticipantIds: [omitted.toUpperCase()],
      },
      { meetingId, omitParticipantIds: [], requestId: 'finalize-1' },
      { ...validRequest, extra: true },
      { meetingId, requestId: 'finalize-1' },
    ]) {
      expect(await call(bridgeModule.requestProcessingChannel, bad)).toEqual(
        invalid,
      );
    }
    expect(service.getFinalizeOverview).not.toHaveBeenCalled();
    expect(service.getLatestProcessingJob).not.toHaveBeenCalled();
    expect(service.requestProcessing).not.toHaveBeenCalled();
  });

  it('passes a valid retry and refuses anything else (ADR 033)', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const resume = handlers[bridgeModule.resumeProcessingChannel] as IpcHandler;
    const valid = { meetingId, jobId: omitted, requestId: 'retry-1' };
    await resume(valid);
    expect(service.resumeProcessing).toHaveBeenCalledWith(valid);
    for (const bad of [
      null,
      { ...valid, meetingId: 'x' },
      { ...valid, jobId: '../x' },
      { ...valid, requestId: 'has space' },
      { ...valid, mode: 'from_start' },
      { meetingId, jobId: omitted },
    ])
      expect(await resume(bad)).toEqual(invalid);
    expect(service.resumeProcessing).toHaveBeenCalledTimes(1);
  });

  it('accepts exactly 50 distinct omissions and copies the list', () => {
    const ids = Array.from(
      { length: 50 },
      (_, index) =>
        `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
    );
    const input = readRequestProcessingInput({
      meetingId,
      omitParticipantIds: ids,
      processAvailableParticipantIds: [],
      requestId: 'finalize-1',
    });
    expect(input?.omitParticipantIds).toEqual(ids);
    expect(input?.omitParticipantIds).not.toBe(ids);
    const both = readRequestProcessingInput({
      meetingId,
      omitParticipantIds: [],
      processAvailableParticipantIds: ids,
      requestId: 'finalize-1',
    });
    expect(both?.processAvailableParticipantIds).toEqual(ids);
    expect(both?.processAvailableParticipantIds).not.toBe(ids);
  });
});

describe('meeting results IPC', () => {
  const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('passes a valid meeting ID and transcript page request to the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);

    await call(bridgeModule.getMeetingResultsChannel, meetingId);
    await call(bridgeModule.listTranscriptSegmentsChannel, {
      meetingId,
      jobId,
      cursor: 'opaque/cursor',
    });

    expect(service.getMeetingResults).toHaveBeenCalledWith(meetingId);
    expect(service.listTranscriptSegments).toHaveBeenCalledWith({
      meetingId,
      jobId,
      cursor: 'opaque/cursor',
    });
  });

  it('passes only an Arabic or English summary language to the service (ADR 041)', async () => {
    const service = fakeService();
    const handler = createAccountHandlers(service)[
      bridgeModule.setSummaryLanguageChannel
    ] as IpcHandler;
    for (const bad of [
      null,
      { meetingId, jobId },
      { meetingId, jobId, language: 'fr' },
      { meetingId, jobId: '../x', language: 'ar' },
      { meetingId: 'x', jobId, language: 'ar' },
      { meetingId, jobId, language: 'ar', extra: true },
    ])
      expect(await handler(bad)).toEqual(invalid);
    expect(service.setSummaryLanguage).not.toHaveBeenCalled();
    await handler({ meetingId, jobId, language: 'ar' });
    expect(service.setSummaryLanguage).toHaveBeenCalledWith({
      meetingId,
      jobId,
      language: 'ar',
    });
  });

  it('passes only Arabic or English as the reading language (ADR 041)', async () => {
    const service = fakeService();
    const handler = createAccountHandlers(service)[
      bridgeModule.setReadingLanguageChannel
    ] as IpcHandler;
    for (const bad of [null, undefined, 'fr', '', { language: 'ar' }, ['ar']])
      expect(await handler(bad)).toEqual(invalid);
    expect(service.setReadingLanguage).not.toHaveBeenCalled();
    await handler('ar');
    expect(service.setReadingLanguage).toHaveBeenCalledWith('ar');
  });

  it('refuses malformed meeting IDs, job IDs and cursors before the API', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);

    for (const bad of ['not-a-uuid', null, 42, `${meetingId}/x`])
      expect(await call(bridgeModule.getMeetingResultsChannel, bad)).toEqual(
        invalid,
      );
    for (const bad of [
      null,
      { meetingId, jobId },
      { jobId, cursor: 'c' },
      { meetingId: 'x', jobId, cursor: 'c' },
      { meetingId, jobId: '../x', cursor: 'c' },
      { meetingId, jobId, cursor: '' },
      { meetingId, jobId, cursor: null },
      { meetingId, jobId, cursor: 'c'.repeat(4097) },
      { meetingId, jobId, cursor: 'c', extra: true },
    ])
      expect(
        await call(bridgeModule.listTranscriptSegmentsChannel, bad),
      ).toEqual(invalid);
    expect(service.getMeetingResults).not.toHaveBeenCalled();
    expect(service.listTranscriptSegments).not.toHaveBeenCalled();
    const longest = { meetingId, jobId, cursor: 'c'.repeat(4096) };
    expect(readTranscriptPageInput(longest)).toEqual(longest);
  });
});

describe('task IPC (FR-016, FR-030)', () => {
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const due = '2026-12-24T21:59:59.999Z';

  it('passes valid task requests to the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const list = { mine: true, includeCancelled: false, cursor: null };
    const create = {
      title: 'مراجعة the survey',
      description: 'Line one\nline two',
      assigneeId: userId,
      dueAt: due,
      priority: 'high',
      requestId: 'task-1',
    };
    const change = {
      expectedRevision: 2,
      status: 'blocked',
      note: 'Waiting for the lab.',
      requestId: 'task-2',
    };

    await call(bridgeModule.listTasksChannel, projectId, list);
    await call(bridgeModule.createTaskChannel, projectId, create);
    await call(bridgeModule.createTaskChannel, projectId, {
      title: 'Only a title',
      requestId: 'task-3',
    });
    await call(bridgeModule.updateTaskChannel, taskId, change);
    await call(bridgeModule.updateTaskChannel, taskId, {
      expectedRevision: 1,
      assigneeId: null,
      dueAt: null,
      priority: null,
      description: null,
      requestId: 'task-4',
    });
    await call(bridgeModule.listTaskHistoryChannel, taskId, 'opaque');

    expect(service.listTasks).toHaveBeenCalledWith(projectId, list);
    expect(service.createTask).toHaveBeenNthCalledWith(1, projectId, create);
    expect(service.createTask).toHaveBeenNthCalledWith(2, projectId, {
      title: 'Only a title',
      requestId: 'task-3',
    });
    expect(service.updateTask).toHaveBeenNthCalledWith(1, taskId, change);
    expect(service.updateTask).toHaveBeenNthCalledWith(2, taskId, {
      expectedRevision: 1,
      assigneeId: null,
      dueAt: null,
      priority: null,
      description: null,
      requestId: 'task-4',
    });
    expect(service.listTaskHistory).toHaveBeenCalledWith(taskId, 'opaque');
  });

  it('refuses task requests the API would refuse, before the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const key = { requestId: 'task-1' };

    for (const bad of [
      null,
      { mine: 'true', includeCancelled: false, cursor: null },
      { mine: true, includeCancelled: false },
      { mine: true, includeCancelled: false, cursor: '' },
      { mine: true, includeCancelled: false, cursor: null, extra: 1 },
    ])
      expect(await call(bridgeModule.listTasksChannel, projectId, bad)).toEqual(
        invalid,
      );
    expect(
      await call(bridgeModule.listTasksChannel, 'x', {
        mine: false,
        includeCancelled: false,
        cursor: null,
      }),
    ).toEqual(invalid);

    for (const bad of [
      { ...key },
      { ...key, title: '' },
      { ...key, title: ' padded ' },
      { ...key, title: 'Two\nlines' },
      { ...key, title: 'x'.repeat(201) },
      { ...key, title: 'Bell\u0007' },
      { ...key, title: 'A', description: 'x'.repeat(4001) },
      { ...key, title: 'A', assigneeId: 'not-a-uuid' },
      { ...key, title: 'A', dueAt: '2026-12-24' },
      { ...key, title: 'A', priority: 'urgent' },
      { ...key, title: 'A', sourceItemId: taskId },
      { title: 'A', requestId: '' },
    ])
      expect(
        await call(bridgeModule.createTaskChannel, projectId, bad),
      ).toEqual(invalid);

    for (const bad of [
      { ...key, status: 'done' },
      { ...key, expectedRevision: 0, status: 'done' },
      { ...key, expectedRevision: 1.5, status: 'done' },
      { ...key, expectedRevision: 1 },
      { ...key, expectedRevision: 1, note: 'Only a note' },
      { ...key, expectedRevision: 1, status: 'archived' },
      { ...key, expectedRevision: 1, status: 'done', note: 'x'.repeat(1001) },
      { ...key, expectedRevision: 1, title: 'Two\nlines' },
      { ...key, expectedRevision: 1, status: 'done', overdue: true },
      { expectedRevision: 1, status: 'done' },
    ])
      expect(await call(bridgeModule.updateTaskChannel, taskId, bad)).toEqual(
        invalid,
      );
    expect(
      await call(bridgeModule.updateTaskChannel, '../x', {
        ...key,
        expectedRevision: 1,
        status: 'done',
      }),
    ).toEqual(invalid);
    expect(await call(bridgeModule.listTaskHistoryChannel, taskId, '')).toEqual(
      invalid,
    );
    expect(await call(bridgeModule.listTaskHistoryChannel, taskId)).toEqual(
      invalid,
    );

    expect(service.listTasks).not.toHaveBeenCalled();
    expect(service.createTask).not.toHaveBeenCalled();
    expect(service.updateTask).not.toHaveBeenCalled();
    expect(service.listTaskHistory).not.toHaveBeenCalled();
    expect(readCreateTaskInput({ ...key, title: 'x'.repeat(200) })).toEqual({
      ...key,
      title: 'x'.repeat(200),
    });
    expect(
      readUpdateTaskInput({ ...key, expectedRevision: 3, status: 'done' }),
    ).toEqual({ ...key, expectedRevision: 3, status: 'done' });
  });
});

describe('Insights IPC (FR-015, FR-017)', () => {
  it('passes the approved types and the rejected cursor, and refuses anything else', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const approved = { types: ['decision', 'question'], cursor: null };
    await call(bridgeModule.listApprovedItemsChannel, projectId, approved);
    await call(bridgeModule.listRejectedItemsChannel, projectId, 'opaque');
    expect(service.listApprovedItems).toHaveBeenCalledWith(projectId, approved);
    expect(service.listRejectedItems).toHaveBeenCalledWith(projectId, 'opaque');

    const invalid = {
      ok: false,
      error: { kind: 'invalid-input', message: expect.any(String) },
    };
    for (const input of [
      undefined,
      { types: [], cursor: null },
      { types: ['gossip'], cursor: null },
      { types: ['decision', 'decision'], cursor: null },
      { types: 'decision', cursor: null },
      { types: ['decision'] },
      { types: ['decision'], cursor: '' },
      { types: ['decision'], cursor: null, extra: true },
    ])
      expect(
        await call(bridgeModule.listApprovedItemsChannel, projectId, input),
      ).toEqual(invalid);
    expect(
      await call(bridgeModule.listApprovedItemsChannel, 'x', approved),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.listRejectedItemsChannel, 'x', null),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.listRejectedItemsChannel, projectId, 5),
    ).toEqual(invalid);
    expect(service.listApprovedItems).toHaveBeenCalledTimes(1);
    expect(service.listRejectedItems).toHaveBeenCalledTimes(1);
  });
});

describe('review IPC (FR-015)', () => {
  const itemId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const lineId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const key = { requestId: 'review-1', expectedRevision: 2 };

  it('passes the queue read and each review action to the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const edit = {
      ...key,
      action: 'edit',
      title: 'مراجعة the survey',
      details: {
        assigneeId: userId,
        dueAt: '2026-12-24T21:59:59.999Z',
        priority: 'high',
        description: null,
        ownerMention: 'Sara',
        deadline: '2026-12-24',
        confidence: 0.8,
        checkFlags: ['owner'],
      },
      evidenceSegmentIds: [lineId],
    };
    const valid = [
      edit,
      { ...edit, evidenceSegmentIds: [] },
      { ...key, action: 'edit', title: 'A decision', details: {} },
      { ...key, action: 'approve' },
      { ...key, action: 'approve', duplicate: 'link', reason: 'Same task.' },
      { ...key, action: 'approve', duplicate: 'separate' },
      { ...key, action: 'approve', taskStatus: 'apply' },
      { ...key, action: 'approve', taskStatus: 'keep' },
      { ...key, action: 'approve', dueAt: '2026-12-26T21:59:59.999Z' },
      { ...key, action: 'reject', reason: 'Not discussed.' },
      { ...key, action: 'reject' },
    ];

    await call(bridgeModule.listReviewQueueChannel, projectId, null);
    await call(bridgeModule.listReviewQueueChannel, projectId, 'opaque');
    for (const input of valid)
      await call(bridgeModule.reviewItemChannel, itemId, input);

    expect(service.listReviewQueue).toHaveBeenNthCalledWith(1, projectId, null);
    expect(service.listReviewQueue).toHaveBeenNthCalledWith(
      2,
      projectId,
      'opaque',
    );
    valid.forEach((input, index) =>
      expect(service.reviewItem).toHaveBeenNthCalledWith(
        index + 1,
        itemId,
        input,
      ),
    );
  });

  it('refuses review requests the API would refuse, before the service', async () => {
    const service = fakeService();
    const handlers = createAccountHandlers(service);
    const call = (channel: string, ...args: unknown[]) =>
      (handlers[channel] as IpcHandler)(...args);
    const edit = { ...key, action: 'edit', title: 'A task', details: {} };
    const deep: Record<string, unknown> = {};
    let level = deep;
    for (let depth = 0; depth < 20; depth += 1) {
      const next: Record<string, unknown> = {};
      level.next = next;
      level = next;
    }

    for (const bad of [
      null,
      { ...key, action: 'archive' },
      { ...key, action: 'approve', duplicate: 'merge' },
      { ...key, action: 'approve', taskStatus: 'done' },
      { ...key, action: 'reject', taskStatus: 'apply' },
      { ...key, action: 'approve', title: 'Extra' },
      { ...key, action: 'approve', dueAt: '2026-12-26' },
      { ...key, action: 'approve', dueAt: null },
      {
        ...key,
        action: 'approve',
        duplicate: 'link',
        dueAt: '2026-12-26T21:59:59.999Z',
      },
      { ...key, action: 'reject', dueAt: '2026-12-26T21:59:59.999Z' },
      { ...key, action: 'reject', duplicate: 'link' },
      { ...key, action: 'reject', reason: '' },
      { ...key, action: 'reject', reason: ' padded ' },
      { ...key, action: 'reject', reason: 'x'.repeat(1001) },
      { action: 'reject', requestId: 'review-1' },
      { ...key, expectedRevision: 0, action: 'reject' },
      { ...key, requestId: '', action: 'reject' },
      { ...edit, title: '' },
      { ...edit, title: 'Two\nlines' },
      { ...edit, title: 'x'.repeat(501) },
      { ...edit, title: 'Bell\u0007' },
      { ...edit, details: null },
      { ...edit, details: [] },
      { ...edit, details: { assigneeId: 'not-a-uuid' } },
      { ...edit, details: { dueAt: '2026-12-24' } },
      { ...edit, details: { priority: 'urgent' } },
      { ...edit, details: { description: ' ' } },
      { ...edit, details: { score: Number.NaN } },
      { ...edit, details: { note: 'x'.repeat(17_000) } },
      { ...edit, details: deep },
      { ...edit, evidenceSegmentIds: ['not-a-uuid'] },
      { ...edit, evidenceSegmentIds: [lineId, lineId.toUpperCase()] },
      {
        ...edit,
        evidenceSegmentIds: Array.from(
          { length: 51 },
          (_, index) =>
            `ffffffff-ffff-4fff-8fff-${String(index).padStart(12, '0')}`,
        ),
      },
      { ...edit, extra: true },
    ])
      expect(await call(bridgeModule.reviewItemChannel, itemId, bad)).toEqual(
        invalid,
      );
    expect(
      await call(bridgeModule.reviewItemChannel, '../x', {
        ...key,
        action: 'reject',
      }),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.reviewItemChannel, itemId, edit, 'extra'),
    ).toEqual(invalid);
    expect(
      await call(bridgeModule.listReviewQueueChannel, projectId, ''),
    ).toEqual(invalid);
    expect(await call(bridgeModule.listReviewQueueChannel, 'x', null)).toEqual(
      invalid,
    );
    expect(await call(bridgeModule.listReviewQueueChannel, projectId)).toEqual(
      invalid,
    );
    expect(service.listReviewQueue).not.toHaveBeenCalled();
    expect(service.reviewItem).not.toHaveBeenCalled();
    expect(
      readReviewItemInput({ ...edit, title: 'x'.repeat(500) }),
    ).toMatchObject({ title: 'x'.repeat(500) });
  });
});

describe('registerTrustedHandlers', () => {
  const rendererUrl = 'file:///C:/TraceMate/out/renderer/index.html';
  type Frame = { url: string };
  type FakeEvent = { senderFrame: Frame; sender: { mainFrame: Frame } };

  function setup() {
    const listeners = new Map<
      string,
      (event: FakeEvent, ...args: unknown[]) => unknown
    >();
    const handler = vi.fn(async (...args: unknown[]) => args);
    registerTrustedHandlers<FakeEvent>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      { [bridgeModule.getSessionChannel]: handler },
      (event, action) => {
        if (
          !isTrustedIpcSender(
            event.senderFrame as never,
            event.sender.mainFrame as never,
            rendererUrl,
          )
        ) {
          throw new Error(`This renderer cannot ${action}.`);
        }
      },
    );
    return { listener: listeners.get(bridgeModule.getSessionChannel), handler };
  }

  it('runs the handler for the app renderer main frame', async () => {
    const { listener, handler } = setup();
    const frame = { url: rendererUrl };
    await expect(
      listener?.({ senderFrame: frame, sender: { mainFrame: frame } }, 'x'),
    ).resolves.toEqual(['x']);
    expect(handler).toHaveBeenCalledWith('x');
  });

  it('refuses subframes and other origins before touching the session', () => {
    const { listener, handler } = setup();
    const main = { url: rendererUrl };
    expect(() =>
      listener?.({
        senderFrame: { url: rendererUrl },
        sender: { mainFrame: main },
      }),
    ).toThrow(/cannot use tracemate:get-session/u);
    const evil = { url: 'https://evil.example/' };
    expect(() =>
      listener?.({ senderFrame: evil, sender: { mainFrame: evil } }),
    ).toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('preload bridge', () => {
  let bridge: DesktopBridge;

  beforeEach(async () => {
    electron.exposeInMainWorld.mockClear();
    electron.invoke.mockClear();
    vi.resetModules();
    await import('../src/preload/index');
    const [name, exposed] = electron.exposeInMainWorld.mock.calls[0] ?? [];
    expect(name).toBe('traceMate');
    bridge = exposed as DesktopBridge;
  });

  it('exposes only functions, with no raw IPC access', () => {
    expect(
      Object.values(bridge).every((value) => typeof value === 'function'),
    ).toBe(true);
    expect(Object.keys(bridge)).not.toContain('invoke');
    expect(Object.keys(bridge)).not.toContain('ipcRenderer');
  });

  it('sends each account method on its own channel', async () => {
    await bridge.getSession();
    await bridge.signOut();
    await bridge.listMeetings(projectId, null);
    await bridge.getRecordingConsent();
    await bridge.getProject(projectId);
    await bridge.getProjectSummary(projectId);
    await bridge.listProjectMembers(projectId, 'cursor');
    await bridge.addProjectMember(projectId, addMember);
    await bridge.updateProjectMemberRole(projectId, userId, 'leader');
    await bridge.removeProjectMember(projectId, userId);
    await bridge.deleteProject(projectId);
    await bridge.archiveProject(projectId);
    await bridge.reopenProject(projectId);
    await bridge.listArchivedProjects(null);
    await bridge.updateProjectSettings(projectId, settings);
    await bridge.changeRecordingConsent(validWithdrawal as never);
    await bridge.createMeeting(projectId, validMeeting as never);
    await bridge.transitionMeeting(meetingId, 'ended');
    await bridge.transferMeetingHost(meetingId, userId);
    await bridge.setGroupRecording(meetingId, true);
    await bridge.listMeetingParticipants(meetingId, null);
    await bridge.listMeetingRoster(meetingId, null);
    await bridge.attendMeeting(meetingId, 'zoom');
    await bridge.leaveMeeting(meetingId);
    await bridge.deleteMeeting(meetingId);
    await bridge.getFinalizeOverview(meetingId);
    await bridge.getLatestProcessingJob(meetingId);
    await bridge.requestProcessing({
      meetingId,
      omitParticipantIds: [],
      processAvailableParticipantIds: [],
      requestId: 'finalize-1',
    });
    await bridge.resumeProcessing({
      meetingId,
      jobId: meetingId,
      requestId: 'retry-1',
    });
    await bridge.getMeetingResults(meetingId);
    await bridge.setSummaryLanguage({
      meetingId,
      jobId: meetingId,
      language: 'ar',
    });
    await bridge.getReadingLanguage();
    await bridge.setReadingLanguage('en');
    await bridge.listTranscriptSegments({
      meetingId,
      jobId: meetingId,
      cursor: 'c2',
    });

    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.getSessionChannel],
      [bridgeModule.signOutChannel],
      [bridgeModule.listMeetingsChannel, projectId, null],
      [bridgeModule.getRecordingConsentChannel],
      [bridgeModule.getProjectChannel, projectId],
      [bridgeModule.getProjectSummaryChannel, projectId],
      [bridgeModule.listProjectMembersChannel, projectId, 'cursor'],
      [bridgeModule.addProjectMemberChannel, projectId, addMember],
      [
        bridgeModule.updateProjectMemberRoleChannel,
        projectId,
        userId,
        'leader',
      ],
      [bridgeModule.removeProjectMemberChannel, projectId, userId],
      [bridgeModule.deleteProjectChannel, projectId],
      [bridgeModule.archiveProjectChannel, projectId],
      [bridgeModule.reopenProjectChannel, projectId],
      [bridgeModule.listArchivedProjectsChannel, null],
      [bridgeModule.updateProjectSettingsChannel, projectId, settings],
      [bridgeModule.changeRecordingConsentChannel, validWithdrawal],
      [bridgeModule.createMeetingChannel, projectId, validMeeting],
      [bridgeModule.transitionMeetingChannel, meetingId, 'ended'],
      [bridgeModule.transferMeetingHostChannel, meetingId, userId],
      [bridgeModule.setGroupRecordingChannel, meetingId, true],
      [bridgeModule.listMeetingParticipantsChannel, meetingId, null],
      [bridgeModule.listMeetingRosterChannel, meetingId, null],
      [bridgeModule.attendMeetingChannel, meetingId, 'zoom'],
      [bridgeModule.leaveMeetingChannel, meetingId],
      [bridgeModule.deleteMeetingChannel, meetingId],
      [bridgeModule.getFinalizeOverviewChannel, meetingId],
      [bridgeModule.getLatestProcessingJobChannel, meetingId],
      [
        bridgeModule.requestProcessingChannel,
        {
          meetingId,
          omitParticipantIds: [],
          processAvailableParticipantIds: [],
          requestId: 'finalize-1',
        },
      ],
      [
        bridgeModule.resumeProcessingChannel,
        { meetingId, jobId: meetingId, requestId: 'retry-1' },
      ],
      [bridgeModule.getMeetingResultsChannel, meetingId],
      [
        bridgeModule.setSummaryLanguageChannel,
        { meetingId, jobId: meetingId, language: 'ar' },
      ],
      [bridgeModule.getReadingLanguageChannel],
      [bridgeModule.setReadingLanguageChannel, 'en'],
      [
        bridgeModule.listTranscriptSegmentsChannel,
        { meetingId, jobId: meetingId, cursor: 'c2' },
      ],
    ]);
  });

  it('uses only channels that main handles', async () => {
    const used = new Set<string>();
    electron.invoke.mockImplementation(async (channel: unknown) => {
      used.add(String(channel));
      return null;
    });
    // Event subscriptions listen on ipcRenderer.on instead of invoking.
    const subscriptions = new Set([
      'onRecordingPolicyChanged',
      'onRecorderStateChanged',
      'onRecordingChunkSaved',
      'onMicrophoneAuthorizationLost',
      'onBrowserExtensionChanged',
      'onUploadStatusChanged',
      'onLocalRemovalsChanged',
      'onLiveStatusChanged',
      'onRealtimeSignal',
    ]);
    await Promise.all(
      Object.entries(bridge)
        .filter(([name]) => !subscriptions.has(name))
        .map(([, method]: [string, (...args: unknown[]) => unknown]) =>
          method({ meetingId, participantId: meetingId }, null),
        ),
    );
    const handled = new Set([
      ...accountChannels,
      bridgeModule.checkBackendChannel,
      bridgeModule.getMicrophoneAccessChannel,
      bridgeModule.requestMicrophoneAccessChannel,
      bridgeModule.openMicrophoneSettingsChannel,
      bridgeModule.getRecordingPolicyChannel,
      bridgeModule.getRecorderStateChannel,
      bridgeModule.startRecordingChannel,
      bridgeModule.appendRecordingAudioChannel,
      bridgeModule.stopRecordingChannel,
      bridgeModule.getInterruptedRecordingsChannel,
      bridgeModule.openRecordingFolderChannel,
      bridgeModule.enableMicrophoneChannel,
      bridgeModule.disableMicrophoneChannel,
      bridgeModule.privacyStopChannel,
      bridgeModule.recordAgainChannel,
      bridgeModule.getBrowserExtensionChannel,
      bridgeModule.copyExtensionPairingCodeChannel,
      bridgeModule.getUploadStatusChannel,
      bridgeModule.retryUploadsChannel,
      bridgeModule.networkOnlineChannel,
      bridgeModule.listLocalRemovalsChannel,
      bridgeModule.dismissLocalRemovalChannel,
      bridgeModule.watchLiveStatusChannel,
      bridgeModule.unwatchLiveStatusChannel,
      bridgeModule.reportMicrophoneReadinessChannel,
    ]);
    expect([...used].every((channel) => handled.has(channel))).toBe(true);
    expect(used.size).toBe(handled.size);
  });
});

// Type-level guard: the bridge never returns the raw session.
type NoToken<T> = 'accessToken' extends keyof T ? never : T;
const _sessionHasNoToken: NoToken<bridgeModule.SessionSummary> = {} as never;
void _sessionHasNoToken;
