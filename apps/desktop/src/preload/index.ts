import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  checkBackendChannel,
  createProjectChannel,
  getProjectChannel,
  getProjectSummaryChannel,
  listProjectMembersChannel,
  addProjectMemberChannel,
  deleteProjectChannel,
  archiveProjectChannel,
  reopenProjectChannel,
  listArchivedProjectsChannel,
  updateProjectMemberRoleChannel,
  updateProjectSettingsChannel,
  attendMeetingChannel,
  leaveMeetingChannel,
  deleteMeetingChannel,
  createMeetingChannel,
  transitionMeetingChannel,
  removeProjectMemberChannel,
  transferMeetingHostChannel,
  setGroupRecordingChannel,
  listMeetingParticipantsChannel,
  listMeetingRosterChannel,
  getMeetingChannel,
  getOwnAttendanceChannel,
  enableMicrophoneChannel,
  reportMicrophoneReadinessChannel,
  disableMicrophoneChannel,
  privacyStopChannel,
  recordAgainChannel,
  microphoneAuthorizationLostChannel,
  getSessionChannel,
  getRecordingConsentChannel,
  changeRecordingConsentChannel,
  getFinalizeOverviewChannel,
  getLatestProcessingJobChannel,
  requestProcessingChannel,
  resumeProcessingChannel,
  getMeetingResultsChannel,
  getReadingLanguageChannel,
  setReadingLanguageChannel,
  setSummaryLanguageChannel,
  listTranscriptSegmentsChannel,
  listTasksChannel,
  createTaskChannel,
  updateTaskChannel,
  listTaskHistoryChannel,
  listApprovedItemsChannel,
  listRejectedItemsChannel,
  listReviewQueueChannel,
  reviewItemChannel,
  listMeetingsChannel,
  listProjectsChannel,
  acceptAgreementsChannel,
  getAgreementsChannel,
  getPoliciesChannel,
  registerChannel,
  signInChannel,
  signOutChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  requestMicrophoneAccessChannel,
  getRecordingPolicyChannel,
  recordingPolicyChangedChannel,
  getRecorderStateChannel,
  startRecordingChannel,
  appendRecordingAudioChannel,
  stopRecordingChannel,
  getInterruptedRecordingsChannel,
  openRecordingFolderChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  getUploadStatusChannel,
  retryUploadsChannel,
  networkOnlineChannel,
  uploadStatusChangedChannel,
  listLocalRemovalsChannel,
  dismissLocalRemovalChannel,
  localRemovalsChangedChannel,
  watchLiveStatusChannel,
  unwatchLiveStatusChannel,
  liveStatusChangedChannel,
  realtimeSignalChannel,
  getBrowserExtensionChannel,
  copyExtensionPairingCodeChannel,
  browserExtensionChangedChannel,
  type DesktopBridge,
} from '../bridge';
import type { BrowserExtensionStatus } from '../browser-extension';
import type { LiveStatusSnapshot } from '../live-status';
import type { RealtimeSignal } from '../realtime';
import type { RecorderSnapshot, RecordingChunk } from '../recorder';
import type { RecordingPolicySnapshot } from '../recording-policy';
import type { UploadStatus } from '../upload';

/**
 * Subscribe a renderer listener to a main-to-renderer channel. The listener
 * receives only the payload, never the IPC event object.
 */
function subscribe<Payload>(
  channel: string,
  listener: (payload: Payload) => void,
): () => void {
  if (typeof listener !== 'function') {
    throw new TypeError('A listener function is required.');
  }
  const forward = (_event: IpcRendererEvent, payload: Payload) =>
    listener(payload);
  ipcRenderer.on(channel, forward);
  return () => {
    ipcRenderer.removeListener(channel, forward);
  };
}

