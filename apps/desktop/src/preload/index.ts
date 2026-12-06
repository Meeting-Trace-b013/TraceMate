import { contextBridge, ipcRenderer } from 'electron';
import {
  checkBackendChannel,
  createProjectChannel,
  getConsentNoticeChannel,
  getMeetingChannel,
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
  type DesktopBridge,
} from '../bridge';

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
  getConsentNotice: (meetingId) =>
    ipcRenderer.invoke(getConsentNoticeChannel, meetingId),
  joinMeeting: (input) => ipcRenderer.invoke(joinMeetingChannel, input),
};

contextBridge.exposeInMainWorld('traceMate', bridge);
