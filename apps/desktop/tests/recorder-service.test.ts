import { deferred } from './fakes/deferred';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecordingStore,
  type RecordingStore,
} from '../src/main/recorder/recording-store';
import { readChunkDurationMs } from '../src/main/recorder/config';
import { createRecordingAuthorization } from '../src/main/recorder/consent-gate';
import { createAccountService } from '../src/main/account-service';
import { createApiTransport } from '../src/main/api-client';

import {
  createRecorderService,
  encodeRecordingChunk,
  type RecorderServiceOptions,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import type { RecorderSnapshot } from '../src/recorder';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createSystemMuteDetectors } from '../src/main/mute/system-mute';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import {
  meetingId,
  authSession,
  fakeVault,
  grantId,
  otherUserId,
  ownParticipant,
  participantId,
  userId,
} from './fakes/api';
import { tone } from './fakes/audio';
import { FakeMuteHelper } from './fakes/mute-helper';

const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const identity = {
  apiOrigin: 'https://meet.example',
  accountId: userId,
  meetingId,
  participantId,
};
const platforms = ['darwin', 'win32'] as const;
const platformModes = platforms.flatMap((platform) =>
  (['default', 'strict'] as const).map((mode) => ({ platform, mode })),
);
const clock = Date.parse('2026-12-08T10:00:00.000Z');
const digest = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