const bridge: DesktopBridge = {
  checkBackend: () => ipcRenderer.invoke(checkBackendChannel),
  getMicrophoneAccess: () => ipcRenderer.invoke(getMicrophoneAccessChannel),
  requestMicrophoneAccess: () =>
    ipcRenderer.invoke(requestMicrophoneAccessChannel),
  openMicrophoneSettings: () =>
    ipcRenderer.invoke(openMicrophoneSettingsChannel),
  getSession: () => ipcRenderer.invoke(getSessionChannel),
  signIn: (input) => ipcRenderer.invoke(signInChannel, input),
  register: (input) => ipcRenderer.invoke(registerChannel, input),
  getPolicies: () => ipcRenderer.invoke(getPoliciesChannel),
  getAgreements: () => ipcRenderer.invoke(getAgreementsChannel),
  acceptAgreements: (input) =>
    ipcRenderer.invoke(acceptAgreementsChannel, input),
  signOut: () => ipcRenderer.invoke(signOutChannel),
  listProjects: (cursor) => ipcRenderer.invoke(listProjectsChannel, cursor),
  createProject: (input) => ipcRenderer.invoke(createProjectChannel, input),
  getProject: (projectId) => ipcRenderer.invoke(getProjectChannel, projectId),
  getProjectSummary: (projectId) =>
    ipcRenderer.invoke(getProjectSummaryChannel, projectId),
  listProjectMembers: (projectId, cursor) =>
    ipcRenderer.invoke(listProjectMembersChannel, projectId, cursor),
  addProjectMember: (projectId, input) =>
    ipcRenderer.invoke(addProjectMemberChannel, projectId, input),
  updateProjectMemberRole: (projectId, userId, roleKey) =>
    ipcRenderer.invoke(
      updateProjectMemberRoleChannel,
      projectId,
      userId,
      roleKey,
    ),
  deleteProject: (projectId) =>
    ipcRenderer.invoke(deleteProjectChannel, projectId),
  archiveProject: (projectId) =>
    ipcRenderer.invoke(archiveProjectChannel, projectId),
  reopenProject: (projectId) =>
    ipcRenderer.invoke(reopenProjectChannel, projectId),
  listArchivedProjects: (cursor) =>
    ipcRenderer.invoke(listArchivedProjectsChannel, cursor),
  updateProjectSettings: (projectId, settings) =>
    ipcRenderer.invoke(updateProjectSettingsChannel, projectId, settings),
  listMeetings: (projectId, cursor) =>
    ipcRenderer.invoke(listMeetingsChannel, projectId, cursor),
  createMeeting: (projectId, input) =>
    ipcRenderer.invoke(createMeetingChannel, projectId, input),
  transitionMeeting: (meetingId, status) =>
    ipcRenderer.invoke(transitionMeetingChannel, meetingId, status),
  removeProjectMember: (projectId, userId) =>
    ipcRenderer.invoke(removeProjectMemberChannel, projectId, userId),
  transferMeetingHost: (meetingId, userId) =>
    ipcRenderer.invoke(transferMeetingHostChannel, meetingId, userId),
  setGroupRecording: (meetingId, recording) =>
    ipcRenderer.invoke(setGroupRecordingChannel, meetingId, recording),
  listMeetingParticipants: (meetingId, cursor) =>
    ipcRenderer.invoke(listMeetingParticipantsChannel, meetingId, cursor),
  listMeetingRoster: (meetingId, cursor) =>
    ipcRenderer.invoke(listMeetingRosterChannel, meetingId, cursor),
  getMeeting: (meetingId) => ipcRenderer.invoke(getMeetingChannel, meetingId),
  getOwnAttendance: (meetingId) =>
    ipcRenderer.invoke(getOwnAttendanceChannel, meetingId),
  attendMeeting: (meetingId, conferenceApp) =>
    ipcRenderer.invoke(attendMeetingChannel, meetingId, conferenceApp),
  leaveMeeting: (meetingId) =>
    ipcRenderer.invoke(leaveMeetingChannel, meetingId),
  deleteMeeting: (meetingId) =>
    ipcRenderer.invoke(deleteMeetingChannel, meetingId),
  getRecordingConsent: () => ipcRenderer.invoke(getRecordingConsentChannel),
  changeRecordingConsent: (input) =>
    ipcRenderer.invoke(changeRecordingConsentChannel, input),
  getFinalizeOverview: (meetingId) =>
    ipcRenderer.invoke(getFinalizeOverviewChannel, meetingId),
  getLatestProcessingJob: (meetingId) =>
    ipcRenderer.invoke(getLatestProcessingJobChannel, meetingId),
  requestProcessing: (input) =>
    ipcRenderer.invoke(requestProcessingChannel, input),
  resumeProcessing: (input) =>
    ipcRenderer.invoke(resumeProcessingChannel, input),
  getMeetingResults: (meetingId) =>
    ipcRenderer.invoke(getMeetingResultsChannel, meetingId),
  setSummaryLanguage: (input) =>
    ipcRenderer.invoke(setSummaryLanguageChannel, input),
  getReadingLanguage: () => ipcRenderer.invoke(getReadingLanguageChannel),
  setReadingLanguage: (language) =>
    ipcRenderer.invoke(setReadingLanguageChannel, language),
  listTranscriptSegments: (input) =>
    ipcRenderer.invoke(listTranscriptSegmentsChannel, input),
  listTasks: (projectId, input) =>
    ipcRenderer.invoke(listTasksChannel, projectId, input),
  createTask: (projectId, input) =>
    ipcRenderer.invoke(createTaskChannel, projectId, input),
  updateTask: (taskId, input) =>
    ipcRenderer.invoke(updateTaskChannel, taskId, input),
  listTaskHistory: (taskId, cursor) =>
    ipcRenderer.invoke(listTaskHistoryChannel, taskId, cursor),
  listReviewQueue: (projectId, cursor) =>
    ipcRenderer.invoke(listReviewQueueChannel, projectId, cursor),
  reviewItem: (itemId, input) =>
    ipcRenderer.invoke(reviewItemChannel, itemId, input),
  listApprovedItems: (projectId, input) =>
    ipcRenderer.invoke(listApprovedItemsChannel, projectId, input),
  listRejectedItems: (projectId, cursor) =>
    ipcRenderer.invoke(listRejectedItemsChannel, projectId, cursor),
  getRecordingPolicy: () => ipcRenderer.invoke(getRecordingPolicyChannel),
  onRecordingPolicyChanged: (listener) => {
    if (typeof listener !== 'function') {
      throw new TypeError('A listener function is required.');
    }
    // Pass only the snapshot. The renderer never sees the IPC event object.
    const forward = (
      _event: IpcRendererEvent,
      snapshot: RecordingPolicySnapshot,
    ) => listener(snapshot);
    ipcRenderer.on(recordingPolicyChangedChannel, forward);
    return () => {
      ipcRenderer.removeListener(recordingPolicyChangedChannel, forward);
    };
  },
  reportMicrophoneReadiness: (meetingId, deviceAvailable) =>
    ipcRenderer.invoke(
      reportMicrophoneReadinessChannel,
      meetingId,
      deviceAvailable,
    ),
  enableMicrophone: (scope) =>
    ipcRenderer.invoke(
      enableMicrophoneChannel,
      scope.meetingId,
      scope.participantId,
    ),
  disableMicrophone: (scope) =>
    ipcRenderer.invoke(
      disableMicrophoneChannel,
      scope.meetingId,
      scope.participantId,
    ),
  privacyStop: (scope) =>
    ipcRenderer.invoke(
      privacyStopChannel,
      scope.meetingId,
      scope.participantId,
    ),
  recordAgain: (scope) =>
    ipcRenderer.invoke(
      recordAgainChannel,
      scope.meetingId,
      scope.participantId,
    ),
  onMicrophoneAuthorizationLost: (listener) =>
    subscribe<string>(microphoneAuthorizationLostChannel, listener),
  getRecorderState: () => ipcRenderer.invoke(getRecorderStateChannel),
  startRecording: (input) => ipcRenderer.invoke(startRecordingChannel, input),
  appendRecordingAudio: (
    sessionId,
    captureGeneration,
    samples,
    ...processedAt
  ) =>
    ipcRenderer.invoke(
      appendRecordingAudioChannel,
      sessionId,
      captureGeneration,
      samples,
      ...processedAt,
    ),
  stopRecording: (input) => ipcRenderer.invoke(stopRecordingChannel, input),
  getInterruptedRecordings: (scope) =>
    ipcRenderer.invoke(getInterruptedRecordingsChannel, scope),
  openRecordingFolder: (sessionId) =>
    ipcRenderer.invoke(openRecordingFolderChannel, sessionId),
  onRecorderStateChanged: (listener) =>
    subscribe<RecorderSnapshot>(recorderStateChangedChannel, listener),
  onRecordingChunkSaved: (listener) =>
    subscribe<RecordingChunk>(recordingChunkSavedChannel, listener),
  getUploadStatus: (scope) =>
    ipcRenderer.invoke(getUploadStatusChannel, {
      meetingId: scope.meetingId,
      participantId: scope.participantId,
    }),
  retryUploads: (scope) =>
    ipcRenderer.invoke(retryUploadsChannel, {
      meetingId: scope.meetingId,
      participantId: scope.participantId,
    }),
  reportNetworkOnline: () => ipcRenderer.invoke(networkOnlineChannel),
  onUploadStatusChanged: (listener) =>
    subscribe<UploadStatus>(uploadStatusChangedChannel, listener),
  listLocalRemovals: () => ipcRenderer.invoke(listLocalRemovalsChannel),
  dismissLocalRemoval: (meetingId) =>
    ipcRenderer.invoke(dismissLocalRemovalChannel, meetingId),
  onLocalRemovalsChanged: (listener) =>
    subscribe<null>(localRemovalsChangedChannel, listener),
  watchLiveStatus: (meetingId) =>
    ipcRenderer.invoke(watchLiveStatusChannel, meetingId),
  unwatchLiveStatus: () => ipcRenderer.invoke(unwatchLiveStatusChannel),
  onLiveStatusChanged: (listener) =>
    subscribe<LiveStatusSnapshot>(liveStatusChangedChannel, listener),
  onRealtimeSignal: (listener) =>
    subscribe<RealtimeSignal>(realtimeSignalChannel, listener),
  getBrowserExtension: () => ipcRenderer.invoke(getBrowserExtensionChannel),
  copyExtensionPairingCode: () =>
    ipcRenderer.invoke(copyExtensionPairingCodeChannel),
  onBrowserExtensionChanged: (listener) =>
    subscribe<BrowserExtensionStatus>(browserExtensionChangedChannel, listener),
};

contextBridge.exposeInMainWorld('traceMate', bridge);
