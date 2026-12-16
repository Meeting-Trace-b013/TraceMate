import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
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
  disableMicrophoneChannel,
  enableMicrophoneChannel,
  microphoneAuthorizationLostChannel,
  getMicrophoneAccessChannel,
  openMicrophoneSettingsChannel,
  recorderStateChangedChannel,
  recordingChunkSavedChannel,
  requestMicrophoneAccessChannel,
  uploadStatusChangedChannel,
  liveStatusChangedChannel,
  realtimeSignalChannel,
} from '../bridge';
import {
  createAccountHandlers,
  isEntityId,
  registerTrustedHandlers,
} from './account-ipc';
import { createAccountService } from './account-service';
import { createApiTransport } from './api-client';
import { createClockSync, type ClockLogEvent } from './clock/clock-sync';
import { checkBackendHealth, resolveApiOrigin } from './backend-health';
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
import { createSystemMuteDetectors } from './mute/system-mute';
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
import { meetingEndSource } from './recorder/meeting-end';
import {
  createRecorderHandlers,
  createRendererBroadcaster,
  toRendererChunk,
} from './recorder/recorder-ipc';
import { createRecordingLibraryHandlers } from './recorder/recording-library-ipc';
import {
  createRecorderService,
  type CaptureEndReport,
  type RecorderService,
} from './recorder/recorder-service';
import { createRecordingStore } from './recorder/recording-store';
import { createUploadHandlers } from './upload/upload-ipc';
import { createLiveStatusHandlers } from './live-status/live-status-ipc';
import {
  createLiveStatusPoller,
  type LiveStatusLogEvent,
} from './live-status/live-status-poller';
import { createUploadManager } from './upload/upload-manager';
import {
  createRealtimeClient,
  type RealtimeLogEvent,
} from './realtime/realtime-client';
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
      },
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
  const authorization = createRecordingAuthorization(
    signedInAccounts,
    apiOrigin?.origin ?? null,
    (message, loss) => {
      broadcast(microphoneAuthorizationLostChannel, message);
      presence.stop();
      observeMeetingEnd(loss);
      clockSync.deactivate();
      // Capture stops now. Audio still waiting for confirmation is cut at
      // the meeting end when the server has one (FIX-03).
      void recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        meetingEndSource(loss, (meetingId, timeoutMs, signal) =>
          signedInAccounts.getOwnAttendance(meetingId, undefined, {
            timeoutMs,
            signal,
          }),
        ),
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
      suspend: (identity) => recorder.suspendAuthorization(identity),
      prepareRetry: (identity) => recorder.prepareAuthorizationRetry(identity),
      confirmed: (identity, checkBeganAt) =>
        recorder.confirmCapture(identity, checkBeganAt),
    },
  );
  const store = createRecordingStore({
    root: join(app.getPath('userData'), 'recordings'),
    platform: process.platform,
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

  const muteMode =
    process.env.TRACEMATE_RECORDER_MUTE_MODE?.trim() || 'default';
  const validMuteMode = muteMode === 'default' || muteMode === 'strict';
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
              ...browserDetectorsFor(
                authorization.conferenceApp(input.participantId),
                () =>
                  createBrowserExtensionDetector({ tracker: browserMeeting }),
              ),
            ]
          : [],
        mode: muteMode === 'strict' ? 'strict' : 'default',
      }),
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
      deliverConsent: (input) => signedInAccounts.joinMeeting(input),
    },
    transport: apiTransport,
    fallbackMuteMode: muteMode === 'strict' ? 'strict' : 'default',
    clockPending: (sessionId) => recorder.clockPending(sessionId),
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
  void store
    .initialize()
    .then(() => uploads.start())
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
    muteMode: muteMode === 'strict' ? 'strict' : 'default',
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

  // The realtime stream (ADR 038). A signal reaches the renderer, and also
  // asks the live status panel to read now instead of at its next tick.
  const realtime = createRealtimeClient({
    origin: apiOrigin,
    account: () => signedInAccounts.getUploadAccount(),
    publish: (signal) => {
      broadcast(realtimeSignalChannel, signal);
      if (
        signal.kind === 'resync' ||
        signal.topic === 'attendance' ||
        signal.topic === 'meetings'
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
        if (!input)
          return {
            ok: false,
            error: {
              kind: 'invalid-input',
              message: 'The request is invalid.',
            },
          };
        const result = await authorization.enable(input);
        const identity = result.ok
          ? authorization.currentIdentity(input.participantId)
          : null;
        if (identity) {
          presence.start(identity);
          clockSync.activate();
        }
        return result;
      },
      [disableMicrophoneChannel]: async (meetingId, participantId) => {
        const input = scope(meetingId, participantId);
        if (input && authorization.disable(input)) {
          presence.stop({ final: true });
          clockSync.deactivate();
          await recorder.stop('user');
        }
      },
      ...createAccountHandlers({
        ...signedInAccounts,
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
          try {
            const result = await signedInAccounts.signIn(input);
            // For whoever is signed in now. Nobody means nothing to connect.
            realtime.restart();
            return result;
          } finally {
            uploads.accountChanged();
          }
        },
        async register(input) {
          liveStatus.unwatch();
          realtime.stop();
          uploads.suspend();
          presence.stop();
          clockSync.deactivate();
          try {
            const result = await signedInAccounts.register(input);
            // For whoever is signed in now. Nobody means nothing to connect.
            realtime.restart();
            return result;
          } finally {
            uploads.accountChanged();
          }
        },
        async joinMeeting(input) {
          const accountId =
            uploads.currentAccountId() ??
            (await signedInAccounts.getRecordingAccount())?.userId ??
            null;
          if (input.decision !== 'granted') {
            authorization.revokeConsent(input.decision);
            // Block this meeting's uploads before the request is sent. They
            // stay blocked until the server has the decision, even offline.
            if (accountId) uploads.holdConsentChange(input, { accountId });
            await recorder.stop('authorization-lost');
          }
          let result: Awaited<ReturnType<typeof signedInAccounts.joinMeeting>>;
          try {
            result = await signedInAccounts.joinMeeting(input);
          } catch (error) {
            // The decision may not have reached the server. Keep the meeting
            // blocked and retry it.
            if (accountId && input.decision !== 'granted')
              uploads.consentDeliveryFailed(input, { accountId });
            throw error;
          }
          if (!accountId) return result;
          if (input.decision === 'granted') {
            const { consent, participant } = result.ok
              ? result.value
              : { consent: null, participant: null };
            if (consent?.decision === 'granted' && participant) {
              uploads.recordGrant(
                {
                  accountId,
                  meetingId: participant.meetingId,
                  participantId: participant.id,
                },
                consent,
              );
            }
          } else if (
            result.ok &&
            result.value.participant.consentState === input.decision
          ) {
            uploads.consentChangeDelivered(input, { accountId });
          } else if (!result.ok && result.error.kind !== 'signed-out') {
            // Any other failure leaves the hold in place. It is retried until
            // the server has the decision. A sign-out resumes at sign-in.
            uploads.consentDeliveryFailed(input, { accountId });
          } else if (result.ok) {
            // The server answered with another consent state. Retry the
            // stored decision.
            uploads.consentDeliveryFailed(input, { accountId });
          }
          return result;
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
          try {
            return await signedInAccounts.signOut();
          } finally {
            uploads.accountChanged();
          }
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
      recorder.applyOverride,
    ),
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
      // laptop, ends with one last idle report. A sign-out, quit or lost
      // authorization sends nothing more.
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
    createUploadHandlers({
      status: uploads.status,
      retryNow: uploads.retryNow,
      hintNetworkOnline() {
        uploads.hintNetworkOnline();
        clockSync.resample('network');
        realtime.nudge();
      },
    }),
    assertTrustedSender,
  );
  registerTrustedHandlers(
    ipcMain,
    createLiveStatusHandlers(liveStatus),
    assertTrustedSender,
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
    liveStatus.unwatch();
    realtime.stop();
    presence.dispose();
    clockSync.dispose();
    authorization.clear();
    void recorder
      .stop('app-quit')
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

// Reconciliation and recording writes must have one owner per profile.
if (app.requestSingleInstanceLock()) {
  void launch().catch(reportLaunchError);
} else {
  app.quit();
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