describe('recorder service', () => {
  let root: string;
  let stores: ReturnType<typeof createRecordingStore>[];

  function realStore() {
    const store = createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
    stores.push(store);
    return store;
  }

  beforeEach(async () => {
    stores = [];
    root = await mkdtemp(join(tmpdir(), 'tracemate-recorder-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const store of stores) await store.close();
    await rm(root, { recursive: true, force: true });
  });

  function setup(
    overrides: Partial<RecorderServiceOptions> & {
      accountId?: string | null;
    } = {},
    consent: 'granted' | 'declined' | 'pending' | 'withdrawn' = 'granted',
  ) {
    let authorized = consent === 'granted';
    const gate = {
      clear: () => {
        authorized = false;
      },
    };
    const accountId = 'accountId' in overrides ? overrides.accountId : userId;
    const authorization: RecorderServiceOptions['authorization'] = {
      async refresh(id) {
        if (!accountId)
          return {
            ok: false,
            error: { kind: 'signed-out', message: 'Sign in.' },
          };
        return authorized && id === participantId && accountId === userId
          ? { ok: true, value: identity }
          : {
              ok: false,
              error: { kind: 'forbidden', message: 'Consent required.' },
            };
      },
      currentIdentity: () => (authorized ? identity : null),
    };
    const store = overrides.store ?? realStore();
    const openSession = vi.spyOn(store, 'openSession');
    const recorder = createRecorderService({
      store,
      authorization,
      chunkDuration: { ok: true, value: 1_000 },
      now: () => clock,
      newSessionId: () => sessionId,
      ...overrides,
    });
    const snapshots: RecorderSnapshot[] = [];
    const chunks: SavedRecordingChunk[] = [];
    recorder.subscribe((snapshot) => snapshots.push(snapshot));
    recorder.onChunkSaved((chunk) => chunks.push(chunk));
    return { recorder, gate, openSession, snapshots, chunks };
  }

  async function setupRecovery(
    createPolicy?: RecorderServiceOptions['createPolicy'],
  ) {
    vi.useFakeTimers({
      now: clock,
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    const monotonicNow = () => Date.now() - clock;
    const grant = {
      meetingStatus: 'in_progress',
      recordingStartedAt: '2026-01-01T00:00:00.000Z',
      participant: ownParticipant({ consentState: 'granted' }),
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json(grant),
    );
    const accounts = createAccountService({
      transport: createApiTransport({
        origin: () => new URL(identity.apiOrigin),
        fetch,
      }),
      vault: fakeVault(
        authSession({ expiresAt: new Date(clock + 30_000).toISOString() }),
      ),
    });
    const reset = () => {
      throw new TypeError('private-request', {
        cause: Object.assign(new Error('private-socket-data'), {
          code: 'ECONNRESET',
        }),
      });
    };
    const diagnostic = vi.fn();
    const authorization = createRecordingAuthorization(
      accounts,
      identity.apiOrigin,
      () => void recorder.stop('authorization-lost'),
      monotonicNow,
      diagnostic,
      {
        suspend: (grant) => recorder.suspendAuthorization(grant),
        prepareRetry: (grant) => recorder.prepareAuthorizationRetry(grant),
      },
    );
    const result = setup({
      authorization,
      monotonicNow,
      ...(createPolicy && { createPolicy }),
    });
    const { recorder } = result;
    recorder.subscribe((snapshot) => {
      if (snapshot.status === 'stopping') authorization.clear();
    });
    expect((await authorization.enable({ meetingId, participantId })).ok).toBe(
      true,
    );
    expect(
      (await recorder.start({ participantId, deviceId: 'default' })).ok,
    ).toBe(true);
    fetch.mockClear();
    return { ...result, authorization, diagnostic, fetch, grant, reset };
  }

  it('keeps the grant the recording began under with its local session (ADR 037)', async () => {
    const { recorder } = await setupRecovery();
    await recorder.stop('user');
    using db = new DatabaseSync(
      join(root, 'recordings', 'v1', 'journal.sqlite'),
      { readOnly: true },
    );
    // The upload queue opens the API session with it.
    expect(
      db.prepare('SELECT consent_id FROM recording_sessions').all(),
    ).toEqual([{ consent_id: grantId }]);
  });

  it('suspends on a socket reset and journals a real gap before resuming the same session', async () => {
    const { recorder, authorization, diagnostic, fetch, grant, reset, chunks } =
      await setupRecovery();
    await vi.advanceTimersByTimeAsync(100);
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(true);
    const retry = deferred<Response>();
    fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
    await vi.advanceTimersByTimeAsync(901);
    expect(authorization.currentIdentity()).toBeNull();
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'reconnecting',
        reason: 'transport_failure',
        trigger: 'poll',
        transportDiagnostic: {
          stage: 'response_headers',
          errorNames: ['TypeError', 'Error'],
          errorCodes: ['ECONNRESET'],
          codesComplete: true,
        },
      }),
    );
    recorder.checkCaptureGap();
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      reconnecting: true,
      recordedMs: 100,
      captureGeneration: null,
    });
    expect(recorder.append(sessionId, 1, tone(1_600, 2_150))).toBe(false);
    expect(recorder.append(sessionId, 2, tone(1_600, 2_150))).toBe(false);
    await vi.advanceTimersByTimeAsync(240);
    const retrySignal = fetch.mock.lastCall?.[1]?.signal;
    retry.resolve(Response.json(grant));
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      reconnecting: false,
      captureGeneration: 2,
      session: { sessionId },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retrySignal?.aborted).toBe(false);
    expect(recorder.append(sessionId, 1, tone(1_600, 2_150))).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(recorder.append(sessionId, 2, tone(1_600, 660))).toBe(true);
    expect(await recorder.stop('user')).toMatchObject({ recordedMs: 200 });
    expect(chunks).toHaveLength(2);
    expect(chunks[1]!.startOffsetMs).toBeGreaterThan(1_000);
    const journal = join(root, 'recordings', 'v1', 'journal.sqlite');
    using db = new DatabaseSync(journal, { readOnly: true });
    expect(
      db
        .prepare(
          'SELECT event, reason, captured_samples FROM recording_events ORDER BY sequence',
        )
        .all(),
    ).toEqual([
      {
        event: 'pause',
        reason: 'authorization_unavailable',
        captured_samples: 1_600,
      },
      {
        event: 'resume',
        reason: 'authorization_unavailable',
        captured_samples: 1_600,
      },
    ]);
  });

  it('stops after two failed recovery attempts and sends no further polls', async () => {
    const { recorder, diagnostic, fetch, reset } = await setupRecovery();
    fetch.mockImplementation(reset);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(recorder.snapshot().reconnecting).toBe(true);
    await vi.advanceTimersByTimeAsync(199);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await recorder.stop('user')).toMatchObject({
      stopReason: 'authorization-lost',
    });
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'lost',
        reason: 'transport_failure',
        trigger: 'recovery',
      }),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('can recover on the second attempt after one transient retry failure', async () => {
    const { recorder, fetch, grant, reset } = await setupRecovery();
    fetch
      .mockImplementationOnce(reset)
      .mockImplementationOnce(reset)
      .mockResolvedValueOnce(Response.json(grant));
    await vi.advanceTimersByTimeAsync(1_001);
    expect(recorder.snapshot().reconnecting).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      reconnecting: false,
      captureGeneration: 2,
    });
    await recorder.stop('user');
  });

  it('aborts a stalled retry at the original deadline and ignores a late grant', async () => {
    const { recorder, authorization, diagnostic, fetch, grant, reset } =
      await setupRecovery();
    const retry = deferred<Response>();
    fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
    await vi.advanceTimersByTimeAsync(1_001);
    const signal = fetch.mock.lastCall?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_498);
    expect(recorder.snapshot().reconnecting).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'lost',
        reason: 'lease_expired',
        leaseRemainingMs: 0,
      }),
    );
    retry.resolve(Response.json(grant));
    await vi.advanceTimersByTimeAsync(0);
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'late_response' }),
    );
    expect(authorization.currentIdentity()).toBeNull();
    expect(await recorder.stop('user')).toMatchObject({
      stopReason: 'authorization-lost',
    });
    expect(recorder.append(sessionId, 2, tone(1_600, 660))).toBe(false);
  });

  it.each(['withdrawal', 'meeting end', 'authentication rejection'] as const)(
    'stops terminally on %s returned by the first retry',
    async (terminal) => {
      const { recorder, diagnostic, fetch, grant, reset } =
        await setupRecovery();
      const response = {
        withdrawal: () =>
          Response.json({
            ...grant,
            participant: ownParticipant({ consentState: 'withdrawn' }),
          }),
        'meeting end': () =>
          Response.json({ ...grant, meetingStatus: 'ended' }),
        'authentication rejection': () => new Response(null, { status: 401 }),
      };
      fetch
        .mockImplementationOnce(reset)
        .mockResolvedValueOnce(response[terminal]());
      await vi.advanceTimersByTimeAsync(1_001);
      expect(await recorder.stop('user')).toMatchObject({
        stopReason: 'authorization-lost',
      });
      expect(diagnostic).toHaveBeenLastCalledWith(
        expect.objectContaining({
          event: 'lost',
          reason: {
            withdrawal: 'consent_withdrawn',
            'meeting end': 'meeting_ended',
            'authentication rejection': 'authentication_rejected',
          }[terminal],
        }),
      );
      await vi.advanceTimersByTimeAsync(2_500);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['withdrawal', 'Stop'] as const)(
    'cancels a pending retry on local %s and ignores a late grant',
    async (action) => {
      const { recorder, authorization, diagnostic, fetch, grant, reset } =
        await setupRecovery();
      const retry = deferred<Response>();
      fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
      await vi.advanceTimersByTimeAsync(1_001);
      const signal = fetch.mock.lastCall?.[1]?.signal;
      if (action === 'withdrawal') authorization.revokeConsent('withdrawn');
      else expect(recorder.applyIntent(sessionId, 'stop')?.accepted).toBe(true);
      expect(signal?.aborted).toBe(true);
      retry.resolve(Response.json(grant));
      await vi.advanceTimersByTimeAsync(0);
      expect(authorization.currentIdentity()).toBeNull();
      expect(diagnostic).toHaveBeenLastCalledWith(
        expect.objectContaining({ event: 'late_response' }),
      );
      expect(await recorder.stop('user')).toMatchObject({
        stopReason: action === 'Stop' ? 'user' : 'authorization-lost',
      });
      expect(recorder.append(sessionId, 2, tone(1_600, 660))).toBe(false);
    },
  );

  it('holds manual Pause after recovery until an explicit, freshly verified Resume', async () => {
    const { recorder, fetch, grant, reset } = await setupRecovery();
    const retry = deferred<Response>();
    fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(recorder.applyIntent(sessionId, 'pause')?.accepted).toBe(true);
    expect(recorder.applyIntent(sessionId, 'resume')?.accepted).toBe(false);
    retry.resolve(Response.json(grant));
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'manual',
      reconnecting: false,
      captureGeneration: null,
    });
    expect(recorder.append(sessionId, 2, tone(1_600, 660))).toBe(false);
    expect(recorder.applyIntent(sessionId, 'resume')?.accepted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      captureGeneration: 2,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    await recorder.stop('user');
  });

  it('keeps Strict paused without a detector when a retry verifies consent', async () => {
    const { recorder, fetch, grant, reset } = await setupRecovery(() =>
      createRecordingPolicyController({ detectors: [], mode: 'strict' }),
    );
    fetch
      .mockImplementationOnce(reset)
      .mockResolvedValueOnce(Response.json(grant));
    await vi.advanceTimersByTimeAsync(1_001);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_unavailable',
      reconnecting: false,
      captureGeneration: null,
    });
    expect(recorder.append(sessionId, 1, tone(1_600, 660))).toBe(false);
    await recorder.stop('user');
    using db = new DatabaseSync(
      join(root, 'recordings', 'v1', 'journal.sqlite'),
      { readOnly: true },
    );
    expect(
      db
        .prepare('SELECT event, reason FROM recording_events ORDER BY sequence')
        .all(),
    ).toEqual([{ event: 'pause', reason: 'mute_unavailable' }]);
  });

  it.each(platforms)(
    'keeps capture paused when %s reports mute during authorization recovery',
    async (platform) => {
      const helper = new FakeMuteHelper();
      const { recorder, fetch, grant, reset, authorization } =
        await setupRecovery((input) =>
          createRecordingPolicyController({
            mode: 'default',
            detectors: input
              ? systemDetectors(platform, helper, input.deviceId)
              : [],
            resumeSettleMs: 5,
          }),
        );
      const retry = deferred<Response>();
      fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
      await vi.advanceTimersByTimeAsync(1_001);
      helper.reply = 'muted\n';
      await vi.advanceTimersByTimeAsync(49);
      retry.resolve(Response.json(grant));
      await vi.advanceTimersByTimeAsync(0);
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
        reconnecting: false,
        captureGeneration: null,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      const late = deferred<Response>();
      fetch.mockReturnValueOnce(late.promise);
      helper.reply = 'unmuted\n';
      await vi.advanceTimersByTimeAsync(155);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(recorder.snapshot().status).toBe('paused');
      authorization.revokeConsent('withdrawn');
      late.resolve(Response.json(grant));
      await vi.advanceTimersByTimeAsync(0);
      expect(await recorder.stop('user')).toMatchObject({
        stopReason: 'authorization-lost',
        captureGeneration: null,
      });
      expect(helper.killed).toBe(true);
    },
  );

  it('requires another fresh verification when Smart Mute settles during an in-flight retry', async () => {
    const detector = createScriptedDetector({
      id: 'conference',
      kind: 'desktop-meeting-app',
    });
    const { recorder, fetch, grant, reset } = await setupRecovery(() =>
      createRecordingPolicyController({
        detectors: [detector],
        mode: 'default',
      }),
    );
    const retry = deferred<Response>();
    const freshCheck = deferred<Response>();
    fetch.mockImplementationOnce(reset).mockReturnValueOnce(retry.promise);
    await vi.advanceTimersByTimeAsync(1_001);
    detector.report('muted');
    detector.report('unmuted');
    await vi.advanceTimersByTimeAsync(250);
    fetch.mockReturnValueOnce(freshCheck.promise);
    retry.resolve(Response.json(grant));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      captureGeneration: null,
    });
    freshCheck.resolve(Response.json(grant));
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      captureGeneration: 2,
    });
    await recorder.stop('user');
  });

  it.each(['unclassified', 'mixed DNS and TLS', 'HTTP 502'] as const)(
    'preserves the terminal stop for %s with recovery enabled',
    async (failure) => {
      const { recorder, diagnostic, fetch } = await setupRecovery();
      fetch.mockImplementationOnce(async () => {
        if (failure === 'HTTP 502') return new Response(null, { status: 502 });
        if (failure === 'mixed DNS and TLS')
          throw new TypeError('fetch failed', {
            cause: new AggregateError([
              Object.assign(new Error(), { code: 'EAI_AGAIN' }),
              Object.assign(new Error(), {
                code: 'ERR_TLS_CERT_ALTNAME_INVALID',
              }),
            ]),
          });
        throw new TypeError('fetch failed');
      });
      await vi.advanceTimersByTimeAsync(1_001);
      expect(await recorder.stop('user')).toMatchObject({
        stopReason: 'authorization-lost',
      });
      expect(diagnostic).toHaveBeenLastCalledWith(
        expect.objectContaining({ event: 'lost' }),
      );
      await vi.advanceTimersByTimeAsync(2_500);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  /** Sends a signal in renderer-sized batches of 100 ms. */
  function send(
    recorder: ReturnType<typeof setup>['recorder'],
    signal: Int16Array,
    batch = 1_600,
  ) {
    const accepted: boolean[] = [];
    for (let offset = 0; offset < signal.length; offset += batch) {
      accepted.push(
        recorder.append(sessionId, 1, signal.slice(offset, offset + batch)),
      );
    }
    return accepted;
  }

  it.each(['pending', 'declined', 'withdrawn'] as const)(
    'refuses to start while consent is %s and saves nothing',
    async (consent) => {
      const { recorder, openSession } = setup({}, consent);
      await expect(
        recorder.start({ participantId, deviceId: 'default' }),
      ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });
      expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(false);
      expect(openSession).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
      expect(recorder.snapshot().status).toBe('idle');
    },
  );

  it('refuses a participant main has not seen, another account and a signed-out user', async () => {
    const unseen = setup();
    unseen.gate.clear();
    await expect(
      unseen.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });

    const other = setup({ accountId: otherUserId });
    await expect(
      other.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });

    const signedOut = setup({ accountId: null });
    await expect(
      signedOut.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'signed-out' } });
    expect(await readdir(root)).toEqual([]);
  });

  it('reports accepted audio before a complete chunk and stops at a capture gap', async () => {
    let time = 0;
    const { recorder, chunks } = setup({ monotonicNow: () => time });
    await recorder.start({ participantId, deviceId: 'default' });
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(true);
    expect(recorder.snapshot()).toMatchObject({
      recordedMs: 100,
      chunksSaved: 0,
    });
    time = 1_600;
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(false);
    const result = await recorder.stop('user');
    expect(result).toMatchObject({
      stopReason: 'audio-gap',
      recordedMs: 100,
      chunksSaved: 1,
    });
    expect(chunks[0]?.sampleCount).toBe(1_600);
  });

  it('stops on the watchdog when samples cease or the authorization expires', async () => {
    let time = 0;
    const gap = setup({ monotonicNow: () => time });
    await gap.recorder.start({ participantId, deviceId: 'default' });
    time = 4_100;
    gap.recorder.checkCaptureGap();
    expect(await gap.recorder.stop('user')).toMatchObject({
      stopReason: 'audio-gap',
    });

    const auth = setup({
      newSessionId: () => '33333333-3333-4333-8333-333333333333',
    });
    await auth.recorder.start({ participantId, deviceId: 'default' });
    auth.gate.clear();
    auth.recorder.checkCaptureGap();
    expect(await auth.recorder.stop('user')).toMatchObject({
      stopReason: 'authorization-lost',
    });
  });

  it('rejects PCM at the actual lease deadline while an attendance renewal is in flight', async () => {
    let time = 0;
    const grant = {
      ok: true,
      value: {
        meetingStatus: 'in_progress',
        recordingStartedAt: '2026-01-01T00:00:00.000Z',
        participant: ownParticipant({ consentState: 'granted' }),
      },
    } as const;
    const late = deferred<typeof grant>();
    const attendance = vi.fn(async () => grant);
    const authorization = createRecordingAuthorization(
      {
        getRecordingAccount: async () => ({
          userId,
          isCurrent: () => true,
          isExpired: () => false,
        }),
        getOwnAttendance: attendance,
      },
      identity.apiOrigin,
      vi.fn(),
      () => time,
    );
    await authorization.enable({ meetingId, participantId });
    const { recorder, chunks } = setup({
      authorization,
      monotonicNow: () => time,
    });
    await recorder.start({ participantId, deviceId: 'default' });
    time = 100;
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(true);
    time = 1_020;
    attendance.mockReturnValueOnce(late.promise);
    const renewal = authorization.refresh();
    await Promise.resolve();
    time = 2_500;
    expect(recorder.append(sessionId, 1, tone(1_600, 880))).toBe(false);
    late.resolve(grant);
    expect((await renewal).ok).toBe(false);
    expect(await recorder.stop('user')).toMatchObject({
      stopReason: 'authorization-lost',
      recordedMs: 100,
      chunksSaved: 1,
    });
    expect(chunks[0]?.sampleCount).toBe(1_600);
  });

  it('records contiguous chunks, seals the partial one on stop and keeps them on disk', async () => {
    const { recorder, chunks, snapshots } = setup({
      monotonicNow: () => 0,
      chunkDuration: readChunkDurationMs('10000'),
    });
    await expect(
      recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toEqual({
      ok: true,
      value: {
        sessionId,
        sampleRate: 16_000,
        chunkDurationMs: 10_000,
        snapshot: expect.objectContaining({
          status: 'recording',
          captureGeneration: 1,
        }),
      },
    });

    const signal = tone(25 * 16_000 + 9, 440);
    expect(send(recorder, signal).every(Boolean)).toBe(true);
    const stopped = await recorder.stop('user');

    expect(
      chunks.map(({ sequence, startOffsetMs, durationMs, sampleCount }) => ({
        sequence,
        startOffsetMs,
        durationMs,
        sampleCount,
      })),
    ).toEqual([
      {
        sequence: 0,
        startOffsetMs: 0,
        durationMs: 10_000,
        sampleCount: 160_000,
      },
      {
        sequence: 1,
        startOffsetMs: 10_000,
        durationMs: 10_000,
        sampleCount: 160_000,
      },
      {
        sequence: 2,
        startOffsetMs: 20_000,
        durationMs: 5_001,
        sampleCount: 80_009,
      },
    ]);

    const folder = dirname(chunks[0]!.path);
    expect((await readdir(folder)).sort()).toEqual([
      '000000.flac',
      '000001.flac',
      '000002.flac',
    ]);
    for (const chunk of chunks) {
      const onDisk = new Uint8Array(await readFile(chunk.path));
      expect(chunk.sha256).toBe(digest(onDisk));
      expect(chunk.byteLength).toBe(onDisk.length);
      const start = chunk.startOffsetMs * 16;
      expect(onDisk).toEqual(
        encodeRecordingChunk(signal.subarray(start, start + chunk.sampleCount)),
      );
    }

    expect(stopped).toEqual({
      elapsedMs: expect.any(Number),
      captureGeneration: null,
      pauseReason: null,
      reconnecting: false,
      status: 'idle',
      session: {
        sessionId,
        participantId,
        // The first batch (100 ms) ended at the clock; half the 100 ms
        // delivery allowance plus the 1,000 ms bound for an unmeasured
        // laptop clock (no server sample, Task 3.7) is the uncertainty.
        startedAt: new Date(clock - 100 - 50).toISOString(),
        clockUncertaintyMs: 1_050,
        chunkDurationMs: 10_000,
      },
      chunksSaved: 3,
      recordedMs: 25_000,
      stopReason: 'user',
      error: null,
    });
    const statuses = snapshots.map((snapshot) => snapshot.status);
    expect(statuses.slice(0, 2)).toEqual(['starting', 'recording']);
    expect(statuses.at(-1)).toBe('idle');
    expect(statuses).toContain('stopping');
    const saved = snapshots.map((snapshot) => snapshot.chunksSaved);
    expect(saved).toEqual([...saved].sort((left, right) => left - right));
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(false);
  });

  it('reports a disconnected microphone and keeps the saved audio', async () => {
    const { recorder, chunks } = setup();
    await recorder.start({ participantId, deviceId: 'usb-headset' });
    send(recorder, tone(16_000 + 800, 300));
    const stopped = await recorder.stop('device-lost', sessionId);

    expect(chunks.map((chunk) => chunk.sampleCount)).toEqual([16_000, 800]);
    expect(stopped).toMatchObject({
      status: 'idle',
      chunksSaved: 2,
      stopReason: 'device-lost',
      error: { kind: 'device-lost' },
    });
    expect(stopped.error?.message).toMatch(/disconnected/u);
    expect(await readdir(dirname(chunks[0]!.path))).toHaveLength(2);
  });

  it('stops on a storage failure, keeps earlier chunks and drops later audio', async () => {
    const real = realStore();
    let writes = 0;
    const store: RecordingStore = {
      ...real,
      openSession(input) {
        const writer = real.openSession(input);
        return {
          ...writer,
          writeChunk: (chunk, bytes) =>
            ++writes === 2
              ? Promise.reject(
                  Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
                )
              : writer.writeChunk(chunk, bytes),
        };
      },
    };
    const { recorder, chunks, snapshots } = setup({ store });
    await recorder.start({ participantId, deviceId: 'default' });
    send(recorder, tone(3 * 16_000, 500));
    await vi.waitFor(() => expect(recorder.snapshot().status).toBe('idle'));

    expect(chunks.map((chunk) => chunk.sequence)).toEqual([0]);
    expect(recorder.snapshot()).toMatchObject({
      chunksSaved: 1,
      stopReason: 'storage-failed',
      error: { kind: 'storage' },
    });
    expect(snapshots.at(-1)?.status).toBe('idle');
    expect(recorder.snapshot().error?.message).toMatch(/out of space/u);
    using db = new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
      readOnly: true,
    });
    expect(
      db.prepare('SELECT stop_reason FROM recording_sessions').get(),
    ).toEqual({
      stop_reason: 'storage-failed',
    });
    expect(recorder.append(sessionId, 1, tone(1_600, 500))).toBe(false);
    expect(await readdir(dirname(chunks[0]!.path))).toEqual(['000000.flac']);
  });

  it('allows one session at a time and refuses a misconfigured chunk length', async () => {
    const { recorder } = setup();
    await recorder.start({ participantId, deviceId: 'default' });
    await expect(
      recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'conflict' } });
    await recorder.stop('user');

    const misconfigured = setup({
      chunkDuration: readChunkDurationMs('31000'),
    });
    await expect(
      misconfigured.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'configuration' },
    });
  });

  it('drops audio for another session and batches over one second', async () => {
    const { recorder, chunks } = setup();
    await recorder.start({ participantId, deviceId: 'default' });
    expect(
      recorder.append(
        '00000000-0000-4000-8000-000000000000',
        1,
        tone(1_600, 440),
      ),
    ).toBe(false);
    expect(recorder.append(sessionId, 1, tone(16_001, 440))).toBe(false);
    expect(recorder.append(sessionId, 1, new Int16Array(0))).toBe(false);
    expect(recorder.snapshot().session?.startedAt).toBeNull();
    await recorder.stop('user');
    expect(chunks).toEqual([]);
    expect(recorder.snapshot()).toMatchObject({
      chunksSaved: 0,
      recordedMs: 0,
    });
  });

  it('does not open a session when stopped while storage initializes', async () => {
    const real = realStore();
    const opening: { release: (() => void) | null } = { release: null };
    const store: RecordingStore = {
      ...real,
      initialize: () =>
        new Promise<void>((resolve) => {
          opening.release = resolve;
        }).then(real.initialize),
    };
    const { recorder } = setup({ store });
    const started = recorder.start({ participantId, deviceId: 'default' });
    expect(recorder.snapshot().status).toBe('starting');
    const stopped = recorder.stop('window-closed');
    await vi.waitFor(() => expect(opening.release).not.toBeNull());
    opening.release?.();

    await expect(started).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict' },
    });
    await expect(stopped).resolves.toMatchObject({
      status: 'idle',
      stopReason: 'window-closed',
    });
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(false);
  });

  it('rechecks the exact authorization lease before opening the journal session', async () => {
    const real = realStore();
    const replacement = { ...identity, meetingId: otherUserId };
    const { recorder, openSession } = setup({
      store: real,
      authorization: {
        refresh: async () => ({ ok: true, value: identity }),
        currentIdentity: () => replacement,
      },
    });
    await expect(
      recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });
    expect(openSession).not.toHaveBeenCalled();
  });

  it('ignores a stop for another session and a stop when idle', async () => {
    const { recorder } = setup();
    await expect(recorder.stop('user')).resolves.toMatchObject({
      status: 'idle',
      stopReason: null,
    });
    await recorder.start({ participantId, deviceId: 'default' });
    await recorder.stop('user', '00000000-0000-4000-8000-000000000000');
    expect(recorder.snapshot().status).toBe('recording');
  });

  it('seals an unaligned partial, drops paused and stale markers, and keeps a monotonic timeline', async () => {
    let time = 0;
    let wall = clock;
    const { recorder, chunks } = setup({
      monotonicNow: () => time,
      now: () => wall,
    });
    await recorder.start({ participantId, deviceId: 'default' });
    const before = tone(1_601, 440);
    const paused = tone(1_600, 2_150);
    const after = tone(1_600, 660);
    time = 170;
    expect(recorder.append(sessionId, 1, before)).toBe(true);
    time = 250;
    expect(recorder.applyIntent(sessionId, 'pause')?.accepted).toBe(true);
    expect(recorder.applyIntent(sessionId, 'pause')?.accepted).toBe(false);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'manual',
      captureGeneration: null,
      recordedMs: 100,
      elapsedMs: 250,
    });
    time = 2_000;
    wall += 600_000; // A wall-clock adjustment cannot move the resumed audio.
    recorder.checkCaptureGap();
    expect(recorder.append(sessionId, 1, paused)).toBe(false);
    expect(recorder.append(sessionId, 2, paused)).toBe(false);
    expect(recorder.applyIntent(sessionId, 'resume')?.accepted).toBe(true);
    expect(recorder.applyIntent(sessionId, 'resume')?.accepted).toBe(false);
    await vi.waitFor(() =>
      expect(recorder.snapshot()).toMatchObject({
        status: 'recording',
        captureGeneration: 2,
        session: { sessionId },
      }),
    );
    time = 2_160;
    expect(recorder.append(sessionId, 1, paused)).toBe(false);
    expect((await recorder.stop('device-lost', sessionId, 1)).status).toBe(
      'recording',
    );
    expect(recorder.append(sessionId, 2, after)).toBe(true);
    time = 2_400;
    expect(await recorder.stop('user', sessionId)).toMatchObject({
      status: 'idle',
      recordedMs: 200,
      elapsedMs: 2_400,
      chunksSaved: 2,
    });
    expect(recorder.applyIntent(sessionId, 'resume')).toBeNull();
    expect(chunks).toMatchObject([
      { sequence: 0, startOffsetMs: 0, durationMs: 101, sampleCount: 1_601 },
      {
        sequence: 1,
        startOffsetMs: 1_990,
        durationMs: 100,
        sampleCount: 1_600,
      },
    ]);
    for (const [index, signal] of [before, after].entries()) {
      const chunk = chunks[index]!;
      expect(new Uint8Array(await readFile(chunk.path))).toEqual(
        encodeRecordingChunk(signal),
      );
      if (hasFfmpeg) expect(await decodeChunk(chunk)).toEqual(signal);
    }
    using db = new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
      readOnly: true,
    });
    expect(
      db
        .prepare(
          'SELECT sequence, event, reason, elapsed_ms, captured_samples FROM recording_events ORDER BY sequence',
        )
        .all(),
    ).toEqual([
      {
        sequence: 0,
        event: 'pause',
        reason: 'manual',
        elapsed_ms: 250,
        captured_samples: 1_601,
      },
      {
        sequence: 1,
        event: 'resume',
        reason: 'manual',
        elapsed_ms: 2_000,
        captured_samples: 1_601,
      },
    ]);
    expect(
      db
        .prepare(
          'SELECT started_at, clock_uncertainty_ms, ended_at, elapsed_ms FROM recording_sessions',
        )
        .get(),
    ).toEqual({
      started_at: new Date(clock + 20).toISOString(),
      // No server sample: the laptop's clock, with the wider bound (Task 3.7).
      clock_uncertainty_ms: 1_050,
      ended_at: new Date(clock + 2_400).toISOString(),
      elapsed_ms: 2_400,
    });
  });

  it.each(['app-quit', 'user', 'authorization-lost'] as const)(
    'invalidates an in-flight resume when stopped for %s while paused',
    async (reason) => {
      const fresh = deferred<{ ok: true; value: typeof identity }>();
      const refresh = vi.fn(async () => ({
        ok: true as const,
        value: identity,
      }));
      refresh
        .mockResolvedValueOnce({ ok: true, value: identity })
        .mockReturnValueOnce(fresh.promise);
      const { recorder } = setup({
        authorization: { refresh, currentIdentity: () => identity },
      });
      await recorder.start({ participantId, deviceId: 'default' });
      expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(true);
      recorder.applyIntent(sessionId, 'pause');
      recorder.applyIntent(sessionId, 'resume');
      expect(refresh).toHaveBeenCalledTimes(2);
      const stopped = recorder.stop(reason, sessionId);
      const duplicate = recorder.stop('user', sessionId);
      fresh.resolve({ ok: true, value: identity });
      const final = await stopped;
      expect(await duplicate).toEqual(final);
      expect(final).toMatchObject({
        status: 'idle',
        stopReason: reason,
        chunksSaved: 1,
      });
      expect(recorder.append(sessionId, 2, tone(1_600, 660))).toBe(false);
    },
  );

  it('keeps a second manual pause in force while stale verification completes', async () => {
    const first = deferred<{ ok: true; value: typeof identity }>();
    const second = deferred<{ ok: true; value: typeof identity }>();
    const refresh = vi.fn(async () => ({ ok: true as const, value: identity }));
    refresh
      .mockResolvedValueOnce({ ok: true, value: identity })
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { recorder } = setup({
      authorization: { refresh, currentIdentity: () => identity },
    });
    await recorder.start({ participantId, deviceId: 'default' });
    recorder.applyIntent(sessionId, 'pause');
    recorder.applyIntent(sessionId, 'resume');
    recorder.applyIntent(sessionId, 'pause');
    recorder.applyIntent(sessionId, 'resume');
    first.resolve({ ok: true, value: identity });
    await first.promise;
    expect(recorder.snapshot().status).toBe('paused');
    second.resolve({ ok: true, value: identity });
    await second.promise;
    expect(recorder.snapshot().captureGeneration).toBe(2);
    await recorder.stop('user');
  });

  it.each(platformModes)(
    'uses $platform mute readings before first capture and across journaled $mode pauses',
    async ({ platform, mode }) => {
      vi.useFakeTimers();
      const helper = new FakeMuteHelper();
      helper.reply = 'muted\n';
      const conference = createScriptedDetector({
        id: 'conference',
        kind: 'desktop-meeting-app',
      });
      const renewals = vi.fn(async () => ({
        ok: true as const,
        value: identity,
      }));
      const { recorder, chunks, snapshots } = setup({
        monotonicNow: () => Date.now() - clock,
        authorization: { refresh: renewals, currentIdentity: () => identity },
        createPolicy: (input) =>
          createRecordingPolicyController({
            mode,
            detectors: input
              ? [
                  ...systemDetectors(platform, helper, input.deviceId),
                  conference,
                ]
              : [],
            resumeSettleMs: 5,
          }),
      });
      vi.setSystemTime(clock);
      expect(
        await recorder.start({ participantId, deviceId: 'default' }),
      ).toMatchObject({
        ok: true,
        value: {
          snapshot: {
            status: 'paused',
            pauseReason: 'mute_detected',
            captureGeneration: null,
          },
        },
      });
      expect(
        snapshots.some((snapshot) => snapshot.status === 'recording'),
      ).toBe(false);
      expect(recorder.append(sessionId, 1, tone(1_600, 400))).toBe(false);

      conference.report('unmuted');
      helper.reply = 'unmuted\n';
      await vi.advanceTimersByTimeAsync(155);
      expect(renewals).toHaveBeenLastCalledWith(participantId, 'resume');
      expect(recorder.snapshot().captureGeneration).toBe(2);
      await vi.advanceTimersByTimeAsync(100);
      const before = tone(1_600, 440);
      const after = tone(1_600, 660);
      expect(recorder.append(sessionId, 2, before)).toBe(true);
      helper.reply = 'muted\n';
      await vi.advanceTimersByTimeAsync(45);
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });
      expect(recorder.append(sessionId, 2, tone(1_600, 400))).toBe(false);

      recorder.applyIntent(sessionId, 'pause');
      conference.report('muted');
      helper.reply = 'unmuted\n';
      await vi.advanceTimersByTimeAsync(600);
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'manual',
      });
      recorder.applyIntent(sessionId, 'resume');
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });
      conference.report('unmuted');
      await vi.advanceTimersByTimeAsync(105);
      expect(recorder.snapshot().captureGeneration).toBe(3);
      expect(recorder.append(sessionId, 3, after)).toBe(true);
      helper.reply = 'muted\n';
      await vi.advanceTimersByTimeAsync(150);
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });
      recorder.applyIntent(sessionId, 'stop');
      await recorder.stop('user');
      expect(helper.killed).toBe(true);
      helper.output('unmuted\n');
      await vi.advanceTimersByTimeAsync(150);
      expect(recorder.snapshot()).toMatchObject({
        status: 'idle',
        captureGeneration: null,
      });
      expect(chunks).toMatchObject([
        { sequence: 0, startOffsetMs: 0, durationMs: 100, sampleCount: 1_600 },
        { sequence: 1, durationMs: 100, sampleCount: 1_600 },
      ]);
      expect(chunks[1]!.startOffsetMs).toBeGreaterThan(600);
      for (const [index, samples] of [before, after].entries()) {
        const chunk = chunks[index]!;
        const bytes = await readFile(chunk.path);
        expect(new Uint8Array(bytes)).toEqual(encodeRecordingChunk(samples));
        expect(digest(bytes)).toBe(chunk.sha256);
        if (hasFfmpeg) expect(await decodeChunk(chunk)).toEqual(samples);
      }
      using db = new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
        readOnly: true,
      });
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe(
        'ok',
      );
      expect(
        db
          .prepare(
            'SELECT event, reason, captured_samples FROM recording_events ORDER BY sequence',
          )
          .all(),
      ).toEqual([
        { event: 'pause', reason: 'mute_detected', captured_samples: 0 },
        { event: 'resume', reason: 'mute_detected', captured_samples: 0 },
        { event: 'pause', reason: 'mute_detected', captured_samples: 1_600 },
        { event: 'resume', reason: 'mute_detected', captured_samples: 1_600 },
        { event: 'pause', reason: 'mute_detected', captured_samples: 3_200 },
      ]);
      expect(
        db
          .prepare(
            'SELECT sequence, start_offset_ms, duration_ms, sample_count, sha256, file_state FROM recording_chunks ORDER BY sequence',
          )
          .all(),
      ).toEqual(
        chunks.map((chunk) => ({
          sequence: chunk.sequence,
          start_offset_ms: chunk.startOffsetMs,
          duration_ms: chunk.durationMs,
          sample_count: chunk.sampleCount,
          sha256: chunk.sha256,
          file_state: 'available',
        })),
      );
    },
  );

  it.each(
    platforms.flatMap((platform) =>
      (['Stop', 'withdrawal'] as const).map((action) => ({ platform, action })),
    ),
  )(
    'closes the starting $platform detector when $action races its first reading',
    async ({ platform, action }) => {
      const helper = new FakeMuteHelper();
      helper.reply = null;
      const { recorder, gate, openSession } = setup({
        createPolicy: (input) =>
          createRecordingPolicyController({
            mode: 'default',
            detectors: input
              ? systemDetectors(platform, helper, input.deviceId)
              : [],
          }),
      });
      const starting = recorder.start({ participantId, deviceId: 'default' });
      await vi.waitFor(() => expect(helper.requests).toEqual(['r']));
      const stopped = action === 'Stop' ? recorder.stop('user') : null;
      if (action === 'withdrawal') gate.clear();
      helper.output('unmuted\n');
      expect((await starting).ok).toBe(false);
      await stopped;
      expect(openSession).not.toHaveBeenCalled();
      expect(helper.killed).toBe(true);
    },
  );

  it.each(['default', 'strict'] as const)(
    'applies %s Smart Mute decisions to capture without overriding the participant or withdrawal',
    async (mode) => {
      const detector = createScriptedDetector({
        id: 'meeting',
        kind: 'desktop-meeting-app',
      });
      const { recorder, gate } = setup({
        createPolicy: () =>
          createRecordingPolicyController({
            mode,
            detectors: [detector],
            resumeSettleMs: 5,
          }),
      });
      await recorder.start({ participantId, deviceId: 'default' });
      expect(recorder.snapshot().status).toBe(
        mode === 'strict' ? 'paused' : 'recording',
      );
      detector.report('unmuted');
      await vi.waitFor(() =>
        expect(recorder.snapshot().status).toBe('recording'),
      );
      const generation = recorder.snapshot().captureGeneration!;
      detector.report('muted');
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });
      expect(recorder.append(sessionId, generation, tone(1_600, 400))).toBe(
        false,
      );
      recorder.applyIntent(sessionId, 'pause');
      detector.report('unmuted');
      expect(recorder.snapshot()).toMatchObject({
        status: 'paused',
        pauseReason: 'manual',
      });
      recorder.applyIntent(sessionId, 'resume');
      await vi.waitFor(() =>
        expect(recorder.snapshot().captureGeneration).toBe(generation + 1),
      );
      detector.unavailable();
      expect(recorder.snapshot().status).toBe(
        mode === 'strict' ? 'paused' : 'recording',
      );
      detector.report('muted');
      gate.clear();
      detector.report('unmuted');
      await vi.waitFor(() =>
        expect(recorder.snapshot()).toMatchObject({
          status: 'idle',
          stopReason: 'authorization-lost',
        }),
      );
      expect(detector.running).toBe(false);
      expect(recorder.applyIntent(sessionId, 'resume')).toBeNull();
    },
  );

  it.each(platformModes)(
    'pauses $platform $mode capture on volume 0 and rebinds after invalidation only on a new Start',
    async ({ platform, mode }) => {
      vi.useFakeTimers();
      const helper = new FakeMuteHelper();
      helper.reply = 'volume-zero\n';
      const nextHelper = new FakeMuteHelper();
      nextHelper.reply = 'muted\n';
      const nextSessionId = '8a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
      const newSessionId = vi
        .fn(() => nextSessionId)
        .mockReturnValueOnce(sessionId);
      const selectHelper = vi.fn(() => nextHelper).mockReturnValueOnce(helper);
      const conference = createScriptedDetector({
        id: 'conference',
        kind: 'desktop-meeting-app',
      });
      const renewals = vi.fn(async () => ({
        ok: true as const,
        value: identity,
      }));
      const { recorder } = setup({
        newSessionId,
        monotonicNow: () => Date.now() - clock,
        authorization: { refresh: renewals, currentIdentity: () => identity },
        createPolicy: (input) =>
          createRecordingPolicyController({
            mode,
            detectors: input
              ? [
                  ...systemDetectors(platform, selectHelper(), input.deviceId),
                  conference,
                ]
              : [],
            resumeSettleMs: 5,
          }),
      });
      vi.setSystemTime(clock);
      expect(
        await recorder.start({ participantId, deviceId: 'default' }),
      ).toMatchObject({
        ok: true,
        value: {
          snapshot: {
            status: 'paused',
            pauseReason: 'mute_detected',
            captureGeneration: null,
          },
        },
      });
      expect(helper.requests).toEqual(['r']);
      expect(recorder.append(sessionId, 1, tone(1_600, 400))).toBe(false);

      conference.report('unmuted');
      helper.reply = 'unmuted\n';
      await vi.advanceTimersByTimeAsync(155);
      expect(recorder.snapshot().captureGeneration).toBe(2);
      expect(recorder.append(sessionId, 2, tone(1_600, 440))).toBe(true);

      helper.reply = 'device-changed\n';
      await vi.advanceTimersByTimeAsync(150);
      expect(helper.killed).toBe(true);
      expect(recorder.snapshot()).toMatchObject(
        mode === 'strict'
          ? { status: 'paused', pauseReason: 'mute_unavailable' }
          : { status: 'recording', captureGeneration: 2 },
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(helper.requests).toHaveLength(3);
      expect(selectHelper).toHaveBeenCalledOnce();
      await recorder.stop('user');
      expect(
        await recorder.start({ participantId, deviceId: 'default' }),
      ).toMatchObject({
        ok: true,
        value: {
          snapshot: {
            session: { sessionId: nextSessionId },
            status: 'paused',
            captureGeneration: null,
            pauseReason: 'mute_detected',
          },
        },
      });
      helper.output('unmuted\n');
      await vi.advanceTimersByTimeAsync(155);
      expect(recorder.snapshot().captureGeneration).toBeNull();
      expect(recorder.applyIntent(sessionId, 'resume')).toBeNull();
      expect(recorder.append(sessionId, 2, tone(1_600, 440))).toBe(false);
      conference.report('unmuted');
      nextHelper.reply = 'unmuted\n';
      await vi.advanceTimersByTimeAsync(150);
      expect(recorder.snapshot().captureGeneration).toBe(2);
      nextHelper.emit('close');
      await vi.advanceTimersByTimeAsync(150);
      expect(recorder.snapshot()).toMatchObject(
        mode === 'strict'
          ? {
              status: 'paused',
              pauseReason: 'mute_unavailable',
              captureGeneration: null,
            }
          : { status: 'recording', captureGeneration: 2 },
      );
      expect(selectHelper).toHaveBeenCalledTimes(2);
      expect(nextHelper.requests).toHaveLength(3);
      await recorder.stop('user');
    },
  );

  it.each([
    [undefined, 10_000],
    ['', 10_000],
    ['1000', 1_000],
    ['25000', 25_000],
  ])('reads TRACEMATE_RECORDER_CHUNK_MS=%j as %i ms', (value, expected) => {
    expect(readChunkDurationMs(value)).toEqual({ ok: true, value: expected });
  });

  it.each(['999', '25001', '10.5', '-1', '1e4', 'ten'])(
    'refuses TRACEMATE_RECORDER_CHUNK_MS=%j',
    (value) => {
      expect(readChunkDurationMs(value)).toMatchObject({ ok: false });
    },
  );
});

