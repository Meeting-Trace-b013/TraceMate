import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  checkBackendChannel,
  createProjectChannel,
  getConsentNoticeChannel,
  getMeetingChannel,
  getOwnAttendanceChannel,
  enableMicrophoneChannel,
  disableMicrophoneChannel,
  microphoneAuthorizationLostChannel,
  getSessionChannel,
  joinMeetingChannel,
  listMeetingsChannel,
  listProjectsChannel,
  registerChannel,
  signInChannel,
  signOutChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  requestMicrophoneAccessChannel,
  getRecordingPolicyChannel,
  recordingIntentChannel,
  recordingPolicyChangedChannel,
  getRecorderStateChannel,
  startRecordingChannel,
  appendRecordingAudioChannel,
  stopRecordingChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  type DesktopBridge,
} from '../bridge';
import type { RecorderSnapshot, RecordingChunk } from '../recorder';
import type { RecordingPolicySnapshot } from '../recording-policy';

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
  signOut: () => ipcRenderer.invoke(signOutChannel),
  listProjects: (cursor) => ipcRenderer.invoke(listProjectsChannel, cursor),
  createProject: (input) => ipcRenderer.invoke(createProjectChannel, input),
  listMeetings: (projectId, cursor) =>
    ipcRenderer.invoke(listMeetingsChannel, projectId, cursor),
  getMeeting: (meetingId) => ipcRenderer.invoke(getMeetingChannel, meetingId),
  getOwnAttendance: (meetingId) =>
    ipcRenderer.invoke(getOwnAttendanceChannel, meetingId),
  getConsentNotice: (meetingId) =>
    ipcRenderer.invoke(getConsentNoticeChannel, meetingId),
  joinMeeting: (input) => ipcRenderer.invoke(joinMeetingChannel, input),
  getRecordingPolicy: () => ipcRenderer.invoke(getRecordingPolicyChannel),
  requestRecordingIntent: (intent) =>
    ipcRenderer.invoke(recordingIntentChannel, intent),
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
  onMicrophoneAuthorizationLost: (listener) =>
    subscribe<string>(microphoneAuthorizationLostChannel, listener),
  getRecorderState: () => ipcRenderer.invoke(getRecorderStateChannel),
  startRecording: (input) => ipcRenderer.invoke(startRecordingChannel, input),
  appendRecordingAudio: (sessionId, samples) =>
    ipcRenderer.invoke(appendRecordingAudioChannel, sessionId, samples),
  stopRecording: (input) => ipcRenderer.invoke(stopRecordingChannel, input),
  onRecorderStateChanged: (listener) =>
    subscribe<RecorderSnapshot>(recorderStateChangedChannel, listener),
  onRecordingChunkSaved: (listener) =>
    subscribe<RecordingChunk>(recordingChunkSavedChannel, listener),
};

contextBridge.exposeInMainWorld('traceMate', bridge);
