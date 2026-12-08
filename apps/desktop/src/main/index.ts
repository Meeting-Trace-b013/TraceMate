import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  session,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from 'electron';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  checkBackendChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  requestMicrophoneAccessChannel,
} from '../bridge';
import { createAccountHandlers, registerTrustedHandlers } from './account-ipc';
import { createAccountService } from './account-service';
import { createApiTransport } from './api-client';
import { checkBackendHealth, resolveApiOrigin } from './backend-health';
import { createMicrophoneAccess } from './microphone-access';
import {
  createPolicyBroadcaster,
  createRecordingPolicyHandlers,
} from './mute/policy-ipc';
import { createRecordingPolicyController } from './mute/policy-controller';
import {
  createPermissionCheckHandler,
  createPermissionRequestHandler,
  isTrustedIpcSender,
} from './permissions';
import { createChunkStore } from './recorder/chunk-store';
import { readChunkDurationMs } from './recorder/config';
import {
  createConsentGate,
  withConsentTracking,
} from './recorder/consent-gate';
import {
  createRecorderHandlers,
  createRendererBroadcaster,
  toRendererChunk,
} from './recorder/recorder-ipc';
import {
  createRecorderService,
  type RecorderService,
} from './recorder/recorder-service';
import {
  canEncryptSessions,
  createEncryptedVault,
  createMemoryVault,
} from './session-vault';

const rendererFile = join(__dirname, '../renderer/index.html');
const developmentUrl =
  !app.isPackaged && process.env.NODE_ENV === 'development'
    ? URL.parse(process.env.ELECTRON_RENDERER_URL ?? '')
    : null;
const rendererDevUrl =
  developmentUrl?.protocol === 'http:' &&
  developmentUrl.hostname === '127.0.0.1'
    ? developmentUrl.href
    : undefined;
const rendererUrl = rendererDevUrl ?? pathToFileURL(rendererFile).href;

function loadLocalEnvironment(): void {
  if (app.isPackaged) return;

  try {
    loadEnvFile(join(__dirname, '../../../../.env'));
  } catch (error) {
    if (!(
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    )) {
      throw error;
    }
  }
}

async function openWindow(recorder: RecorderService): Promise<void> {
  const window = new BrowserWindow({
    title: 'TraceMate',
    width: 900,
    height: 640,
    minWidth: 360,
    minHeight: 440,
    show: false,
    backgroundColor: '#10151e',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // Capture lives in this renderer, so a session cannot outlive it. Stopping
  // seals the open chunk and keeps every saved one (ADR 022).
  const stopRecording = () => void recorder.stop('window-closed');
  window.on('closed', stopRecording);
  window.webContents.on('render-process-gone', stopRecording);
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) stopRecording();
  });
  window.once('ready-to-show', () => window.show());

  if (rendererDevUrl) {
    await window.loadURL(rendererDevUrl);
  } else {
    await window.loadFile(rendererFile);
  }
}

function assertTrustedSender(event: IpcMainInvokeEvent, action: string): void {
  if (
    !isTrustedIpcSender(event.senderFrame, event.sender.mainFrame, rendererUrl)
  ) {
    throw new Error(`This renderer cannot ${action}.`);
  }
}

function reportLaunchError(error: unknown): void {
  console.error('TraceMate could not launch:', error);
  app.exit(1);
}

