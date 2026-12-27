import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  safeStorage,
  session,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from 'electron';
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  checkBackendChannel,
  microphoneAuthorizationLostChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  requestMicrophoneAccessChannel,
  uploadStatusChangedChannel,
  localRemovalsChangedChannel,
  liveStatusChangedChannel,
  realtimeSignalChannel,
} from '../bridge';
import { createAccountHandlers, registerTrustedHandlers } from './account-ipc';
import { createAccountService } from './account-service';
import { createApiTransport } from './api-client';
import { createClockSync, type ClockLogEvent } from './clock/clock-sync';
import { checkBackendHealth, resolveApiOrigin } from './backend-health';
import { betaMenu } from './beta-menu';
import { startBetaUpdates, updateFeed } from './beta-updates';
import { buildProfile } from './build-profile';
import { createMicrophoneAccess } from './microphone-access';
import {
  browserDetectorsFor,
  createBrowserExtensionDetector,
  createBrowserMeetingTracker,
} from './mute/browser-extension-detector';
import {
  createBrowserExtensionBroadcaster,
  createBrowserExtensionHandlers,
} from './mute/browser-extension-ipc';
import {
  createLoopbackExtensionLink,
  readExtensionLinkConfig,
  type ExtensionLinkLogEvent,
} from './mute/extension-link';
import { defaultExtensionLinkPort } from './mute/extension-protocol';
import { loadOrCreateExtensionToken } from './mute/extension-token';
import { macOSZoomDetectors } from './mute/macos-zoom-mute';
import { createSystemMuteDetectors, helperDirectory } from './mute/system-mute';
import { windowsZoomDetectors } from './mute/windows-zoom-mute';
import {
  createPolicyBroadcaster,
  createRecordingPolicyHandlers,
} from './mute/policy-ipc';
import { createRecordingPolicyController } from './mute/policy-controller';
import { createZoomAccessRequest } from './mute/zoom-access';
import {
  createPermissionCheckHandler,
  createPermissionRequestHandler,
  isTrustedIpcSender,
} from './permissions';
import {
  createPresenceReporter,
  type PresenceLogEvent,
} from './presence/presence-reporter';
import { readChunkDurationMs } from './recorder/config';
import {
  authorizationCheckIntervalMs,
  createRecordingAuthorization,
  type AuthorizationLoss,
} from './recorder/consent-gate';
import {
  createHeldRecovery,
  type HeldRecoveryReport,
} from './recorder/held-recovery';
import {
  meetingEndSource,
  userStopEndSource,
  type ReadAttendance,
} from './recorder/meeting-end';
import {
  createMicrophoneHandlers,
  createPrivacyHolds,
} from './recorder/microphone-ipc';
import {
  createRecorderHandlers,
  createRendererBroadcaster,
  toRendererChunk,
} from './recorder/recorder-ipc';
import { createRecordingLibraryHandlers } from './recorder/recording-library-ipc';
import {
  createRecorderService,
  encodeRecordingChunk,
  type CaptureEndReport,
  type RecorderService,
} from './recorder/recorder-service';
import { createRecordingStore } from './recorder/recording-store';
import { createLocalPurge } from './upload/local-purge';
import { createUploadHandlers } from './upload/upload-ipc';
import { createMicrophoneReadinessHandlers } from './microphone-readiness';
import { createLiveStatusHandlers } from './live-status/live-status-ipc';
import {
  createLiveStatusPoller,
  type LiveStatusLogEvent,
} from './live-status/live-status-poller';
import { createUploadManager } from './upload/upload-manager';
import { handleSquirrelStart } from './squirrel-startup';
import { createAppPresence } from './app-presence';
import {
  createConsentOutbox,
  type ConsentOutboxLogEvent,
} from './upload/consent-outbox';
import {
  createRealtimeClient,
  type RealtimeLogEvent,
} from './realtime/realtime-client';
import {
  canEncryptSessions,
  createHeldAudioCipher,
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
      devTools: !buildProfile.beta,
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

/** Writes a file only the current user can read, replacing it atomically. */
async function writePrivateFile(path: string, data: string): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, data, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
}

