import { contextBridge, ipcRenderer } from 'electron';
import {
  checkBackendChannel,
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
};

contextBridge.exposeInMainWorld('traceMate', bridge);