async function launch(): Promise<void> {
  await app.whenReady();
  loadLocalEnvironment();
  const microphoneAccess = createMicrophoneAccess({
    platform: process.platform,
    preferences: systemPreferences,
    openExternal: (url) => shell.openExternal(url),
  });

  session.defaultSession.setPermissionCheckHandler(
    createPermissionCheckHandler(rendererUrl),
  );
  session.defaultSession.setPermissionRequestHandler(
    createPermissionRequestHandler({
      rendererUrl,
      ensureMicrophoneAccess: () => microphoneAccess.ensure(),
    }),
  );
  session.defaultSession.setDevicePermissionHandler(() => false);

  ipcMain.handle(checkBackendChannel, (event) => {
    assertTrustedSender(event, 'check backend health');
    return checkBackendHealth();
  });
  ipcMain.handle(getMicrophoneAccessChannel, (event) => {
    assertTrustedSender(event, 'read microphone access');
    return microphoneAccess.read();
  });
  ipcMain.handle(requestMicrophoneAccessChannel, (event) => {
    assertTrustedSender(event, 'request microphone access');
    return microphoneAccess.request();
  });
  ipcMain.handle(openMicrophoneSettingsChannel, (event) => {
    assertTrustedSender(event, 'open microphone settings');
    return microphoneAccess.openSettings();
  });

  // The bearer token stays in main. See ADR 017.
  const vault = canEncryptSessions(safeStorage, process.platform)
    ? createEncryptedVault({
        safeStorage,
        path: join(app.getPath('userData'), 'session.bin'),
        files: {
          read: (path) => readFile(path),
          write: (path, data) => writeFile(path, data, { mode: 0o600 }),
          remove: (path) => rm(path, { force: true }),
        },
      })
    : createMemoryVault();
  const signedInAccounts = createAccountService({
    transport: createApiTransport({ origin: () => resolveApiOrigin() }),
    vault,
  });

  // Recorder core (Task 2.9, ADR 022). Main starts a session only for a
  // participant whose granted consent it read from the API in this run.
  const consentGate = createConsentGate();
  const recorder = createRecorderService({
    store: createChunkStore({
      root: join(app.getPath('userData'), 'recordings'),
      platform: process.platform,
    }),
    consent: consentGate,
    currentUserId: async () => {
      const state = await signedInAccounts.getSession();
      return state.status === 'signed-in' ? state.session.user.id : null;
    },
    chunkDuration: readChunkDurationMs(process.env.TRACEMATE_RECORDER_CHUNK_MS),
  });
  const accounts = withConsentTracking(
    signedInAccounts,
    consentGate,
    async () => {
      await recorder.stop('signed-out');
    },
  );
  registerTrustedHandlers(
    ipcMain,
    createAccountHandlers(accounts),
    assertTrustedSender,
  );

  // Smart Mute policy (ADR 002, ADR 003). Consent stays pending and no
  // detector is registered until the recorder (Task 2.11) and the platform
  // detectors (Tasks 2.13 and 2.15) connect, so the decision is idle.
  const recordingPolicy = createRecordingPolicyController({
    detectors: [],
    mode: 'default',
  });
  recordingPolicy.subscribe(
    createPolicyBroadcaster(
      () => BrowserWindow.getAllWindows().map((window) => window.webContents),
      rendererUrl,
    ),
  );
  registerTrustedHandlers(
    ipcMain,
    createRecordingPolicyHandlers(() => recordingPolicy),
    assertTrustedSender,
  );
  await recordingPolicy.start();

  const broadcast = createRendererBroadcaster(
    () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    rendererUrl,
  );
  recorder.subscribe((snapshot) =>
    broadcast(recorderStateChangedChannel, snapshot),
  );
  recorder.onChunkSaved((chunk) =>
    broadcast(recordingChunkSavedChannel, toRendererChunk(chunk)),
  );
  registerTrustedHandlers(
    ipcMain,
    createRecorderHandlers(recorder),
    assertTrustedSender,
  );

  // An orderly quit waits for the open chunk to be sealed.
  let sealedForQuit = false;
  app.on('before-quit', (event) => {
    if (sealedForQuit || recorder.snapshot().status === 'idle') return;
    event.preventDefault();
    sealedForQuit = true;
    void recorder.stop('app-quit').finally(() => app.quit());
  });

  await openWindow(recorder);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openWindow(recorder).catch(reportLaunchError);
    }
  });
}

void launch().catch(reportLaunchError);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
