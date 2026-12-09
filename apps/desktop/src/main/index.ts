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
import { basename, join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  checkBackendChannel,
  disableMicrophoneChannel,
  enableMicrophoneChannel,
  microphoneAuthorizationLostChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  requestMicrophoneAccessChannel,
} from '../bridge';
import {
  createAccountHandlers,
  isEntityId,
  registerTrustedHandlers,
} from './account-ipc';
import { createAccountService } from './account-service';
import { createApiTransport } from './api-client';
import { checkBackendHealth, resolveApiOrigin } from './backend-health';
import { createMicrophoneAccess } from './microphone-access';
import { createMacOSSystemMuteDetector } from './mute/macos-system-mute';
import { createWindowsSystemMuteDetector } from './mute/windows-system-mute';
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
import { readChunkDurationMs } from './recorder/config';
import {
  authorizationCheckIntervalMs,
  createRecordingAuthorization,
} from './recorder/consent-gate';
import {
  createRecorderHandlers,
  createRendererBroadcaster,
  toRendererChunk,
} from './recorder/recorder-ipc';
import { createRecordingLibraryHandlers } from './recorder/recording-library-ipc';
import {
  createRecorderService,
  type RecorderService,
} from './recorder/recorder-service';
import { createRecordingStore } from './recorder/recording-store';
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