function systemDetectors(
  platform: (typeof platforms)[number],
  helper: FakeMuteHelper,
  deviceId: string,
) {
  return createSystemMuteDetectors({
    platform,
    deviceId,
    appPath: '/tracemate',
    mainDirectory: '/tracemate/out/main',
    resourcesPath: '/electron/resources',
    launch: () => helper,
    microphoneAllowed: () => true,
    monotonicNow: () => Date.now(),
  });
}

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

async function decodeChunk(chunk: SavedRecordingChunk): Promise<Int16Array> {
  const { stdout } = await promisify(execFile)(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      '-err_detect',
      'crccheck+explode',
      '-f',
      'flac',
      '-i',
      chunk.path,
      '-f',
      's16le',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
  );
  return new Int16Array(
    stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length),
  );
}

describe.skipIf(!hasFfmpeg)('recorder chunks decoded by FFmpeg', () => {
  it('decodes every saved chunk on its own back to the captured samples', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tracemate-recorder-ffmpeg-'));
    const store = createRecordingStore({ root, platform: process.platform });
    try {
      const chunks: SavedRecordingChunk[] = [];
      const recorder = createRecorderService({
        store,
        authorization: {
          refresh: async () => ({ ok: true, value: identity }),
          currentIdentity: () => identity,
        },
        chunkDuration: { ok: true, value: 2_000 },
        newSessionId: () => sessionId,
      });
      recorder.onChunkSaved((chunk) => chunks.push(chunk));
      await recorder.start({ participantId, deviceId: 'default' });
      const signal = tone(5 * 16_000 + 321, 440);
      for (let offset = 0; offset < signal.length; offset += 1_600) {
        recorder.append(sessionId, 1, signal.slice(offset, offset + 1_600));
      }
      await recorder.stop('user');

      expect(chunks).toHaveLength(3);
      for (const chunk of chunks) {
        const decoded = await decodeChunk(chunk);
        const start = chunk.startOffsetMs * 16;
        expect(decoded).toEqual(
          signal.subarray(start, start + chunk.sampleCount),
        );
        expect(Math.ceil(decoded.length / 16)).toBe(chunk.durationMs);
      }
    } finally {
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
