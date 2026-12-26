/**
 * One simulated laptop for the recording timeline tests (REC-01 to REC-04).
 * Everything that decides timing is the real desktop code: account service,
 * clock sync, consent gate, recorder, SQLite journal and upload queue. Only
 * the hardware is simulated: the laptop's clocks, its network and its
 * microphone.
 *
 * The microphone writes its own truth. Sample k of the room was heard at
 * `k / 16` ms on this process's monotonic clock and has the value `k mod
 * 32768`, so any stored sample says exactly when it was captured.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ConferenceApp } from '@tracemate/contracts';
import { createAccountService } from '../../src/main/account-service';
import {
  createApiTransport,
  type ApiTransport,
} from '../../src/main/api-client';
import { createClockSync } from '../../src/main/clock/clock-sync';
import type { MuteDetectorEvent } from '../../src/main/mute/detector';
import { createRecordingPolicyController } from '../../src/main/mute/policy-controller';
import { createRecordingAuthorization } from '../../src/main/recorder/consent-gate';
import {
  meetingEndSource,
  type ReadAttendance,
} from '../../src/main/recorder/meeting-end';
import {
  createRecorderService,
  encodeRecordingChunk,
} from '../../src/main/recorder/recorder-service';
import { createRecordingStore } from '../../src/main/recorder/recording-store';
import { createMemoryVault } from '../../src/main/session-vault';
import { createUploadManager } from '../../src/main/upload/upload-manager';

/** Values repeat after this many samples (2.048 s). */
export const roomCycle = 32_768;
const batchSamples = 1_600;

export function roomAudio(firstSample: number, count: number): Int16Array {
  const samples = new Int16Array(count);
  for (let index = 0; index < count; index += 1)
    samples[index] = (firstSample + index) % roomCycle;
  return samples;
}

export interface LaptopOptions {
  origin: string;
  /** The journal and the audio live here. */
  root: string;
  email: string;
  password: string;
  /** The laptop's wall clock minus the true one. */
  wallSkewMs?: number;
  /** Where this laptop's monotonic clock stands, and how fast it runs. */
  monotonicOffsetMs?: number;
  driftPpm?: number;
  /** One-way delays of every request. */
  upMs?: number;
  downMs?: number;
  /** From the recorder opening a capture to the microphone's first sample. */
  microphoneOpenMs?: number;
  /** From hearing a sample to the audio engine processing it. */
  deviceLatencyMs?: number;
  /** From the audio engine to main, for the first batch and for the rest. */
  firstDeliveryMs?: number;
  deliveryMs?: number;
}

/** One uninterrupted capture the microphone delivered. */
export interface CapturedStretch {
  sessionId: string;
  generation: number;
  firstSample: number;
  /**
   * How far off the recorder may place it, clock aside: half the time between
   * the capture's opening and the engine's first batch, at most 50 ms.
   */
  placedWithinMs: number;
  /** Samples the recorder accepted. */
  accepted: number;
}