async function openWindow(
  recorder: RecorderService,
  closeMicrophone: () => void,
): Promise<void> {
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
  const stopRecording = () => {
    closeMicrophone();
    void recorder.stop('window-closed');
  };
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

  session.defaultSession.setDevicePermissionHandler(() => false);

  ipcMain.handle(checkBackendChannel, (event) => {
    assertTrustedSender(event, 'check backend health');
    return checkBackendHealth();
  });
  ipcMain.handle(getMicrophoneAccessChannel, (event) => {
    assertTrustedSender(event, 'read microphone access');
    return microphoneAccess.read();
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
  const apiOrigin = resolveApiOrigin();
  const signedInAccounts = createAccountService({
    transport: createApiTransport({ origin: () => apiOrigin }),
    vault,
  });

  const broadcast = createRendererBroadcaster(
    () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    rendererUrl,
  );
  const authorization = createRecordingAuthorization(
    signedInAccounts,
    apiOrigin?.origin ?? null,
    (message) => {
      broadcast(microphoneAuthorizationLostChannel, message);
      void recorder.stop('authorization-lost');
    },
    undefined,
    (event) => {
      const line = JSON.stringify({
        timestamp: new Date().toISOString(),
        ...event,
      });
      if (event.event === 'lost' || event.event === 'reconnecting') {
        console.warn('[recording-authorization]', line);
      } else if (process.env.TRACEMATE_RECORDING_DIAGNOSTICS === '1') {
        console.info('[recording-authorization]', line);
      }
    },
    {
      suspend: (identity) => recorder.suspendAuthorization(identity),
      prepareRetry: (identity) => recorder.prepareAuthorizationRetry(identity),
    },
  );
  const store = createRecordingStore({
    root: join(app.getPath('userData'), 'recordings'),
    platform: process.platform,
  });
  // Allow sign-in and meeting access even if recording storage is unavailable.
  // Starting a recording retries initialization and returns a storage error.
  void store.initialize().catch(() => undefined);
  const muteMode =
    process.env.TRACEMATE_RECORDER_MUTE_MODE?.trim() || 'default';
  const validMuteMode = muteMode === 'default' || muteMode === 'strict';
  // Executables cannot run from inside an ASAR archive. The package keeps
  // each helper unpacked beside it.
  const muteHelperPath = (name: string) =>
    basename(app.getAppPath()) === 'app.asar'
      ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'main', name)
      : join(__dirname, name);
  const microphoneAllowed = () => microphoneAccess.read().status === 'granted';
  const systemMuteDetectors = (deviceId: string) => {
    switch (process.platform) {
      case 'darwin':
        return [
          createMacOSSystemMuteDetector({
            deviceId,
            helperPath: muteHelperPath('tracemate-macos-mute'),
            microphoneAllowed,
          }),
        ];
      case 'win32':
        return [
          createWindowsSystemMuteDetector({
            deviceId,
            helperPath: muteHelperPath('tracemate-windows-mute.exe'),
            microphoneAllowed,
          }),
        ];
      default:
        return [];
    }
  };
  const recorder = createRecorderService({
    store,
    authorization,
    chunkDuration: validMuteMode
      ? readChunkDurationMs(process.env.TRACEMATE_RECORDER_CHUNK_MS)
      : {
          ok: false,
          message:
            'Set TRACEMATE_RECORDER_MUTE_MODE to default or strict to enable recording.',
        },
    createPolicy: (input) =>
      createRecordingPolicyController({
        detectors: input ? systemMuteDetectors(input.deviceId) : [],
        mode: muteMode === 'strict' ? 'strict' : 'default',
      }),
    onPolicyChanged: createPolicyBroadcaster(
      () => BrowserWindow.getAllWindows().map((window) => window.webContents),
      rendererUrl,
    ),
  });

  function canOpenMicrophone() {
    const { status } = recorder.snapshot();
    return (
      status !== 'paused' && status !== 'stopping' && authorization.valid()
    );
  }

  const checkMedia = createPermissionCheckHandler(rendererUrl);
  session.defaultSession.setPermissionCheckHandler(
    (...args) => canOpenMicrophone() && checkMedia(...args),
  );
  session.defaultSession.setPermissionRequestHandler(
    createPermissionRequestHandler({
      rendererUrl,
      ensureMicrophoneAccess: async () => {
        if (!canOpenMicrophone() || !(await authorization.refresh()).ok)
          return false;
        const allowed = await microphoneAccess.ensure();
        return allowed && canOpenMicrophone();
      },
    }),
  );
  ipcMain.handle(requestMicrophoneAccessChannel, async (event) => {
    assertTrustedSender(event, 'request microphone access');
    if (
      !canOpenMicrophone() ||
      !(await authorization.refresh()).ok ||
      !canOpenMicrophone()
    )
      return microphoneAccess.read();
    return microphoneAccess.request();
  });

  function scope(meetingId: unknown, participantId: unknown) {
    return isEntityId(meetingId) && isEntityId(participantId)
      ? { meetingId, participantId }
      : null;
  }

  registerTrustedHandlers(
    ipcMain,
    {
      [enableMicrophoneChannel]: async (meetingId, participantId) => {
        const input = scope(meetingId, participantId);
        return input
          ? authorization.enable(input)
          : {
              ok: false,
              error: {
                kind: 'invalid-input',
                message: 'The request is invalid.',
              },
            };
      },
      [disableMicrophoneChannel]: async (meetingId, participantId) => {
        const input = scope(meetingId, participantId);
        if (input && authorization.disable(input)) await recorder.stop('user');
      },
      ...createAccountHandlers({
        ...signedInAccounts,
        async signIn(input) {
          authorization.clear();
          await recorder.stop('signed-out');
          recorder.forgetLastSession();
          return signedInAccounts.signIn(input);
        },
        async joinMeeting(input) {
          if (input.decision !== 'granted') {
            authorization.revokeConsent(input.decision);
            await recorder.stop('authorization-lost');
          }
          return signedInAccounts.joinMeeting(input);
        },
        async signOut() {
          authorization.clear();
          broadcast(
            microphoneAuthorizationLostChannel,
            'You signed out. The microphone was turned off.',
          );
          await recorder.stop('signed-out');
          recorder.forgetLastSession();
          return signedInAccounts.signOut();
        },
      }),
    },
    assertTrustedSender,
  );

  const monitor = setInterval(() => {
    authorization.valid();
    recorder.checkCaptureGap();
  }, authorizationCheckIntervalMs);
  app.once('will-quit', () => clearInterval(monitor));

  registerTrustedHandlers(
    ipcMain,
    createRecordingPolicyHandlers(
      recorder.policySnapshot,
      recorder.applyIntent,
    ),
    assertTrustedSender,
  );

  recorder.subscribe((snapshot) => {
    if (snapshot.status === 'stopping') authorization.clear();
    broadcast(recorderStateChangedChannel, snapshot);
  });
  recorder.onChunkSaved((chunk) =>
    broadcast(recordingChunkSavedChannel, toRendererChunk(chunk)),
  );
  registerTrustedHandlers(
    ipcMain,
    {
      ...createRecorderHandlers(recorder, async () => {
        const account = await signedInAccounts.getRecordingAccount();
        return recorder.snapshot(account?.isCurrent() ? account.userId : null);
      }),
      ...createRecordingLibraryHandlers(
        store,
        apiOrigin?.origin ?? null,
        signedInAccounts.getRecordingAccount,
        (folder) => shell.openPath(folder),
      ),
    },
    assertTrustedSender,
  );

  // An orderly quit waits for the open chunk to be sealed.
  let quitting = false;
  let sealedForQuit = false;
  app.on('before-quit', (event) => {
    if (sealedForQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    authorization.clear();
    void recorder
      .stop('app-quit')
      .then(() => store.close())
      .catch(() => undefined)
      .finally(() => {
        sealedForQuit = true;
        app.quit();
      });
  });

  await openWindow(recorder, authorization.clear);
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openWindow(recorder, authorization.clear).catch(reportLaunchError);
    }
  });
}

// Reconciliation and recording writes must have one owner per profile.
if (app.requestSingleInstanceLock()) {
  void launch().catch(reportLaunchError);
} else {
  app.quit();
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
