/**
 * A participant whose microphone stayed muted (ADR 030): the real recorder,
 * journal and upload manager against the fake API of the queue tests. Their
 * desktop says that nothing was recorded. Every other way to have no audio
 * stays a missing recording.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResponse } from '../src/main/api-client';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import { createRecorderService } from '../src/main/recorder/recorder-service';
import type { RecorderStopReason, RecordingPauseReason } from '../src/recorder';
import { apiError, meetingId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';
import {
  apiOrigin,
  consentId,
  createHarness,
  scope,
  sessionOne,
  sessionTwo,
  settle,
  token,
  type Harness,
} from './fakes/upload-harness';

const t0 = Date.parse('2026-12-10T10:30:00.000Z');
const openedAt = '2026-12-10T10:00:00.000Z';
const identity = Object.freeze({
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
});

describe('a microphone that stayed muted', () => {
  let h: Harness;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: t0,
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    h = await createHarness();
  });
  afterEach(async () => {
    await h.dispose();
    vi.useRealTimers();
  });

  async function turn(ms = 0) {
    await settle(undefined, 20);
    await vi.advanceTimersByTimeAsync(ms);
    await settle(undefined, 20);
  }

  /** Runs the real recorder with a meeting app whose mute the test sets. */
  async function recorder() {
    let mono = 0;
    const mute = createScriptedDetector({
      id: 'conference',
      kind: 'desktop-meeting-app',
    });
    const service = createRecorderService({
      store: h.store,
      authorization: {
        refresh: async () => ({ ok: true, value: identity }),
        currentIdentity: () => identity,
      } as never,
      chunkDuration: { ok: true, value: 1_000 },
      monotonicNow: () => mono,
      now: () => t0 + mono,
      newSessionId: () => sessionOne,
      createPolicy: () =>
        createRecordingPolicyController({
          detectors: [mute],
          resumeSettleMs: 0,
        }),
    });
    const started = await service.start({ participantId, deviceId: 'default' });
    expect(started.ok).toBe(true);
    return { service, mute, pass: (ms: number) => (mono += ms) };
  }

  /** A closed session with these events and no audio, as the journal has it. */
  function silentSession(
    options: {
      id?: string;
      reason?: RecorderStopReason;
      finish?: boolean;
      openedAt?: string;
      events?: ['pause' | 'resume', RecordingPauseReason, number, number?][];
    } = {},
  ) {
    const writer = h.store.openSession({
      ...identity,
      id: options.id ?? sessionOne,
      openedAt: options.openedAt ?? openedAt,
      chunkDurationMs: 1_000,
    });
    for (const [
      event,
      reason,
      elapsedMs,
      capturedSamples,
    ] of options.events ?? [['pause', 'mute_detected', 300]])
      writer.recordBoundary({
        event,
        reason,
        elapsedMs,
        capturedSamples: capturedSamples ?? 0,
        occurredAt: openedAt,
      });
    if (options.finish !== false)
      writer.finish('2026-12-10T10:20:00.000Z', options.reason ?? 'user');
  }
  const ready = async () => (await h.journal()).readyToConfirmNoAudio(scope);

  it('says so once after the meeting ends, and never opens a recording', async () => {
    const { service, mute, pass } = await recorder();
    mute.report('muted');
    pass(60_000);
    expect(service.snapshot().status).toBe('paused');
    const manager = h.manager();
    await manager.start();
    await service.stop('authorization-lost');
    manager.notifyRecordingStopped(sessionOne);
    await turn(61_000);
    // Still live: they may unmute and speak.
    expect(h.api.requests).toEqual([]);

    h.state.meetingStatus = 'ended';
    manager.meetingsChanged(meetingId);
    await settle(() => h.api.noAudio().length === 1);
    expect(h.api.noAudio()[0]).toMatchObject({
      method: 'PUT',
      path: `/api/v1/participants/${participantId}/no-audio`,
      token,
    });
    await turn(120_000);
    await h.restart();
    await h.manager().start();
    await turn(120_000);
    expect(h.api.requests).toHaveLength(1);
    expect(h.logs.map((entry) => entry.event)).toContain('no_audio_confirmed');
  });

  it('uploads as usual when they unmuted for a moment', async () => {
    const { service, mute, pass } = await recorder();
    mute.report('muted');
    pass(5_000);
    mute.report('unmuted');
    await settle(() => service.snapshot().status === 'recording');
    expect(
      service.append(
        sessionOne,
        service.snapshot().captureGeneration ?? 0,
        tone(1_600, 440),
      ),
    ).toBe(true);
    pass(100);
    mute.report('muted');
    await service.stop('authorization-lost');
    h.state.meetingStatus = 'ended';
    (await h.journal()).recordGrant(scope, consentId, openedAt);
    await h.manager().start();
    await settle(() => h.api.seals().length === 1);
    expect(h.api.stored()).toHaveLength(1);
    expect(h.api.noAudio()).toEqual([]);
  });

  it('asks again after the connection returns and after a restart', async () => {
    silentSession();
    h.state.meetingStatus = 'ended';
    h.api.script({ kind: 'network' });
    await h.manager().start();
    await settle(() => h.api.noAudio().length === 1);
    await h.restart();
    h.api.script(apiError(503, 'service_unavailable'));
    await h.manager().start();
    await settle(() => h.api.noAudio().length === 2);
    await turn(60_000);
    await settle(() => h.api.noAudio().length === 3);
    await turn(120_000);
    expect(h.api.noAudio()).toHaveLength(3);
    expect(await ready()).toBe(false);
  });

  it.each([
    ['another device recorded', apiError(409, 'recording_exists')],
    ['the server is older', apiError(404, 'not_found')],
  ] satisfies [string, ApiResponse][])(
    'does not ask over and over when %s',
    async (_name, answer) => {
      silentSession();
      h.state.meetingStatus = 'ended';
      h.api.script(answer);
      await h.manager().start();
      await settle(() => h.api.noAudio().length === 1);
      await turn(300_000);
      expect(h.api.noAudio()).toHaveLength(1);
      // The journal does not claim what the server refused.
      expect(await ready()).toBe(true);
    },
  );

  it('stops for a deleted meeting and for a sign-out', async () => {
    silentSession();
    h.state.meetingStatus = 'ended';
    h.api.script(apiError(410, 'meeting_deleted'));
    const onMeetingDeleted = vi.fn();
    await h.manager({ onMeetingDeleted }).start();
    await settle(() => onMeetingDeleted.mock.calls.length === 1);
    expect(onMeetingDeleted).toHaveBeenCalledWith(scope);
    await h.restart();

    h.api.script(apiError(401, 'unauthenticated'));
    await h.manager().start();
    await settle(() => h.account.reject.mock.calls.length === 1);
    await turn(120_000);
    expect(h.api.noAudio()).toHaveLength(2);
  });

  it('forgets the confirmation with the meeting', async () => {
    silentSession();
    const journal = await h.journal();
    journal.markNoAudioConfirmed(scope);
    await journal.purgeMeeting(apiOrigin, userId, meetingId);
    using db = new DatabaseSync(
      join(h.root, 'recordings', 'v1', 'journal.sqlite'),
    );
    expect(db.prepare('SELECT * FROM silent_attendances').all()).toEqual([]);
  });

  describe('counts as muted throughout', () => {
    it.each<[string, () => void]>([
      ['muted from the start', () => silentSession()],
      [
        'paused by hand',
        () => silentSession({ events: [['pause', 'manual', 0]] }),
      ],
      [
        'muted, open for an instant, muted again',
        () =>
          silentSession({
            events: [
              ['pause', 'mute_detected', 300],
              ['resume', 'mute_detected', 60_000],
              ['pause', 'mute_detected', 60_400],
            ],
          }),
      ],
      [
        'two muted sessions',
        () => {
          silentSession();
          silentSession({ id: sessionTwo, reason: 'app-quit' });
        },
      ],
    ])('%s', async (_name, seed) => {
      seed();
      expect(await ready()).toBe(true);
    });
  });

  describe('stays a missing recording', () => {
    it.each<[string, () => void | Promise<void>]>([
      ['no recording at all', () => undefined],
      ['a session that is still open', () => silentSession({ finish: false })],
      ...(
        [
          'device-lost',
          'capture-failed',
          'storage-failed',
          'audio-delivery-failed',
          'audio-gap',
        ] as const
      ).map((reason): [string, () => void] => [
        `a stop for ${reason}`,
        () => silentSession({ reason }),
      ]),
      ['never muted', () => silentSession({ events: [] })],
      [
        'unmuted at the end',
        () =>
          silentSession({
            events: [
              ['pause', 'mute_detected', 300],
              ['resume', 'mute_detected', 60_000],
            ],
          }),
      ],
      [
        'an open microphone that delivered nothing',
        () => silentSession({ events: [['pause', 'mute_detected', 30_000]] }),
      ],
      [
        'a pause because the server could not confirm',
        () =>
          silentSession({
            events: [['pause', 'authorization_unavailable', 10]],
          }),
      ],
      [
        'captured audio that was never saved',
        () =>
          silentSession({ events: [['pause', 'mute_detected', 300, 1_600]] }),
      ],
      [
        'one muted session and one that failed',
        () => {
          silentSession();
          silentSession({ id: sessionTwo, reason: 'capture-failed' });
        },
      ],
      [
        'one muted session and one with audio',
        async () => {
          silentSession();
          await h.record({ sessionId: sessionTwo, count: 1 });
        },
      ],
    ])('%s', async (_name, seed) => {
      await seed();
      h.state.meetingStatus = 'ended';
      expect(await ready()).toBe(false);
      await h.manager().start();
      await turn(1_000);
      expect(h.api.noAudio()).toEqual([]);
    });

    it('a crash while muted', async () => {
      silentSession({ finish: false });
      await h.restart();
      expect(await ready()).toBe(false);
    });
  });

  it('does not look through old meetings at every start', async () => {
    silentSession({ openedAt: '2026-11-01T10:00:00.000Z' });
    h.state.meetingStatus = 'ended';
    await h.manager().start();
    await turn(1_000);
    expect(h.accounts.attendance).not.toHaveBeenCalled();
  });
});
