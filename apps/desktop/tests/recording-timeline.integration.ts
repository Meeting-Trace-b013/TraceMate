/**
 * The meeting timeline end to end (REC-01 to REC-07): simulated laptops with
 * wrong clocks, slow networks and delayed audio record one room through the
 * real desktop code into the real API and PostgreSQL. The tracks are then
 * rebuilt from what the server stored and compared with when each sample was
 * really heard. Every sample carries that time (see fakes/laptop.ts).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { estimateServerTime } from '@tracemate/shared';
import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  createLaptop,
  roomCycle,
  type Laptop,
  type LaptopOptions,
} from './fakes/laptop';

/**
 * The real API, loaded by paths the desktop typecheck does not follow: its
 * modules depend on their own Fastify type augmentation.
 */
interface Api {
  listen(options: { host: string; port: number }): Promise<string>;
  close(): Promise<void>;
}
const apiRoot = '../../api';
const { buildServer } = (await import(`${apiRoot}/src/server.js`)) as {
  buildServer(config: unknown): Api;
};
const { readApiConfig } = (await import(
  `${apiRoot}/src/config/environment.js`
)) as { readApiConfig(env: NodeJS.ProcessEnv): { database?: unknown } };
const { applyMigrations } = (await import(
  `${apiRoot}/src/db/migrations.js`
)) as { applyMigrations(database: unknown): Promise<void> };
const { currentAgreements } = (await import(
  `${apiRoot}/tests/agreements.js`
)) as { currentAgreements: { recordingVersion: string } };
const { audioVolumeSupported } = (await import(
  `${apiRoot}/tests/platform.js`
)) as { audioVolumeSupported: boolean };

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const password = 'Disposable timeline password';

interface StoredChunk {
  sessionId: string;
  sequence: number;
  /** Room sample numbers: when the audio was really heard, times 16. */
  firstSample: number;
  samples: Int16Array;
  /** Where the server's data puts the first sample, and its bound. */
  placedAt: number;
  /**
   * The clock's bound from the server's data, and how far the capture's own
   * start can be off (ADR 010: the manifest's samples cover only the clock).
   */
  uncertaintyMs: number;
  startOffsetMs: number;
  durationMs: number;
}

interface Track {
  startedAt: number;
  clockUncertaintyMs: number;
  chunks: StoredChunk[];
}