export function createLaptop(options: LaptopOptions) {
  const {
    origin,
    wallSkewMs = 0,
    monotonicOffsetMs = 0,
    driftPpm = 0,
    microphoneOpenMs = 15,
    deviceLatencyMs = 10,
    firstDeliveryMs = 5,
    deliveryMs = 5,
  } = options;
  /** One-way delays of the link now. A test may change them. */
  const link = { upMs: options.upMs ?? 1, downMs: options.downMs ?? 1 };
  /** Paths that currently get no answer. */
  const unreachable = new Set<RegExp>();
  const monotonicNow = () =>
    monotonicOffsetMs + performance.now() * (1 + driftPpm / 1e6);
  const wallAt = (roomMs: number) =>
    performance.timeOrigin + roomMs + wallSkewMs;
  const api = createApiTransport({ origin: () => new URL(origin) });
  const transport: ApiTransport = async (request) => {
    await delay(link.upMs);
    if ([...unreachable].some((path) => path.test(request.path)))
      return { kind: 'network' };
    const response = await api(request);
    await delay(link.downMs);
    return response;
  };
  const account = createAccountService({
    transport,
    vault: createMemoryVault(),
  });
  const clock = createClockSync({
    transport,
    token: async () => (await account.getUploadAccount())?.accessToken ?? null,
    monotonicNow,
    wallNow: () => wallAt(performance.now()),
    settings: { periodicIntervalMs: 1_000, failureRetryMs: 300 },
  });
  const readAttendance: ReadAttendance = (meetingId, timeoutMs, signal) =>
    account.getOwnAttendance(meetingId, undefined, { timeoutMs, signal });
  const authorization = createRecordingAuthorization(
    account,
    origin,
    (_message, loss) => {
      clock.deactivate();
      void recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        meetingEndSource(loss, readAttendance),
      );
    },
    monotonicNow,
    undefined,
    {
      offline: (identity) => recorder.goOffline(identity),
      online: (identity) => recorder.goOnline(identity),
      confirmed: (identity, began) => recorder.confirmCapture(identity, began),
    },
  );
  const store = createRecordingStore({
    root: join(options.root, 'recordings'),
    platform: process.platform,
  });
  let hear: (event: MuteDetectorEvent) => void = () => undefined;
  /** What each stored file holds, by its checksum. */
  const audio = new Map<string, Int16Array>();
  const recorder = createRecorderService({
    store,
    authorization,
    chunkDuration: { ok: true, value: 1_000 },
    monotonicNow,
    now: () => wallAt(performance.now()),
    clock,
    confirmBeforeWrite: true,
    encode(samples) {
      const bytes = encodeRecordingChunk(samples);
      audio.set(
        createHash('sha256').update(bytes).digest('hex'),
        samples.slice(),
      );
      return bytes;
    },
    createPolicy: () =>
      createRecordingPolicyController({
        resumeSettleMs: 0,
        now: monotonicNow,
        detectors: [
          {
            id: 'script',
            kind: 'desktop-meeting-app',
            label: 'Script',
            start: async () =>
              hear({
                type: 'observation',
                state: 'unmuted',
                reason: 'Scripted.',
                observedAt: monotonicNow(),
              }),
            stop: async () => undefined,
            subscribe(listener) {
              hear = listener;
              return () => undefined;
            },
          },
        ],
      }),
  });
  /** What the server refused, as the upload queue logged it. */
  const refusals: string[] = [];
  const uploads = createUploadManager({
    apiOrigin: origin,
    journal: () => store.uploadJournal(),
    accounts: {
      current: () => account.getUploadAccount(),
      attendance: (meetingId, signal) =>
        account.getOwnAttendance(meetingId, undefined, {
          signal,
          timeoutMs: 10_000,
        }),
    },
    transport,
    clockPending: (sessionId) => recorder.clockPending(sessionId),
    log(event) {
      if (event.code) refusals.push(`${event.event} ${event.code}`);
    },
    consentRecheckMs: 200,
    backoff: {
      baseMs: 100,
      capMs: 300,
      factor: 1.5,
      maxRetryAfterMs: 1_000,
      stalledAfterAttempts: 100,
    },
  });

  // --- The microphone ------------------------------------------------------

  const stretches: CapturedStretch[] = [];
  let capturing: string | null = null;
  function capture(sessionId: string, generation: number) {
    const enabledAt = performance.now();
    const key = `${sessionId}/${generation}`;
    capturing = key;
    setTimeout(() => {
      if (capturing !== key) return;
      const firstSample = Math.ceil(performance.now() * 16);
      const stretch = {
        sessionId,
        generation,
        firstSample,
        placedWithinMs: Math.min(
          50,
          (firstSample / 16 + deviceLatencyMs - enabledAt) / 2,
        ),
        accepted: 0,
      };
      stretches.push(stretch);
      let batch = 0;
      const deliver = () => {
        if (capturing !== key) return;
        const start = firstSample + batch * batchSamples;
        // The renderer's reading of when the engine processed this sample.
        const processedAt = wallAt(start / 16 + deviceLatencyMs);
        if (
          recorder.append(
            sessionId,
            generation,
            roomAudio(start, batchSamples),
            Math.round(processedAt),
          )
        )
          stretch.accepted += batchSamples;
        batch += 1;
        schedule();
      };
      const schedule = () => {
        const readyAt =
          (firstSample + (batch + 1) * batchSamples) / 16 +
          deviceLatencyMs +
          (batch === 0 ? firstDeliveryMs : deliveryMs);
        setTimeout(deliver, Math.max(0, readyAt - performance.now()));
      };
      schedule();
    }, microphoneOpenMs);
  }
  recorder.subscribe((snapshot) => {
    if (snapshot.status !== 'recording' || !snapshot.session) {
      capturing = null;
      if (snapshot.status === 'idle' && snapshot.session)
        uploads.notifyRecordingStopped(snapshot.session.sessionId);
      return;
    }
    const { sessionId } = snapshot.session;
    const generation = snapshot.captureGeneration!;
    if (capturing !== `${sessionId}/${generation}`)
      capture(sessionId, generation);
  });
  recorder.onChunkSaved((chunk) => uploads.notifyChunk(chunk.sessionId));

  // --- The open meeting room ------------------------------------------------

  let inRoom = false;
  let room: Promise<void> = Promise.resolve();
  let lastStart = '';
  /**
   * The room starts the microphone by itself as soon as the server shows the
   * Host's recording and this account's consent (FR-040).
   */
  async function stayInRoom(meetingId: string) {
    while (inRoom) {
      const read = await account.getOwnAttendance(meetingId);
      const participant = read.ok ? read.value.participant : null;
      if (
        read.ok &&
        read.value.recordingStartedAt &&
        participant?.consentState === 'granted' &&
        recorder.snapshot().status === 'idle'
      ) {
        const scope = { meetingId, participantId: participant.id };
        const enabled = await authorization.enable(scope);
        if (enabled.ok) {
          clock.activate();
          const started = await recorder.start({
            participantId: participant.id,
            deviceId: 'default',
          });
          lastStart = started.ok ? 'ok' : started.error.message;
        }
      }
      await delay(10);
    }
  }

  return {
    recorder,
    uploads,
    clock,
    store,
    account,
    audio,
    stretches,
    unreachable,
    link,
    refusals,
    monotonicNow,
    lastStart: () => lastStart,
    async signIn() {
      const result = await account.signIn({
        email: options.email,
        password: options.password,
      });
      if (!result.ok) throw new Error(result.error.message);
      await store.initialize();
      await uploads.start();
    },
    async token() {
      return (await account.getUploadAccount())!.accessToken;
    },
    async join(meetingId: string, conferenceApp: ConferenceApp = 'teams') {
      const response = await transport({
        method: 'PUT',
        path: `/api/v1/meetings/${meetingId}/participants/me`,
        token: await this.token(),
        body: { conferenceApp },
      });
      if (response.kind !== 'ok') throw new Error('Join failed.');
      return (response.body as { id: string }).id;
    },
    enterRoom(meetingId: string) {
      inRoom = true;
      room = stayInRoom(meetingId);
    },
    mute(state: 'muted' | 'unmuted') {
      hear({
        type: 'observation',
        state,
        reason: 'Scripted.',
        observedAt: monotonicNow(),
      });
    },
    async close() {
      inRoom = false;
      await room;
      capturing = null;
      authorization.clear();
      await recorder.stop('app-quit');
      uploads.dispose();
      clock.dispose();
      await store.close();
    },
  };
}

export type Laptop = ReturnType<typeof createLaptop>;