/** Presence logs carry fixed codes only: no token, report body or device text. */
function logPresence(event: PresenceLogEvent): void {
  if (event.event === 'sent') {
    if (process.env.TRACEMATE_RECORDING_DIAGNOSTICS === '1')
      console.info('[presence]', JSON.stringify(event));
  } else {
    console.warn('[presence]', JSON.stringify(event));
  }
}

/** Fixed labels, a failure kind and a count only: no IDs, tokens or text. */
function logConsentOutbox(event: ConsentOutboxLogEvent): void {
  if (event.event === 'withdrawal_pending') {
    console.warn('[recording-consent]', JSON.stringify(event));
  } else {
    console.info('[recording-consent]', JSON.stringify(event));
  }
}

/** Clock logs carry reasons, outcome classes and rounded numbers only. */
function logClockSync(event: ClockLogEvent): void {
  if (event.event === 'failed' || event.event === 'outlier') {
    console.warn('[clock-sync]', JSON.stringify(event));
  } else {
    console.info('[clock-sync]', JSON.stringify(event));
  }
}

/**
 * Meeting-end logs (FIX-03) carry fixed labels, counts, sequence numbers and
 * rounded timings only: no identifiers, origins, tokens, audio or server text.
 */
function logRecordingEnd(
  event:
    | ({ event: 'capture_ended' } & CaptureEndReport)
    | {
        event: 'meeting_end_observed';
        source: 'poll' | 'own_end';
        /** Server time now minus the server's meeting end, when measurable. */
        observationLatencyMs: number | null;
        clockUncertaintyMs: number | null;
      }
    | ({ event: 'held_audio_recovery' } & HeldRecoveryReport),
): void {
  console.info('[recording-end]', JSON.stringify(event));
}

/** Live status logs carry outcome classes and status codes only. */
function logLiveStatus(event: LiveStatusLogEvent): void {
  if (event.event === 'failed') {
    console.warn('[live-status]', JSON.stringify(event));
  } else if (process.env.TRACEMATE_RECORDING_DIAGNOSTICS === '1') {
    console.info('[live-status]', JSON.stringify(event));
  }
}

/** Realtime logs carry outcome classes and status codes only. */
function logRealtime(event: RealtimeLogEvent): void {
  if (event.event === 'disconnected') {
    console.warn('[realtime]', JSON.stringify(event));
  } else if (process.env.TRACEMATE_RECORDING_DIAGNOSTICS === '1') {
    console.info('[realtime]', JSON.stringify(event));
  }
}

/** Link diagnostics carry fixed codes only, never the token or a report. */
function logExtensionLink(event: ExtensionLinkLogEvent): void {
  if (event.event === 'failed') {
    console.warn('[extension-link] could not start:', event.code);
  } else if (process.env.TRACEMATE_EXTENSION_DIAGNOSTICS === '1') {
    console.info('[extension-link]', JSON.stringify(event));
  }
}

function reportLaunchError(error: unknown): void {
  console.error('TraceMate could not launch:', error);
  app.exit(1);
}

