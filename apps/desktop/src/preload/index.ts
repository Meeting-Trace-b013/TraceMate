import { contextBridge, ipcRenderer } from 'electron';
import { checkBackendChannel, type DesktopBridge } from '../bridge';

const bridge: DesktopBridge = {
  checkBackend: () => ipcRenderer.invoke(checkBackendChannel),
};

contextBridge.exposeInMainWorld('traceMate', bridge);
