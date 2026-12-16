/**
 * Server time and clock alignment over HTTP and PostgreSQL (Task 3.7, ADR 010).
 * The skewed-laptop cases drive the real admission checks with a start time
 * measured the way the desktop measures it: monotonic readings around
 * `GET /time`, the lowest round trip of a burst, and the shared estimator.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  AuthSession,
  ConsentRecord,
  Meeting,
  MeetingParticipant,
  RecordingFinalize,
  RecordingSession,
  ServerTime,
} from '@tracemate/contracts';
import {
  clockSampleFromExchange,
  encodeFlac,
  estimateServerTime,
  lowestRoundTrip,
  type ClockSample,
} from '@tracemate/shared';
import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';
import { audioVolumeSupported } from './platform.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const jwt = randomBytes(32).toString('base64url');

/** One second of a quiet tone, 16 kHz mono FLAC. */
function secondOfAudio(): Buffer {
  const samples = new Int16Array(16_000);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = Math.round(2_000 * Math.sin((index * 2 * Math.PI) / 40));
  return Buffer.from(
    encodeFlac(samples, {
      sampleRate: 16_000,
      md5: (pcm) => createHash('md5').update(pcm).digest(),
    }),
  );
}

describe('server time and clock alignment over HTTP and PostgreSQL', () => {
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let databaseName: string;
  let root: string;
  const audio = secondOfAudio();

  function config() {
    const url = new URL(databaseUrl!);
    url.pathname = '/' + databaseName;
    return readApiConfig({
      DATABASE_URL: url.href,
      JWT_SECRET: jwt,
      API_LOG_LEVEL: 'silent',
      // The /time tests also run on Windows, where the API has no volume.
      ...(audioVolumeSupported && { API_AUDIO_STORAGE_DIRECTORY: root }),
    });
  }

  beforeAll(async () => {
    await admin.connect();
  });

  afterAll(async () => {
    await admin.end();
  });

  beforeEach(async () => {
    databaseName = `tracemate_clock_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    root = await mkdtemp(join(tmpdir(), 'tracemate-clock-'));
    await applyMigrations(config().database!);
    app = buildServer(config());
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  async function request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(origin + '/api/v1' + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(binary
          ? { 'content-type': 'application/octet-stream' }
          : body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: binary
        ? new Uint8Array(body)
        : body === undefined
          ? undefined
          : JSON.stringify(body),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as T,
    };
  }

  async function account() {
    const input = {
      email: randomUUID() + '@example.test',
      password: 'Disposable clock password',
      displayName: 'Clock participant',
      agreements: currentAgreements,
    };
    expect(
      (await request('POST', '/auth/accounts', undefined, input)).status,
    ).toBe(201);
    const login = await request<AuthSession>(
      'POST',
      '/auth/sessions',
      undefined,
      { email: input.email, password: input.password },
    );
    expect(login.status).toBe(201);
    return login.body.accessToken;
  }

  /** A live meeting with this account attending and consent granted now. */
  async function grantedParticipant(token: string) {
    const project = await request<{ id: string }>(
      'POST',
      '/projects',
      token,
      { name: 'Clock tests' },
      { 'idempotency-key': randomUUID() },
    );
    const meeting = await request<Meeting>(
      'POST',
      `/projects/${project.body.id}/meetings`,
      token,
      { title: 'Clock alignment', startsAt: '2026-03-02T12:00:00Z' },
      { 'idempotency-key': randomUUID() },
    );
    // Only a leader starts a meeting (FIX-05).
    const leader = await account();
    const { body: leaderUser } = await request<{ id: string }>(
      'GET',
      '/users/me',
      leader,
    );
    expect(
      (
        await request(
          'PUT',
          `/projects/${project.body.id}/members/${leaderUser.id}`,
          token,
          { roleKey: 'leader' },
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await request('PATCH', '/meetings/' + meeting.body.id, leader, {
          status: 'in_progress',
        })
      ).status,
    ).toBe(200);
    const attendance = await request<MeetingParticipant>(
      'PUT',
      `/meetings/${meeting.body.id}/participants/me`,
      token,
      { conferenceApp: 'teams' },
    );
    const grant = await request<ConsentRecord>(
      'POST',
      `/participants/${attendance.body.id}/consents`,
      token,
      { decision: 'granted', noticeVersion: 'recording-v1' },
      { 'idempotency-key': randomUUID() },
    );
    expect(grant.status).toBe(201);
    return { participantId: attendance.body.id, consentId: grant.body.id };
  }

  /** The desktop's start burst: monotonic readings around each request. */
  async function burst(token: string, count = 6): Promise<ClockSample> {
    const samples: ClockSample[] = [];
    for (let index = 0; index < count; index += 1) {
      const sentAt = performance.now();
      const response = await request<ServerTime>('GET', '/time', token);
      const receivedAt = performance.now();
      expect(response.status).toBe(200);
      const sample = clockSampleFromExchange({
        sentAt,
        receivedAt,
        serverTime: response.body.serverTime,
      });
      expect(sample).not.toBeNull();
      samples.push(sample!);
    }
    return lowestRoundTrip(samples)!;
  }

  it('requires a session and returns an uncached UTC reading of the database clock', async () => {
    const anonymous = await request<{ code: string }>('GET', '/time');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('invalid_session');
    expect(anonymous.headers.get('cache-control')).toBe('no-store');
    expect(
      (await request<{ code: string }>('GET', '/time', 'not-a-token')).status,
    ).toBe(401);

    const token = await account();
    const before = await admin.query<{ now: Date }>(
      'SELECT clock_timestamp() AS now',
    );
    const response = await request<ServerTime>('GET', '/time', token);
    const after = await admin.query<{ now: Date }>(
      'SELECT clock_timestamp() AS now',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(response.body)).toEqual(['serverTime']);
    expect(response.body.serverTime).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
    );
    // The reading comes from PostgreSQL, between two database readings
    // (truncated to the millisecond, so up to 1 ms below the first).
    const reading = Date.parse(response.body.serverTime);
    expect(reading).toBeGreaterThanOrEqual(before.rows[0]!.now.getTime() - 1);
    expect(reading).toBeLessThanOrEqual(after.rows[0]!.now.getTime());
  });

  it('answers a start burst of eight requests in a row', async () => {
    const token = await account();
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request<ServerTime>('GET', '/time', token),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual(
      Array(8).fill(200),
    );
  });

  it.skipIf(!audioVolumeSupported).each([
    ['ahead', 120_000],
    ['behind', -120_000],
  ])(
    'opens a session and accepts chunks from a laptop two minutes %s',
    async (_label, skewMs) => {
      const token = await account();
      const { participantId, consentId } = await grantedParticipant(token);
      // The laptop's own wall clock, wrong by two minutes.
      const laptopNow = () => Date.now() + skewMs;
      // Admission needs startedAt - clockUncertaintyMs at or after the consent
      // grant, so capture starts a moment after consent, as on a real laptop.
      // A start within one bound of the grant is refused whatever the clock.
      await delay(500);

      const best = await burst(token);
      // The first audio sample is captured now, on the monotonic clock.
      const firstSampleAt = performance.now();
      const start = estimateServerTime([best], firstSampleAt)!;
      // The assumed-latency estimate of ADR 022 uses the skewed wall clock.
      const assumed = new Date(laptopNow() - 50).toISOString();
      await delay(1_100);

      const opening = {
        consentId,
        mediaType: 'audio/flac',
        sampleRateHz: 16_000,
        channelCount: 1,
        muteMode: 'default',
      };
      // Without measurement the server rejects the start time.
      const rejected = await request<{ code: string }>(
        'POST',
        `/participants/${participantId}/recording-sessions`,
        token,
        { ...opening, startedAt: assumed, clockUncertaintyMs: 50 },
        { 'idempotency-key': randomUUID() },
      );
      expect(rejected.status).toBe(422);
      expect(rejected.body.code).toBe('invalid_recording_timing');

      const opened = await request<RecordingSession>(
        'POST',
        `/participants/${participantId}/recording-sessions`,
        token,
        {
          ...opening,
          startedAt: new Date(Math.round(start.serverTimeMs)).toISOString(),
          clockUncertaintyMs: start.uncertaintyMs + 50,
        },
        { 'idempotency-key': randomUUID() },
      );
      expect(opened.status).toBe(201);

      const sha = createHash('sha256').update(audio).digest('hex');
      for (const sequence of [0, 1]) {
        if (sequence === 1) await delay(1_000);
        const chunk = await request<{ code?: string }>(
          'PUT',
          `/recording-sessions/${opened.body.id}/chunks/${sequence}`,
          token,
          audio,
          {
            'x-chunk-sha256': sha,
            'x-chunk-start-ms': String(sequence * 1_000),
            'x-chunk-duration-ms': '1000',
          },
        );
        expect(chunk.status, chunk.body.code).toBe(201);
      }

      // The sealed manifest carries samples in the shape the desktop writes.
      const samples = await burst(token, 3);
      const manifest: RecordingFinalize = {
        expectedChunkCount: 2,
        captureGaps: [],
        clockSamples: [
          {
            offsetMs: 0,
            estimatedServerTime: new Date(
              Math.round(start.serverTimeMs),
            ).toISOString(),
            uncertaintyMs: start.uncertaintyMs,
          },
          {
            offsetMs: Math.round(samples.at - firstSampleAt),
            estimatedServerTime: new Date(
              Math.round(samples.serverTimeMs),
            ).toISOString(),
            uncertaintyMs: samples.uncertaintyMs,
          },
        ],
      };
      const sealed = await request<{ session: RecordingSession }>(
        'PUT',
        `/recording-sessions/${opened.body.id}/finalization`,
        token,
        manifest,
      );
      expect(sealed.status).toBe(200);
      expect(sealed.body.session.status).toBe('finalized');
    },
    20_000,
  );
});