describe.skipIf(!audioVolumeSupported)('the meeting timeline', () => {
  let app: Api;
  let origin: string;
  let databaseName: string;
  let root: string;
  let db: Client;
  let laptops: Laptop[];

  beforeAll(async () => {
    await admin.connect();
  });
  afterAll(async () => {
    await admin.end();
  });

  beforeEach(async () => {
    laptops = [];
    databaseName = `tracemate_timeline_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    root = await mkdtemp(join(tmpdir(), 'tracemate-timeline-'));
    await mkdir(join(root, 'api'), { mode: 0o700 });
    const url = new URL(databaseUrl);
    url.pathname = `/${databaseName}`;
    const config = readApiConfig({
      DATABASE_URL: url.href,
      JWT_SECRET: randomBytes(32).toString('base64url'),
      API_LOG_LEVEL: 'silent',
      API_AUDIO_STORAGE_DIRECTORY: join(root, 'api'),
    });
    await applyMigrations(config.database);
    app = buildServer(config);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    db = new Client({ connectionString: url.href });
    await db.connect();
  });

  afterEach(async () => {
    try {
      for (const laptop of laptops) await laptop.close();
      await app?.close();
      await db?.end();
    } finally {
      await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      await rm(root, { recursive: true, force: true });
    }
  });

  async function request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<T> {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        'idempotency-key': randomUUID(),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const answer: unknown = await response.json();
    expect(
      response.ok,
      `${method} ${path}: ${response.status} ${JSON.stringify(answer)}`,
    ).toBe(true);
    return answer as T;
  }

  /** A signed-in laptop of a new account, which consents when it registers. */
  async function laptop(
    name: string,
    options: Partial<LaptopOptions> = {},
  ): Promise<Laptop> {
    const email = `${name}-${randomUUID()}@example.test`;
    await request('POST', '/auth/accounts', undefined, {
      email,
      password,
      displayName: name,
      agreements: currentAgreements,
    });
    await mkdir(join(root, name));
    const created = createLaptop({
      origin,
      root: join(root, name),
      email,
      password,
      ...options,
    });
    laptops.push(created);
    await created.signIn();
    return created;
  }

  /** A live meeting of the first laptop's project with everyone a member. */
  async function meetingFor(host: Laptop, others: Laptop[]) {
    const token = await host.token();
    const project = await request<{ id: string }>('POST', '/projects', token, {
      name: 'Timeline',
    });
    for (const other of others) {
      const session = await other.account.getSession();
      if (session.status !== 'signed-in') throw new Error('Not signed in.');
      await request('POST', `/projects/${project.id}/members`, token, {
        email: session.session.user.email,
        roleKey: 'member',
      });
    }
    const { id } = await request<{ id: string }>(
      'POST',
      `/projects/${project.id}/meetings`,
      token,
      { title: 'Timeline', startsAt: new Date().toISOString() },
    );
    await request('PATCH', `/meetings/${id}`, token, { status: 'in_progress' });
    return {
      id,
      record: (recording: boolean) =>
        request('PUT', `/meetings/${id}/recording`, token, { recording }),
      end: () =>
        request('PATCH', `/meetings/${id}`, token, { status: 'ended' }),
    };
  }

  const consent = async (of: Laptop, decision: 'granted' | 'withdrawn') =>
    request(
      'POST',
      '/users/me/recording-consent',
      await of.token(),
      decision === 'granted'
        ? { decision, noticeVersion: currentAgreements.recordingVersion }
        : { decision },
    );

  /** Server time minus room time (this process's monotonic clock). */
  async function serverOffset() {
    let best = { rtt: Number.POSITIVE_INFINITY, offset: 0 };
    for (let index = 0; index < 40; index += 1) {
      const sent = performance.now();
      const { rows } = await db.query<{ now: number }>(
        'SELECT extract(epoch FROM clock_timestamp())::double precision * 1000 AS now',
      );
      const received = performance.now();
      if (received - sent < best.rtt)
        best = {
          rtt: received - sent,
          offset: rows[0]!.now - (sent + received) / 2,
        };
    }
    return best.offset;
  }

  const recording = (of: Laptop) =>
    vi.waitFor(
      () =>
        expect(
          of.recorder.snapshot().recordedMs,
          of.lastStart(),
        ).toBeGreaterThan(0),
      { timeout: 5_000, interval: 5 },
    );

  /** Waits until the laptop's queue is empty and its manifest is sealed. */
  async function settled(of: Laptop, meetingId: string, participantId: string) {
    await vi.waitFor(
      async () => {
        const status = await of.uploads.status({ meetingId, participantId });
        expect({
          waiting: status.waiting,
          failed: status.failed,
          seal: status.seal,
          refusals: of.refusals,
        }).toEqual({ waiting: 0, failed: 0, seal: 'sealed', refusals: [] });
      },
      { timeout: 15_000, interval: 50 },
    );
  }

  /**
   * Rebuilds a participant's track from the server's rows, as the speech
   * worker does: a chunk's offset on its session, then the session's clock.
   */
  async function rebuild(
    of: Laptop,
    participantId: string,
    offset: number,
  ): Promise<Track[]> {
    const { rows: sessions } = await db.query(
      `SELECT id, started_at, clock_uncertainty_ms, clock_samples, capture_gaps
       FROM recording_sessions WHERE participant_id = $1 ORDER BY started_at`,
      [participantId],
    );
    const tracks: Track[] = [];
    for (const session of sessions) {
      const startedAt = (session.started_at as Date).getTime();
      const samples = (
        session.clock_samples as {
          offsetMs: number;
          estimatedServerTime: string;
          uncertaintyMs: number;
        }[]
      ).map((sample) => ({
        at: sample.offsetMs,
        serverTimeMs: Date.parse(sample.estimatedServerTime),
        uncertaintyMs: sample.uncertaintyMs,
        rttMs: 0,
      }));
      const { rows } = await db.query(
        `SELECT sequence, start_offset_ms, duration_ms, sha256
         FROM audio_chunks WHERE session_id = $1 ORDER BY sequence`,
        [session.id],
      );
      const place = (at: number) =>
        estimateServerTime(samples, at) ?? {
          serverTimeMs: startedAt + at,
          uncertaintyMs: Number(session.clock_uncertainty_ms),
        };
      tracks.push({
        startedAt,
        clockUncertaintyMs: Number(session.clock_uncertainty_ms),
        chunks: rows.map((row) => {
          const startOffsetMs = Number(row.start_offset_ms);
          const audio = of.audio.get(String(row.sha256));
          if (!audio) throw new Error('The server holds unknown audio.');
          const placed = place(startOffsetMs);
          // The value says which 2 s of the room it is, the place which one.
          const nominal = (placed.serverTimeMs - offset) * 16;
          const firstSample =
            Math.round((nominal - audio[0]!) / roomCycle) * roomCycle +
            audio[0]!;
          return {
            sessionId: String(session.id),
            sequence: Number(row.sequence),
            firstSample,
            samples: audio,
            placedAt: placed.serverTimeMs,
            uncertaintyMs: placed.uncertaintyMs + placedWithin(of, firstSample),
            startOffsetMs,
            durationMs: Number(row.duration_ms),
          };
        }),
      });
    }
    return tracks;
  }

  const placedWithin = (of: Laptop, sample: number) =>
    of.stretches.findLast((entry) => entry.firstSample <= sample)!
      .placedWithinMs;

  /** Every property a stored track must have, whatever the scenario. */
  function check(track: Track[], offset: number) {
    const chunks = track.flatMap((entry) => entry.chunks);
    expect(chunks.length).toBeGreaterThan(0);
    for (const entry of track)
      expect(entry.chunks.map((chunk) => chunk.sequence)).toEqual(
        entry.chunks.map((_, index) => index),
      );
    // The session's own start covers everything, so it needs no allowance.
    for (const { startedAt, clockUncertaintyMs, chunks: own } of track)
      expect(
        Math.abs(startedAt - (own[0]!.firstSample / 16 + offset)),
      ).toBeLessThanOrEqual(clockUncertaintyMs + 2);
    let previous: StoredChunk | null = null;
    for (const chunk of chunks) {
      const { samples, firstSample } = chunk;
      // The samples are the room's, in order and with none missing inside.
      for (let index = 1; index < samples.length; index += 1)
        if (samples[index] !== (firstSample + index) % roomCycle)
          throw new Error(`Chunk ${chunk.sequence} is not contiguous audio.`);
      expect(chunk.durationMs).toBe(Math.ceil(samples.length / 16));
      // It is placed when it was heard, within the bound the data claims.
      const heardAt = firstSample / 16 + offset;
      expect(
        Math.abs(chunk.placedAt - heardAt),
        `chunk ${chunk.sequence} is ${(chunk.placedAt - heardAt).toFixed(1)} ms off`,
      ).toBeLessThanOrEqual(chunk.uncertaintyMs + 2);
      if (previous) {
        const end = previous.startOffsetMs + previous.durationMs;
        expect(chunk.startOffsetMs).toBeGreaterThanOrEqual(end);
        expect(firstSample).toBeGreaterThanOrEqual(
          previous.firstSample + previous.samples.length,
        );
        // Contiguous audio stays contiguous.
        if (firstSample === previous.firstSample + previous.samples.length)
          expect(chunk.startOffsetMs).toBe(end);
      }
      previous = chunk;
    }
  }

  /** The first stored sample of each capture is the first one it heard. */
  function checkNothingLostAtStart(of: Laptop, track: Track[]) {
    const starts = new Set(
      track.flatMap((entry) => entry.chunks.map((chunk) => chunk.firstSample)),
    );
    for (const stretch of of.stretches.filter((entry) => entry.accepted > 0))
      expect(
        starts.has(stretch.firstSample),
        `capture ${stretch.generation} lost its beginning`,
      ).toBe(true);
  }

  /** Two microphones heard the same samples: they must land together. */
  function checkAligned(a: Track[], b: Track[]) {
    let compared = 0;
    for (const x of a.flatMap((entry) => entry.chunks))
      for (const y of b.flatMap((entry) => entry.chunks)) {
        const first = Math.max(x.firstSample, y.firstSample);
        const last = Math.min(
          x.firstSample + x.samples.length,
          y.firstSample + y.samples.length,
        );
        if (first >= last) continue;
        const apart =
          x.placedAt +
          (first - x.firstSample) / 16 -
          (y.placedAt + (first - y.firstSample) / 16);
        expect(Math.abs(apart)).toBeLessThanOrEqual(
          x.uncertaintyMs + y.uncertaintyMs + 2,
        );
        compared += 1;
      }
    expect(compared).toBeGreaterThan(0);
  }

  const sessionsOf = async (participantId: string) =>
    (
      await db.query<{ started_at: Date; clock_uncertainty_ms: number }>(
        `SELECT started_at, clock_uncertainty_ms FROM recording_sessions
         WHERE participant_id = $1`,
        [participantId],
      )
    ).rows;

  const grantsOf = async (participantId: string) =>
    (
      await db.query<{ recorded_at: Date }>(
        `SELECT recorded_at FROM consent_records
         WHERE participant_id = $1 AND decision = 'granted' ORDER BY event_number`,
        [participantId],
      )
    ).rows.map((row) => row.recorded_at.getTime());

  it('keeps every participant on one timeline over two windows, a mute, late joiners, wrong clocks and late uploads', async () => {
    const host = await laptop('host', { wallSkewMs: 120_000 });
    const early = await laptop('early', {
      wallSkewMs: -120_000,
      monotonicOffsetMs: 5_000_000,
      driftPpm: 80,
      upMs: 12,
      downMs: 2,
      firstDeliveryMs: 320,
    });
    const late = await laptop('late', { wallSkewMs: 700, deliveryMs: 30 });
    const meeting = await meetingFor(host, [early, late]);
    const hostId = await host.join(meeting.id);
    const earlyId = await early.join(meeting.id);
    // Nothing of this laptop uploads before the meeting is over.
    early.unreachable.add(/\/chunks\/|\/recording-sessions$/u);
    host.enterRoom(meeting.id);
    early.enterRoom(meeting.id);
    late.enterRoom(meeting.id);

    await meeting.record(true);
    await Promise.all([recording(host), recording(early)]);
    // A late joiner: joining gives the consent grant of this meeting.
    const lateId = await late.join(meeting.id);
    await recording(late);
    await delay(1_200);
    host.mute('muted');
    await delay(700);
    host.mute('unmuted');
    await delay(1_600);
    await meeting.record(false);
    await delay(300);
    await meeting.record(true);
    await delay(200);
    await Promise.all([recording(host), recording(early), recording(late)]);
    await delay(2_300);
    await meeting.end();
    early.unreachable.clear();

    await settled(host, meeting.id, hostId);
    await settled(early, meeting.id, earlyId);
    await settled(late, meeting.id, lateId);

    const offset = await serverOffset();
    const hostTrack = await rebuild(host, hostId, offset);
    const earlyTrack = await rebuild(early, earlyId, offset);
    const lateTrack = await rebuild(late, lateId, offset);
    // Three captures of the Host: before and after the mute, then window 2.
    expect(host.stretches).toHaveLength(3);
    for (const [of, track] of [
      [host, hostTrack],
      [early, earlyTrack],
      [late, lateTrack],
    ] as const) {
      check(track, offset);
      checkNothingLostAtStart(of, track);
    }
    checkAligned(hostTrack, earlyTrack);
    checkAligned(hostTrack, lateTrack);
    checkAligned(earlyTrack, lateTrack);

    // No stored sample was heard before its owner's consent.
    const [granted] = await grantsOf(lateId);
    expect(
      lateTrack[0]!.chunks[0]!.firstSample / 16 + offset,
    ).toBeGreaterThanOrEqual(granted!);
  }, 60_000);

  it('records someone whose microphone opens right after they consent, with and without a server clock', async () => {
    const host = await laptop('host');
    const quick = await laptop('quick', { microphoneOpenMs: 0 });
    // No server time until well after the start, so the laptop's own clock,
    // 600 ms fast, dates the start until it can be corrected.
    const unmeasured = await laptop('unmeasured', {
      microphoneOpenMs: 0,
      wallSkewMs: 600,
    });
    const meeting = await meetingFor(host, [quick, unmeasured]);
    await consent(quick, 'withdrawn');
    await host.join(meeting.id);
    const quickId = await quick.join(meeting.id);
    unmeasured.unreachable.add(/\/time$/u);
    quick.enterRoom(meeting.id);
    unmeasured.enterRoom(meeting.id);
    await meeting.record(true);
    await delay(300);
    // Nothing is captured without consent, although the Host records.
    expect(quick.stretches).toEqual([]);

    await consent(quick, 'granted');
    const unmeasuredId = await unmeasured.join(meeting.id);
    await Promise.all([recording(quick), recording(unmeasured)]);
    await delay(1_000);
    expect(await sessionsOf(unmeasuredId)).toEqual([]);
    unmeasured.unreachable.clear();
    await delay(1_500);
    await meeting.end();
    await settled(quick, meeting.id, quickId);
    await settled(unmeasured, meeting.id, unmeasuredId);

    const offset = await serverOffset();
    for (const [of, id] of [
      [quick, quickId],
      [unmeasured, unmeasuredId],
    ] as const) {
      const track = await rebuild(of, id, offset);
      check(track, offset);
      checkNothingLostAtStart(of, track);
      const granted = (await grantsOf(id)).at(-1)!;
      expect(
        track[0]!.chunks[0]!.firstSample / 16 + offset,
      ).toBeGreaterThanOrEqual(granted);
      // The strict server rule holds, it was not relaxed.
      expect(
        track[0]!.startedAt - track[0]!.clockUncertaintyMs,
      ).toBeGreaterThanOrEqual(granted);
    }
  }, 60_000);

  it('keeps the first audio after consent is withdrawn and given again, and none from between', async () => {
    const host = await laptop('host');
    // A slow, uneven link makes the first session's bound wide.
    const person = await laptop('person', {
      microphoneOpenMs: 0,
      upMs: 70,
      downMs: 10,
    });
    const meeting = await meetingFor(host, [person]);
    await host.join(meeting.id);
    const personId = await person.join(meeting.id);
    person.enterRoom(meeting.id);
    await meeting.record(true);
    await recording(person);
    await delay(1_500);
    const withdrawnAt = performance.now();
    await consent(person, 'withdrawn');
    await vi.waitFor(
      () => expect(person.recorder.snapshot().status).toBe('idle'),
      { timeout: 4_000 },
    );
    // The link is fast now, so the new session starts just after the grant.
    person.link.upMs = 1;
    person.link.downMs = 1;
    // Past the API's 2 s tolerance after a withdrawal, which could hide audio
    // wrongly dated before the new grant.
    await delay(2_500);
    const grantedAt = performance.now();
    await consent(person, 'granted');
    await vi.waitFor(() => expect(person.stretches).toHaveLength(2), {
      timeout: 4_000,
    });
    await delay(2_200);
    await meeting.end();
    await settled(person, meeting.id, personId);

    const offset = await serverOffset();
    const track = await rebuild(person, personId, offset);
    check(track, offset);
    checkNothingLostAtStart(person, track);
    // The API's own tolerance after a withdrawal is 2 s (ADR 037); nothing
    // lies between that and the new grant.
    for (const chunk of track.flatMap((entry) => entry.chunks)) {
      const heard = chunk.firstSample / 16;
      expect(heard < withdrawnAt + 2_200 || heard >= grantedAt).toBe(true);
    }
  }, 60_000);

  /**
   * Dates a laptop's recordings in its journal the way versions before
   * REC-01 did: from the arrival of the first batch, less 50 ms, with 50 ms
   * for that added to the clock's bound. Here the batch took 15 ms, so the
   * start is 35 ms before the truth. `earlierMs` moves it further back.
   */
  function dateAsBefore(
    name: string,
    of: Laptop,
    offset: number,
    earlierMs = 0,
  ) {
    using journal = new DatabaseSync(
      join(root, name, 'recordings', 'v1', 'journal.sqlite'),
    );
    for (const stretch of of.stretches) {
      const row = journal
        .prepare(
          'SELECT started_at, clock_uncertainty_ms FROM recording_sessions WHERE id = ?',
        )
        .get(stretch.sessionId) as {
        started_at: string;
        clock_uncertainty_ms: number;
      };
      const start = Math.round(
        stretch.firstSample / 16 + offset - 35 - earlierMs,
      );
      const bound =
        50 +
        Math.max(
          1,
          row.clock_uncertainty_ms - Math.ceil(stretch.placedWithinMs),
        );
      for (const [table, column] of [
        ['recording_sessions', 'id'],
        ['upload_sessions', 'anchor_session_id'],
      ] as const)
        journal
          .prepare(
            `UPDATE ${table} SET started_at = ?, clock_uncertainty_ms = ?
             WHERE ${column} = ?`,
          )
          .run(new Date(start).toISOString(), bound, stretch.sessionId);
      journal
        .prepare(
          `UPDATE recording_clock_samples SET offset_ms = offset_ms + ?
           WHERE session_id = ?`,
        )
        .run(Date.parse(row.started_at) - start, stretch.sessionId);
    }
  }

  it('recovers refused recordings onto the same timeline, once, and leaves unproven ones blocked (REC-06, REC-07)', async () => {
    const host = await laptop('host');
    const eligible = await laptop('eligible', { wallSkewMs: 90_000 });
    const unproven = await laptop('unproven');
    const meeting = await meetingFor(host, [eligible, unproven]);
    const hostId = await host.join(meeting.id);
    const eligibleId = await eligible.join(meeting.id);
    const unprovenId = await unproven.join(meeting.id);
    // Neither recording is registered before its journal looks like an old one.
    for (const of of [eligible, unproven])
      of.unreachable.add(/\/recording-sessions$/u);
    for (const of of [host, eligible, unproven]) of.enterRoom(meeting.id);
    // The consents are clearly older than the Host's press, so only the press
    // can refuse an early start.
    await delay(1_000);
    for (let window = 1; window <= 2; window += 1) {
      await meeting.record(true);
      await vi.waitFor(
        () => {
          for (const of of [host, eligible, unproven])
            expect(of.stretches).toHaveLength(window);
        },
        { timeout: 5_000, interval: 5 },
      );
      await delay(2_300);
      await meeting.record(false);
      await delay(300);
    }
    await meeting.end();
    await settled(host, meeting.id, hostId);

    // The Host processes the meeting without the two who are missing.
    const token = await host.token();
    const job = await request<{ id: string }>(
      'POST',
      `/meetings/${meeting.id}/processing-jobs`,
      token,
      { omitParticipantIds: [eligibleId, unprovenId] },
    );
    const jobs = async () => ({
      jobs: (await db.query('SELECT id FROM processing_jobs')).rows,
      inputs: (await db.query('SELECT * FROM job_inputs ORDER BY 1, 2, 3'))
        .rows,
    });
    const processed = await jobs();
    expect(processed.jobs).toEqual([{ id: job.id }]);

    const offset = await serverOffset();
    dateAsBefore('eligible', eligible, offset);
    dateAsBefore('unproven', unproven, offset, 500);
    // The Host pressed record 8 ms before the first sample was heard, so the
    // old estimate falls before the press and the truth does not.
    const windows = (
      await db.query<{ started_at: Date }>(
        'SELECT started_at FROM meeting_recording_windows ORDER BY started_at',
      )
    ).rows;
    expect(windows).toHaveLength(2);
    for (const [index, window] of windows.entries())
      await db.query(
        'UPDATE meeting_recording_windows SET started_at = $1 WHERE started_at = $2',
        [
          new Date(
            Math.floor(
              eligible.stretches[index]!.firstSample / 16 + offset - 8,
            ),
          ),
          window.started_at,
        ],
      );

    const status = (of: Laptop, participantId: string) =>
      of.uploads.status({ meetingId: meeting.id, participantId });
    for (const [of, participantId] of [
      [eligible, eligibleId],
      [unproven, unprovenId],
    ] as const) {
      of.unreachable.clear();
      of.uploads.hintNetworkOnline();
      await vi.waitFor(
        async () =>
          expect(await status(of, participantId)).toMatchObject({
            phase: 'blocked',
            reason: 'recording_window_mismatch',
            recovery: 'available',
          }),
        { timeout: 10_000, interval: 50 },
      );
      expect(of.refusals).toEqual(['session_blocked group_recording_inactive']);
      expect(await sessionsOf(participantId)).toEqual([]);
    }

    // Without the network nothing changes. Then every press together is one
    // recovery.
    const retry = (of: Laptop, participantId: string) =>
      of.uploads.retryNow({ meetingId: meeting.id, participantId });
    eligible.unreachable.add(/\/recording-evidence$/u);
    expect(await retry(eligible, eligibleId)).toMatchObject({
      phase: 'blocked',
      recovery: 'unreachable',
    });
    eligible.unreachable.clear();
    await Promise.all(
      Array.from({ length: 4 }, () => retry(eligible, eligibleId)),
    );
    expect(await retry(unproven, unprovenId)).toMatchObject({
      phase: 'blocked',
      reason: 'timing_unverified',
      recovery: 'none',
    });
    await vi.waitFor(
      async () =>
        expect(await status(eligible, eligibleId)).toMatchObject({
          phase: 'idle',
          waiting: 0,
          failed: 0,
          seal: 'sealed',
        }),
      { timeout: 15_000, interval: 50 },
    );
    expect(eligible.refusals).toHaveLength(1);
    await retry(eligible, eligibleId);

    // One session, every sample where it was heard, beside the Host's.
    const track = await rebuild(eligible, eligibleId, offset);
    expect(track).toHaveLength(1);
    check(track, offset);
    checkNothingLostAtStart(eligible, track);
    checkAligned(track, await rebuild(host, hostId, offset));
    const stored = track[0]!.chunks.reduce(
      (total, chunk) => total + chunk.samples.length,
      0,
    );
    const journal = await status(eligible, eligibleId);
    expect(track[0]!.chunks).toHaveLength(journal.saved);
    expect(journal.uploaded).toBe(journal.saved);
    // Only what was heard after the Host's stop is missing.
    const heard = eligible.stretches.reduce(
      (total, stretch) => total + stretch.accepted,
      0,
    );
    expect(stored).toBeLessThanOrEqual(heard);

    expect(await sessionsOf(unprovenId)).toEqual([]);
    // Late audio changes no job and starts none (ADR 030).
    expect(await jobs()).toEqual(processed);
  }, 90_000);
});