async function launch(): Promise<void> {
  await app.whenReady();
  loadLocalEnvironment();
  if (buildProfile.beta)
    Menu.setApplicationMenu(Menu.buildFromTemplate(betaMenu(process.platform)));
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
  const apiTransport = createApiTransport({ origin: () => apiOrigin });
  const signedInAccounts = createAccountService({
    transport: apiTransport,
    vault,
  });
  // Clock alignment with the server (Task 3.7, ADR 010). It samples while a
  // microphone lease or a recording is active, so every place below that
  // ends presence reporting also ends sampling.
  const clockSync = createClockSync({
    transport: apiTransport,
    token: async () =>
      (await signedInAccounts.getUploadAccount())?.accessToken ?? null,
    log: logClockSync,
  });
  powerMonitor.on('resume', () => clockSync.systemResumed());

  const broadcast = createRendererBroadcaster(
    () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    rendererUrl,
  );
  // Set while this desktop ends its own meeting, for the log's source only.
  let endingOwnMeeting = false;
  function observeMeetingEnd(loss: AuthorizationLoss): void {
    if (loss.reason !== 'meeting_ended') return;
    const endedAt = loss.meetingEndedAt ? Date.parse(loss.meetingEndedAt) : NaN;
    const estimate = clockSync.estimate(performance.now());
    logRecordingEnd({
      event: 'meeting_end_observed',
      source: endingOwnMeeting ? 'own_end' : 'poll',
      observationLatencyMs:
        estimate && Number.isFinite(endedAt)
          ? Math.round(estimate.serverTimeMs - endedAt)
          : null,
      clockUncertaintyMs: estimate ? Math.ceil(estimate.uncertaintyMs) : null,
    });
  }
  const readFinalAttendance: ReadAttendance = (meetingId, timeoutMs, signal) =>
    signedInAccounts.getOwnAttendance(meetingId, undefined, {
      timeoutMs,
      signal,
    });
  const userStopEnd = () =>
    userStopEndSource(authorization.recordingWindow(), readFinalAttendance);
  const authorization = createRecordingAuthorization(
    signedInAccounts,
    apiOrigin?.origin ?? null,
    (message, loss) => {
      broadcast(microphoneAuthorizationLostChannel, message);
      // After the Host's stop the meeting goes on, so the panel hears at once
      // that this laptop stopped. Any other loss the server knows or refuses.
      presence.stop({ final: loss.reason === 'group_recording_stopped' });
      observeMeetingEnd(loss);
      clockSync.deactivate();
      // Capture stops now. Audio still waiting for confirmation is cut at
      // the meeting end or the Host's stop when the server has one (FIX-03).
      void recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        meetingEndSource(loss, readFinalAttendance),
      );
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
      offline: (identity) => recorder.goOffline(identity),
      online: (identity) => recorder.goOnline(identity),
      confirmed: (identity, checkBeganAt) =>
        recorder.confirmCapture(identity, checkBeganAt),
      // A withdrawal made here that the server does not have yet stops
      // recording, although the server still shows consent (FEAT-03).
      blocked: (accountId) => consentOutbox.pending(accountId),
      noInternet: () => !net.isOnline(),
    },
  );
  const store = createRecordingStore({
    root: join(app.getPath('userData'), 'recordings'),
    platform: process.platform,
    cipher: createHeldAudioCipher(safeStorage, process.platform),
  });
  // Allow sign-in and meeting access even if recording storage is unavailable.
  // Starting a recording retries initialization and returns a storage error.
  void store.initialize().catch(() => undefined);
  // The browser extension link (Task 2.15, ADR 026). It listens on loopback
  // for the whole app run, so a recording session sees the extension's
  // current reading at once.
  const extensionConfig = readExtensionLinkConfig(process.env);
  const extensionLink = createLoopbackExtensionLink({
    port: extensionConfig.ok
      ? extensionConfig.value.port
      : defaultExtensionLinkPort,
    allowedOrigins: extensionConfig.ok
      ? extensionConfig.value.allowedOrigins
      : [],
    loadToken: () =>
      loadOrCreateExtensionToken({
        path: join(app.getPath('userData'), 'extension-link.json'),
        files: {
          read: (path) => readFile(path, 'utf8'),
          write: writePrivateFile,
        },
      }),
    log: logExtensionLink,
  });
  const browserMeeting = createBrowserMeetingTracker({ link: extensionLink });
  const broadcastExtension = createBrowserExtensionBroadcaster(
    () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    rendererUrl,
  );
  let extensionStatusKey = '';
  browserMeeting.subscribe(() => {
    const status = browserMeeting.status();
    // Heartbeats only move lastSeenAt, so they do not wake the renderer.
    const key = JSON.stringify([status.link, status.connected, status.meeting]);
    if (key === extensionStatusKey) return;
    extensionStatusKey = key;
    broadcastExtension(status);
  });
  if (extensionConfig.ok) {
    void extensionLink.start().catch(() => undefined);
  } else {
    console.warn('[extension-link]', extensionConfig.message);
  }
  app.once('will-quit', () => {
    browserMeeting.dispose();
    void extensionLink.stop();
  });
  registerTrustedHandlers(
    ipcMain,
    createBrowserExtensionHandlers({
      status: browserMeeting.status,
      pairingCode: extensionLink.pairingCode,
      clipboard,
    }),
    assertTrustedSender,
  );

  // Audio left waiting by a crash, a quit or the offline limit (ADR 024).
  const heldRecovery = createHeldRecovery({
    store,
    async owner() {
      const account = await signedInAccounts.getUploadAccount();
      return apiOrigin && account?.isCurrent()
        ? { apiOrigin: apiOrigin.origin, accountId: account.userId }
        : null;
    },
    readAttendance: readFinalAttendance,
    encode: encodeRecordingChunk,
    onRestored: (sessionId) => uploads.notifyRecordingStopped(sessionId),
    log: (report) =>
      logRecordingEnd({ event: 'held_audio_recovery', ...report }),
  });
  const zoomHelperDirectory = helperDirectory({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    mainDirectory: __dirname,
  });
  const requestZoomAccess = createZoomAccessRequest({
    platform: process.platform,
    beta: buildProfile.beta,
    isTrustedAccessibilityClient: (prompt) =>
      systemPreferences.isTrustedAccessibilityClient(prompt),
  });
  const recorder = createRecorderService({
    store,
    restoreHeld: (participantId) => heldRecovery.recover(participantId),
    authorization,
    chunkDuration: readChunkDurationMs(process.env.TRACEMATE_RECORDER_CHUNK_MS),
    createPolicy: (input) => {
      const conferenceApp = input
        ? authorization.conferenceApp(input.participantId)
        : null;
      return createRecordingPolicyController({
        detectors: input
          ? [
              ...createSystemMuteDetectors({
                platform: process.platform,
                deviceId: input.deviceId,
                appPath: app.getAppPath(),
                resourcesPath: process.resourcesPath,
                mainDirectory: __dirname,
                microphoneAllowed: () =>
                  microphoneAccess.read().status === 'granted',
              }),
              ...browserDetectorsFor(conferenceApp, () =>
                createBrowserExtensionDetector({ tracker: browserMeeting }),
              ),
              ...macOSZoomDetectors({
                platform: process.platform,
                beta: buildProfile.beta,
                developmentRenderer:
                  import.meta.env.DEV && rendererDevUrl !== undefined,
                optIn: process.env.TRACEMATE_DEV_ZOOM_AX,
                conferenceApp,
                mainDirectory: zoomHelperDirectory,
                microphoneAllowed: () =>
                  microphoneAccess.read().status === 'granted',
              }),
              ...windowsZoomDetectors({
                platform: process.platform,
                beta: buildProfile.beta,
                developmentRenderer:
                  import.meta.env.DEV && rendererDevUrl !== undefined,
                optIn: process.env.TRACEMATE_DEV_ZOOM_MSAA,
                conferenceApp,
                mainDirectory: zoomHelperDirectory,
                microphoneAllowed: () =>
                  microphoneAccess.read().status === 'granted',
              }),
            ]
          : [],
      });
    },
    onPolicyChanged: createPolicyBroadcaster(
      () => BrowserWindow.getAllWindows().map((window) => window.webContents),
      rendererUrl,
    ),
    clock: clockSync,
    // A chunk is written once a check that began after it still finds the
    // meeting live, so audio after the end never reaches a chunk (FIX-03).
    confirmBeforeWrite: true,
    onCaptureEnded: (report) =>
      logRecordingEnd({ event: 'capture_ended', ...report }),
  });

  // The upload queue (Task 3.6, ADR 027). It reads saved chunks from the
  // journal and sends them. It never calls the recorder.
  const uploads = createUploadManager({
    apiOrigin: apiOrigin?.origin ?? null,
    journal: () => store.uploadJournal(),
    accounts: {
      current: () => signedInAccounts.getUploadAccount(),
      attendance: (meetingId, signal) =>
        signedInAccounts.getOwnAttendance(meetingId, undefined, {
          timeoutMs: 5_000,
          signal,
        }),
    },
    transport: apiTransport,
    clockPending: (sessionId) => recorder.clockPending(sessionId),
    onMeetingDeleted: (scope) =>
      void localPurge.meetingDeleted(scope.meetingId),
    onStatus: (status) => broadcast(uploadStatusChangedChannel, status),
    log: (event) => {
      // IDs, sequence numbers, counts, status classes and reason codes only.
      if (
        event.event === 'uploaded' ||
        event.event === 'replayed' ||
        event.event === 'session_opened'
      ) {
        if (process.env.TRACEMATE_UPLOAD_DIAGNOSTICS === '1')
          console.info('[upload]', JSON.stringify(event));
      } else if (event.event === 'sealed') {
        // Once per session: the sealed count and gaps (FIX-03).
        console.info('[upload]', JSON.stringify(event));
      } else {
        console.warn('[upload]', JSON.stringify(event));
      }
    },
  });
  // A meeting the project Leader deleted leaves this computer too (FR-048,
  // ADR 043): its journal rows and audio go, and the person is told once.
  const localPurge = createLocalPurge({
    apiOrigin: apiOrigin?.origin ?? null,
    journal: () => store.uploadJournal(),
    account: () => signedInAccounts.getUploadAccount(),
    readMeeting: (meetingId) => signedInAccounts.getMeeting(meetingId),
    recorder,
    onChanged: () => broadcast(localRemovalsChangedChannel, null),
    log: (event) => console.warn('[local-purge]', JSON.stringify(event)),
  });
  // A withdrawal of recording consent made on this computer (ADR 037,
  // FEAT-03). It is kept until the server has it, and never waits for the
  // upload queue.
  const consentChanged = () =>
    broadcast(realtimeSignalChannel, {
      kind: 'signal',
      topic: 'consent',
      projectId: null,
      meetingId: null,
    });
  const consentOutbox = createConsentOutbox({
    apiOrigin: apiOrigin?.origin ?? null,
    journal: () => store.uploadJournal(),
    accounts: { current: () => signedInAccounts.getUploadAccount() },
    send: (change, requestId) =>
      signedInAccounts.sendRecordingConsent(change, requestId),
    onDelivered: consentChanged,
    log: logConsentOutbox,
  });
  app.once('will-quit', () => consentOutbox.dispose());
  void store
    .initialize()
    .then(() => consentOutbox.start())
    .catch(() => {
      console.warn(
        '[recording-consent]',
        JSON.stringify({ event: 'start_failed' }),
      );
    });
  void store
    .initialize()
    .then(async () => {
      await uploads.start();
      // A meeting deleted while this computer was off is found now.
      void localPurge.check(null);
      await heldRecovery.recover();
    })
    .catch(() => {
      // Reason code only. A dead queue must not be silent.
      console.warn('[upload]', JSON.stringify({ event: 'start_failed' }));
    });

  // Recorder presence for the leader (Task 3.3, ADR 028). It reads the
  // recorder and the queue and never calls either. It reports only while a
  // verified microphone lease exists, so every place that ends the lease
  // below also ends it.
  const presence = createPresenceReporter({
    transport: apiTransport,
    account: () => signedInAccounts.getUploadAccount(),
    recorder,
    uploads,
    log: logPresence,
  });
  const releaseMicrophone = () => {
    presence.stop();
    clockSync.deactivate();
    authorization.clear();
  };

  // The leader live status panel (Task 3.8, ADR 029). It reads the
  // participant list while the view is open and never touches the recorder.
  const liveStatus = createLiveStatusPoller({
    transport: apiTransport,
    account: () => signedInAccounts.getUploadAccount(),
    publish: (snapshot) => broadcast(liveStatusChangedChannel, snapshot),
    log: logLiveStatus,
  });

  // "This TraceMate is running" for the meeting panel and an emergency Host
  // takeover (FEAT-08). It follows the sign-in, as the realtime stream does.
  const appPresence = createAppPresence({
    transport: apiTransport,
    account: () => signedInAccounts.getUploadAccount(),
  });

  // The realtime stream (ADR 038). A signal reaches the renderer, and also
  // asks the live status panel to read now instead of at its next tick.
  const realtime = createRealtimeClient({
    origin: apiOrigin,
    account: () => signedInAccounts.getUploadAccount(),
    publish: (signal) => {
      broadcast(realtimeSignalChannel, signal);
      // The server can be reached again: settle audio recorded offline.
      if (signal.kind === 'resync' || signal.topic === 'meetings')
        void heldRecovery.recover();
      // A consent change made on another device or in another meeting is
      // checked now, so the microphone turns off at once (ADR 037).
      if (
        signal.kind === 'resync' ||
        signal.topic === 'consent' ||
        signal.topic === 'meetings' ||
        signal.topic === 'projects'
      )
        void authorization.refresh(undefined, 'consent_signal');
      // The meeting may have ended: close its recordings now, not at the
      // queue's next check up to a minute later.
      if (signal.kind === 'resync' || signal.topic === 'meetings')
        uploads.meetingsChanged(
          signal.kind === 'resync' ? null : signal.meetingId,
        );
      // A deletion names its meeting. Only a meeting held here is asked about.
      // A deleted project names no meeting, so every held one is (FR-050).
      if (signal.kind === 'resync' || signal.topic === 'projects')
        void localPurge.check(null);
      else if (signal.topic === 'meetings' && signal.meetingId)
        void localPurge.check(signal.meetingId);
      if (
        signal.kind === 'resync' ||
        signal.topic === 'attendance' ||
        signal.topic === 'meeting-consent' ||
        signal.topic === 'meetings' ||
        // Joining the project, a removal or a role change alters the roster.
        signal.topic === 'members'
      ) {
        liveStatus.poke();
      }
    },
    log: logRealtime,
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

  // The participant's Privacy stop per meeting (FR-040, FR-008), kept in the
  // local journal for the signed-in account on this server.
  const privacyHolds = createPrivacyHolds({
    storage: () => store.uploadJournal(),
    async owner() {
      const account = await signedInAccounts.getRecordingAccount();
      return apiOrigin && account?.isCurrent()
        ? { apiOrigin: apiOrigin.origin, accountId: account.userId }
        : null;
    },
  });

  registerTrustedHandlers(
    ipcMain,
    {
      ...createMicrophoneHandlers(
        {
          async enable(input) {
            const result = await authorization.enable(input);
            const identity = result.ok
              ? authorization.currentIdentity(input.participantId)
              : null;
            if (identity) {
              presence.start(identity);
              clockSync.activate();
              requestZoomAccess(
                authorization.conferenceApp(input.participantId),
              );
            }
            return result;
          },
          async disable(input) {
            const meetingEnd = userStopEnd();
            if (authorization.disable(input)) {
              presence.stop({ final: true });
              clockSync.deactivate();
              await recorder.stop('user', undefined, undefined, meetingEnd);
            }
          },
        },
        privacyHolds,
      ),
      ...createAccountHandlers({
        ...signedInAccounts,
        async deleteMeeting(meetingId) {
          // The Leader who deletes it needs no notice; their copy goes too,
          // even when the realtime signal reaches this computer first.
          const release = localPurge.deletingHere(meetingId);
          try {
            const result = await signedInAccounts.deleteMeeting(meetingId);
            if (result.ok || result.error.kind === 'gone')
              await localPurge.meetingDeleted(meetingId, { quiet: true });
            return result;
          } finally {
            release();
          }
        },
        async deleteProject(projectId) {
          // The Leader who deletes the project needs no notice either; every
          // recording of it on this computer goes (FR-050).
          const release = localPurge.deletingProjectHere();
          try {
            const result = await signedInAccounts.deleteProject(projectId);
            if (result.ok || result.error.kind === 'gone')
              await localPurge.check(null, { quiet: true });
            return result;
          } finally {
            release();
          }
        },
        async transitionMeeting(meetingId, status) {
          const result = await signedInAccounts.transitionMeeting(
            meetingId,
            status,
          );
          // The leader's own recorder stops at once with the server's end,
          // instead of at its next poll (FIX-03).
          if (result.ok && result.value.status === 'ended') {
            const { endedAt } = result.value;
            if (endedAt) {
              endingOwnMeeting = true;
              try {
                authorization.meetingEnded(meetingId, endedAt);
              } finally {
                endingOwnMeeting = false;
              }
            }
          }
          return result;
        },
        async signIn(input) {
          // Uploads stop before the old session is revoked, and the queue is
          // rebuilt for whoever is signed in afterwards.
          liveStatus.unwatch();
          realtime.stop();
          uploads.suspend();
          releaseMicrophone();
          await recorder.stop('signed-out');
          recorder.forgetLastSession();
          // The previous account leaves before its session is replaced.
          await appPresence.leave();
          try {
            const result = await signedInAccounts.signIn(input);
            // For whoever is signed in now. Nobody means nothing to connect.
            realtime.restart();
            appPresence.start();
            return result;
          } finally {
            uploads.accountChanged();
            consentOutbox.accountChanged();
          }
        },
        async register(input) {
          liveStatus.unwatch();
          realtime.stop();
          uploads.suspend();
          presence.stop();
          clockSync.deactivate();
          await appPresence.leave();
          try {
            const result = await signedInAccounts.register(input);
            // For whoever is signed in now. Nobody means nothing to connect.
            realtime.restart();
            appPresence.start();
            return result;
          } finally {
            uploads.accountChanged();
            consentOutbox.accountChanged();
          }
        },
        async getRecordingConsent() {
          const account = await signedInAccounts.getUploadAccount();
          const read = await signedInAccounts.getRecordingConsent();
          const withdrawalPending = account
            ? consentOutbox.pending(account.userId)
            : false;
          // Offline, a withdrawal kept here still shows as pending.
          if (!read.ok)
            return withdrawalPending
              ? { ok: true, value: { status: null, withdrawalPending } }
              : read;
          return { ok: true, value: { ...read.value, withdrawalPending } };
        },
        async changeRecordingConsent(input) {
          const account = await signedInAccounts.getUploadAccount();
          if (!account)
            return {
              ok: false,
              error: { kind: 'signed-out', message: 'Sign in again.' },
            };
          if (input.decision === 'withdrawn') {
            // The microphone turns off before the request is sent, so no
            // audio is captured after the decision, even offline. The time is
            // on the server clock when this computer knows it.
            const estimate = clockSync.estimate(performance.now());
            const decidedAt = estimate
              ? new Date(Math.floor(estimate.serverTimeMs)).toISOString()
              : null;
            authorization.revokeConsent('withdrawn');
            await recorder.stop('authorization-lost');
            presence.stop();
            clockSync.deactivate();
            const sent = await consentOutbox.withdraw(
              account.userId,
              decidedAt,
            );
            if (!sent.ok) return sent;
            const withdrawalPending = consentOutbox.pending(account.userId);
            const status =
              sent.value ??
              (withdrawalPending
                ? null
                : await signedInAccounts
                    .getRecordingConsent()
                    .then((read) => (read.ok ? read.value.status : null)));
            return { ok: true, value: { status, withdrawalPending } };
          }
          // A withdrawal still kept here goes first: the server must close
          // the earlier window before this grant opens a new one.
          if (!(await consentOutbox.flush()))
            return {
              ok: false,
              error: {
                kind: 'network',
                message:
                  'Your earlier withdrawal has not reached the server yet. Check your connection and try again.',
              },
            };
          return signedInAccounts.changeRecordingConsent(input);
        },
        async signOut() {
          liveStatus.unwatch();
          realtime.stop();
          uploads.suspend();
          releaseMicrophone();
          broadcast(
            microphoneAuthorizationLostChannel,
            'You signed out. The microphone was turned off.',
          );
          await recorder.stop('signed-out');
          recorder.forgetLastSession();
          // Removed while the session can still say so (FEAT-08).
          await appPresence.leave();
          try {
            return await signedInAccounts.signOut();
          } finally {
            uploads.accountChanged();
            consentOutbox.accountChanged();
          }
        },
      }),
    },
    assertTrustedSender,
  );

  const networkIsBack = () => {
    uploads.hintNetworkOnline();
    consentOutbox.hintNetworkOnline();
    clockSync.resample('network');
    realtime.nudge();
  };
  let online = net.isOnline();
  const monitor = setInterval(() => {
    authorization.valid();
    recorder.checkCaptureGap();
    // Whatever page is open, everything reconnects as soon as it can.
    const wasOnline = online;
    online = net.isOnline();
    if (online && !wasOnline) networkIsBack();
  }, authorizationCheckIntervalMs);
  app.once('will-quit', () => clearInterval(monitor));

  registerTrustedHandlers(
    ipcMain,
    createRecordingPolicyHandlers(recorder.policySnapshot),
    assertTrustedSender,
  );

  let previousRecorderStatus = recorder.snapshot().status;
  recorder.subscribe((snapshot) => {
    // A pause and a resume each get a fresh sample, so no interpolation runs
    // across a sleep or network change that happened while paused.
    if (previousRecorderStatus === 'recording' && snapshot.status === 'paused')
      clockSync.resample('pause');
    if (previousRecorderStatus === 'paused' && snapshot.status === 'recording')
      clockSync.resample('resume');
    previousRecorderStatus = snapshot.status;
    if (snapshot.status === 'stopping') {
      // A Stop the participant chose, or a device or storage failure on this
      // laptop, ends with one last idle report. A sign-out or quit sends
      // nothing more, and a lost authorization has already sent its own.
      presence.stop({
        final:
          snapshot.stopReason !== null &&
          snapshot.stopReason !== 'signed-out' &&
          snapshot.stopReason !== 'window-closed' &&
          snapshot.stopReason !== 'app-quit' &&
          snapshot.stopReason !== 'authorization-lost',
      });
      clockSync.deactivate();
      authorization.clear();
    }
    // The journal has closed the session, so its manifest may now be due.
    if (snapshot.status === 'idle' && snapshot.session)
      uploads.notifyRecordingStopped(snapshot.session.sessionId);
    broadcast(recorderStateChangedChannel, snapshot);
  });
  recorder.onChunkSaved((chunk) => {
    broadcast(recordingChunkSavedChannel, toRendererChunk(chunk));
    // Deferred inside the manager. The recorder never waits for the network.
    uploads.notifyChunk(chunk.sessionId);
  });
  registerTrustedHandlers(
    ipcMain,
    createUploadHandlers(
      {
        status: uploads.status,
        retryNow: uploads.retryNow,
        hintNetworkOnline: networkIsBack,
      },
      localPurge,
    ),
    assertTrustedSender,
  );
  registerTrustedHandlers(
    ipcMain,
    createLiveStatusHandlers(liveStatus),
    assertTrustedSender,
  );
  // Microphone readiness for the meeting panel (FR-039). Never opens it.
  registerTrustedHandlers(
    ipcMain,
    createMicrophoneReadinessHandlers({
      transport: apiTransport,
      account: () => signedInAccounts.getUploadAccount(),
      permission: () => microphoneAccess.read().status,
    }),
    assertTrustedSender,
  );
  registerTrustedHandlers(
    ipcMain,
    {
      ...createRecorderHandlers(
        recorder,
        async () => {
          const account = await signedInAccounts.getRecordingAccount();
          return recorder.snapshot(
            account?.isCurrent() ? account.userId : null,
          );
        },
        userStopEnd,
      ),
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
    liveStatus.unwatch();
    realtime.stop();
    presence.dispose();
    clockSync.dispose();
    authorization.clear();
    // Quitting is leaving: the report goes while the session still stands.
    const leaving = appPresence.leave();
    void recorder
      .stop('app-quit')
      .then(() => leaving)
      .then(() => {
        uploads.dispose();
        return store.close();
      })
      .catch(() => undefined)
      .finally(() => {
        sealedForQuit = true;
        app.quit();
      });
  });

  realtime.start();
  appPresence.start();
  const feed = updateFeed(buildProfile, process.platform, process.arch);
  if (feed)
    app.once(
      'will-quit',
      startBetaUpdates(autoUpdater, feed, (event) =>
        console.info('[updates]', JSON.stringify(event)),
      ),
    );
  // A closed, crashed or navigated window also ends the live status view.
  await openWindow(recorder, () => {
    liveStatus.unwatch();
    releaseMicrophone();
  });
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openWindow(recorder, releaseMicrophone).catch(reportLaunchError);
    }
  });
}

const installerStart = handleSquirrelStart({
  platform: process.platform,
  argv: process.argv,
  execPath: process.execPath,
  quit: () => app.quit(),
});
// Reconciliation and recording writes must have one owner per profile.
if (installerStart) {
  // The Windows installer only manages its shortcuts in this start.
} else if (app.requestSingleInstanceLock()) {
  void launch().catch(reportLaunchError);
} else {
  app.quit();
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
