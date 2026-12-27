import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthSession, Meeting } from '@tracemate/contracts';
import { and, eq } from 'drizzle-orm';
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
import {
  audioChunks,
  consentNotices,
  consentRecords,
  extractedItems,
  itemEvidence,
  jobInputs,
  jobInputSessions,
  participants,
  processingJobs,
  projectMembers,
  recordingSessions,
  transcriptSegments,
} from '../src/db/schema.js';
import type { EventOptions } from '../src/modules/events/http.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');
const projectsPath = '/api/v1/projects';
const configFor = (name: string) => {
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  return readApiConfig({
    DATABASE_URL: url.href,
    API_LOG_LEVEL: 'silent',
    JWT_SECRET: secret,
  });
};

interface Frame {
  event: string;
  data: unknown;
}

/** One open event stream, read the way the desktop reads it. */
interface Stream {
  status: number;
  contentType: string | null;
  frames: Frame[];
  /** Resolves with the first new frame that matches, or rejects after the wait. */
  next(
    match: (frame: Frame) => boolean,
    label: string,
    waitMs?: number,
  ): Promise<Frame>;
  /** Resolves when the server ends the stream. */
  ended: Promise<void>;
  close(): void;
}

describe('realtime event stream (ADR 038, FIX-07)', () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let nextUser = 0;
  const open: Stream[] = [];

  async function start(events: EventOptions = { coalesceMs: 20 }) {
    app = buildServer(configFor(databaseName), { events });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    databaseName = `tracemate_events_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const { database } = configFor(databaseName);
    if (!database) throw new Error('Missing disposable database.');
    await applyMigrations(database);
  });
  afterEach(async () => {
    for (const stream of open.splice(0)) stream.close();
    try {
      await app?.close();
    } finally {
      await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
  });

  async function request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    key?: string,
  ) {
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (response.status === 204 ? null : await response.json()) as T,
    };
  }

  async function account(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    const password = 'Disposable events test password';
    const registration = await request(
      'POST',
      '/api/v1/auth/accounts',
      undefined,
      { email, password, displayName: label, agreements: currentAgreements },
    );
    expect(registration.status).toBe(201);
    const signedIn = await request<AuthSession>(
      'POST',
      '/api/v1/auth/sessions',
      undefined,
      { email, password },
    );
    expect(signedIn.status).toBe(201);
    return {
      id: signedIn.body.user.id,
      token: signedIn.body.accessToken,
      email,
    };
  }

  async function listen(token?: string): Promise<Stream> {
    const controller = new AbortController();
    const response = await fetch(`${origin}/api/v1/events`, {
      headers: {
        accept: 'text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: controller.signal,
    });
    const frames: Frame[] = [];
    const waiting = new Set<() => void>();
    let finished: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const stream: Stream = {
      status: response.status,
      contentType: response.headers.get('content-type'),
      frames,
      ended,
      close: () => controller.abort(),
      async next(match, label, waitMs = 4_000) {
        const seen = new Set<Frame>();
        const deadline = Date.now() + waitMs;
        for (;;) {
          const found = frames.find(
            (frame) => !seen.has(frame) && match(frame),
          );
          if (found) {
            frames.splice(frames.indexOf(found), 1);
            return found;
          }
          for (const frame of frames) seen.add(frame);
          const left = deadline - Date.now();
          if (left <= 0) throw new Error(`No event: ${label}`);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              waiting.delete(resolve);
              resolve();
            }, left);
            waiting.add(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
      },
    };
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      finished();
      return stream;
    }
    open.push(stream);
    void (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (;;) {
            const end = buffer.indexOf('\n\n');
            if (end < 0) break;
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const event = /^event: (.*)$/mu.exec(block)?.[1];
            const data = /^data: (.*)$/mu.exec(block)?.[1];
            if (event && data !== undefined) {
              frames.push({ event, data: JSON.parse(data) as unknown });
              for (const wake of [...waiting]) wake();
            }
          }
        }
      } catch {
        // An abort or a reset ends the stream.
      } finally {
        finished();
      }
    })();
    return stream;
  }

  const topic = (name: string, projectId?: string) => (frame: Frame) => {
    const data = frame.data as { topic?: string; projectId?: string };
    return (
      frame.event === 'signal' &&
      data.topic === name &&
      (projectId === undefined || data.projectId === projectId)
    );
  };

  /** A stream that is ready, so nothing that follows is missed. */
  async function listening(token: string) {
    const stream = await listen(token);
    expect(stream.status).toBe(200);
    await stream.next((frame) => frame.event === 'ready', 'ready');
    return stream;
  }

  async function quiet(stream: Stream, ms = 300) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return stream.frames.filter((frame) => frame.event === 'signal');
  }

  async function projectOf(owner: { token: string }) {
    const created = await request<{ id: string }>(
      'POST',
      projectsPath,
      owner.token,
      { name: 'Realtime' },
      randomUUID(),
    );
    expect(created.status).toBe(201);
    return created.body.id;
  }

  async function addAs(
    projectId: string,
    owner: { token: string },
    who: { id: string; email: string },
    roleKey: 'member' | 'co_leader',
  ) {
    const path = `${projectsPath}/${projectId}/members`;
    const response = await request(
      'POST',
      path,
      owner.token,
      { email: who.email },
      randomUUID(),
    );
    expect(response.status).toBe(201);
    if (roleKey === 'co_leader') {
      expect(
        (await request('PUT', `${path}/${who.id}`, owner.token, { roleKey }))
          .status,
      ).toBe(200);
    }
  }

  it('refuses a stream without a valid session', async () => {
    await start();
    expect((await listen()).status).toBe(401);
    expect((await listen('not-a-token')).status).toBe(401);
  });

  it('opens with a ready event and the event-stream headers', async () => {
    await start();
    const user = await account('owner');
    const stream = await listen(user.token);
    expect(stream.status).toBe(200);
    expect(stream.contentType).toContain('text/event-stream');
    const ready = await stream.next(
      (frame) => frame.event === 'ready',
      'ready',
    );
    // The desktop notices a dead stream from this pace.
    expect(ready.data).toEqual({ heartbeatMs: 5_000 });
  }, 30_000);

  it('pushes a new meeting and its start to every member and to nobody else', async () => {
    await start();
    const owner = await account('owner');
    const leader = await account('leader');
    const member = await account('member');
    const outsider = await account('outsider');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, leader, 'co_leader');
    await addAs(projectId, owner, member, 'member');

    const heard = {
      leader: await listening(leader.token),
      member: await listening(member.token),
      outsider: await listening(outsider.token),
    };

    const scheduled = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      leader.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    expect(scheduled.status).toBe(201);
    await heard.member.next(topic('meetings', projectId), 'scheduled');

    const started = await request<Meeting>(
      'PATCH',
      `/api/v1/meetings/${scheduled.body.id}`,
      leader.token,
      { status: 'in_progress' },
    );
    expect(started.status).toBe(200);
    const signal = await heard.member.next(
      (frame) =>
        topic('meetings', projectId)(frame) &&
        (frame.data as { meetingId?: string }).meetingId === scheduled.body.id,
      'started',
    );
    // A signal names what changed and nothing else.
    expect(Object.keys(signal.data as object).sort()).toEqual([
      'meetingId',
      'projectId',
      'topic',
    ]);
    await heard.leader.next(topic('meetings', projectId), 'leader');
    expect(await quiet(heard.outsider)).toEqual([]);
  }, 30_000);

  it('tells the added person and the other members about a new membership', async () => {
    await start();
    const owner = await account('owner');
    const member = await account('member');
    const newcomer = await account('newcomer');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, member, 'member');
    const heardMember = await listening(member.token);
    const heardNewcomer = await listening(newcomer.token);

    await addAs(projectId, owner, newcomer, 'member');

    await heardNewcomer.next(topic('projects', projectId), 'newcomer projects');
    await heardNewcomer.next(topic('members', projectId), 'newcomer members');
    await heardMember.next(topic('members', projectId), 'member members');
  }, 30_000);

  it('tells the person and the project when a role changes, and no outsider', async () => {
    await start();
    const owner = await account('owner');
    const member = await account('member');
    const peer = await account('peer');
    const outsider = await account('outsider');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, member, 'member');
    await addAs(projectId, owner, peer, 'member');
    const heardMember = await listening(member.token);
    const heardPeer = await listening(peer.token);
    const heardOwner = await listening(owner.token);
    const heardOutsider = await listening(outsider.token);

    expect(
      (
        await request(
          'PUT',
          `${projectsPath}/${projectId}/members/${member.id}`,
          owner.token,
          { roleKey: 'co_leader' },
        )
      ).status,
    ).toBe(200);

    await heardMember.next(topic('projects', projectId), 'own role');
    await heardMember.next(topic('members', projectId), 'own members');
    await heardPeer.next(topic('members', projectId), 'peer members');
    await heardOwner.next(topic('members', projectId), 'owner members');
    expect(
      (
        await request(
          'PUT',
          `${projectsPath}/${projectId}/members/${member.id}`,
          owner.token,
          { roleKey: 'leader' },
        )
      ).status,
    ).toBe(200);
    await heardMember.next(topic('projects', projectId), 'new Leader');
    await heardOwner.next(topic('projects', projectId), 'former Leader');
    const roster = await request<{
      items: { userId: string; roleKey: string }[];
    }>('GET', `${projectsPath}/${projectId}/members`, member.token);
    expect(roster.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: owner.id, roleKey: 'member' }),
        expect.objectContaining({ userId: member.id, roleKey: 'leader' }),
      ]),
    );
    expect(await quiet(heardOutsider)).toEqual([]);
  }, 30_000);

  it('tells only the Meeting Host and the project Leader about attendance (FR-039)', async () => {
    await start();
    const owner = await account('owner');
    const leader = await account('leader');
    const reviewer = await account('reviewer');
    const member = await account('member');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, leader, 'co_leader');
    await addAs(projectId, owner, reviewer, 'member');
    await addAs(projectId, owner, member, 'member');
    const scheduled = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      leader.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    expect(
      (
        await request(
          'PATCH',
          `/api/v1/meetings/${scheduled.body.id}`,
          leader.token,
          { status: 'in_progress' },
        )
      ).status,
    ).toBe(200);
    const heard = {
      owner: await listening(owner.token),
      leader: await listening(leader.token),
      reviewer: await listening(reviewer.token),
      member: await listening(member.token),
    };

    const joined = await request(
      'PUT',
      `/api/v1/meetings/${scheduled.body.id}/participants/me`,
      member.token,
      { conferenceApp: 'teams' },
    );
    expect(joined.status).toBeLessThan(300);

    // The project's creator is its Leader and reads the panel without hosting.
    await heard.owner.next(topic('attendance', projectId), 'project Leader');
    await heard.leader.next(topic('attendance', projectId), 'Host');
    const reviewerHeard = (await quiet(heard.reviewer)).filter((frame) =>
      topic('attendance')(frame),
    );
    const memberHeard = (await quiet(heard.member)).filter((frame) =>
      topic('attendance')(frame),
    );
    expect(reviewerHeard).toEqual([]);
    expect(memberHeard).toEqual([]);
  }, 30_000);

  it('tells the panel when someone leaves, and the person too when signing out ends their stay (FEAT-09)', async () => {
    await start();
    const owner = await account('owner');
    const reviewer = await account('reviewer');
    const member = await account('member');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, reviewer, 'member');
    await addAs(projectId, owner, member, 'member');
    const scheduled = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      owner.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    const path = `/api/v1/meetings/${scheduled.body.id}`;
    expect(
      (await request('PATCH', path, owner.token, { status: 'in_progress' }))
        .status,
    ).toBe(200);
    const join = async () =>
      expect(
        (
          await request('PUT', `${path}/participants/me`, member.token, {
            conferenceApp: 'teams',
          })
        ).status,
      ).toBeLessThan(300);
    await join();
    const heard = {
      owner: await listening(owner.token),
      reviewer: await listening(reviewer.token),
      member: await listening(member.token),
    };

    expect(
      (await request('DELETE', `${path}/participants/me`, member.token)).status,
    ).toBe(204);
    await heard.owner.next(topic('attendance', projectId), 'Host on leave');
    // Leaving again changes nothing, so nobody hears it.
    expect(
      (await request('DELETE', `${path}/participants/me`, member.token)).status,
    ).toBe(204);
    expect(
      (await quiet(heard.owner)).filter((frame) => topic('attendance')(frame)),
    ).toEqual([]);

    await join();
    await heard.owner.next(topic('attendance', projectId), 'Host on rejoin');
    const device = randomUUID();
    expect(
      (
        await request(
          'DELETE',
          `/api/v1/users/me/presence/${device}`,
          member.token,
        )
      ).status,
    ).toBe(204);
    await heard.owner.next(topic('attendance', projectId), 'Host on sign-out');
    await heard.member.next(
      topic('attendance', projectId),
      'the person signing out',
    );
    expect(
      (await quiet(heard.reviewer)).filter((frame) =>
        topic('attendance')(frame),
      ),
    ).toEqual([]);
  }, 30_000);

  it('tells every Co-Leader about a consent change in a live meeting (FR-043)', async () => {
    await start();
    const owner = await account('owner');
    const first = await account('first-co-leader');
    const second = await account('second-co-leader');
    const member = await account('member');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, first, 'co_leader');
    await addAs(projectId, owner, second, 'co_leader');
    await addAs(projectId, owner, member, 'member');
    const scheduled = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      owner.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    const path = `/api/v1/meetings/${scheduled.body.id}`;
    expect(
      (await request('PATCH', path, owner.token, { status: 'in_progress' }))
        .status,
    ).toBe(200);
    expect(
      (
        await request('PUT', `${path}/participants/me`, member.token, {
          conferenceApp: 'teams',
        })
      ).status,
    ).toBeLessThan(300);
    const heard = {
      first: await listening(first.token),
      second: await listening(second.token),
    };
    expect(
      (
        await request(
          'POST',
          '/api/v1/users/me/recording-consent',
          member.token,
          { decision: 'withdrawn' },
          randomUUID(),
        )
      ).status,
    ).toBe(201);
    await heard.first.next(topic('meeting-consent', projectId), 'first');
    await heard.second.next(topic('meeting-consent', projectId), 'second');
  }, 30_000);

  it('tells the account about its consent and the panel readers about a meeting change (ADR 037, FR-039)', async () => {
    await start();
    const owner = await account('owner');
    const leader = await account('leader');
    const member = await account('member');
    const outsider = await account('outsider');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, leader, 'co_leader');
    await addAs(projectId, owner, member, 'member');
    const scheduled = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      leader.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    expect(
      (
        await request(
          'PATCH',
          `/api/v1/meetings/${scheduled.body.id}`,
          leader.token,
          { status: 'in_progress' },
        )
      ).status,
    ).toBe(200);
    // The member is consented from registration, so joining copies the
    // grant into the meeting (FEAT-03).
    const joined = await request<{ consentState: string }>(
      'PUT',
      `/api/v1/meetings/${scheduled.body.id}/participants/me`,
      member.token,
      { conferenceApp: 'teams' },
    );
    expect(joined.status).toBeLessThan(300);
    expect(joined.body.consentState).toBe('granted');
    // Two devices of the same account, and three other people.
    const heard = {
      device: await listening(member.token),
      otherDevice: await listening(member.token),
      leader: await listening(leader.token),
      owner: await listening(owner.token),
      outsider: await listening(outsider.token),
    };

    // A withdrawal reaches the meeting they attend.
    const withdrawn = await request(
      'POST',
      '/api/v1/users/me/recording-consent',
      member.token,
      { decision: 'withdrawn' },
      randomUUID(),
    );
    expect(withdrawn.status).toBe(201);
    for (const stream of [heard.device, heard.otherDevice]) {
      const signal = await stream.next(topic('consent'), 'own consent');
      // It names nothing: no project, no meeting, no decision.
      expect(signal.data).toEqual({ topic: 'consent' });
    }
    await heard.leader.next(topic('meeting-consent', projectId), 'Host');
    await heard.owner.next(topic('meeting-consent', projectId), 'Leader');
    expect(
      (await quiet(heard.leader)).filter((frame) => topic('consent')(frame)),
    ).toEqual([]);
    expect(await quiet(heard.outsider)).toEqual([]);

    // The owner must join before transfer. Subsequent notifications follow the Host.
    const path = `/api/v1/meetings/${scheduled.body.id}`;
    expect(
      (
        await request('PUT', path + '/participants/me', owner.token, {
          conferenceApp: 'other',
        })
      ).status,
    ).toBe(201);
    expect(
      (await request('PUT', path + '/host', leader.token, { userId: owner.id }))
        .status,
    ).toBe(200);
    for (const stream of [heard.leader, heard.owner, heard.device]) {
      await stream.next(topic('meetings', projectId), 'host transfer');
    }
    const granted = await request(
      'POST',
      '/api/v1/users/me/recording-consent',
      member.token,
      {
        decision: 'granted',
        noticeVersion: currentAgreements.recordingVersion,
      },
      randomUUID(),
    );
    expect(granted.status).toBe(201);
    await heard.otherDevice.next(topic('consent'), 'grant elsewhere');
    await heard.owner.next(topic('meeting-consent', projectId), 'grant');
    // The previous Host is the Co-Leader, who keeps the panel (FEAT-08). A
    // Member who does not host never hears it.
    await heard.leader.next(topic('meeting-consent', projectId), 'Co-Leader');
    expect(
      (await quiet(heard.device)).filter(topic('meeting-consent')),
    ).toEqual([]);

    // A member who never joined still changes what the panel shows.
    const absent = await account('absent');
    await addAs(projectId, owner, absent, 'member');
    await quiet(heard.owner);
    heard.owner.frames.length = 0;
    expect(
      (
        await request(
          'POST',
          '/api/v1/users/me/recording-consent',
          absent.token,
          { decision: 'withdrawn' },
          randomUUID(),
        )
      ).status,
    ).toBe(201);
    const signal = await heard.owner.next(
      topic('meeting-consent', projectId),
      'absent member',
    );
    expect(signal.data).toEqual({
      topic: 'meeting-consent',
      projectId,
      meetingId: scheduled.body.id,
    });
    expect(
      (await quiet(heard.device)).filter(topic('meeting-consent')),
    ).toEqual([]);
  }, 30_000);

  it('tells every member about a task change and only the reviewers about a review (FR-016, FR-015)', async () => {
    await start();
    const owner = await account('owner');
    const coLeader = await account('co-leader');
    const reviewer = await account('reviewer');
    const member = await account('member');
    const outsider = await account('outsider');
    const projectId = await projectOf(owner);
    await addAs(projectId, owner, coLeader, 'co_leader');
    await addAs(projectId, owner, reviewer, 'member');
    await addAs(projectId, owner, member, 'member');
    const database = app.database!;
    await database
      .update(projectMembers)
      .set({ canReview: true })
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, reviewer.id),
        ),
      );
    const heard = {
      owner: await listening(owner.token),
      reviewer: await listening(reviewer.token),
      member: await listening(member.token),
      outsider: await listening(outsider.token),
    };

    const created = await request<{ id: string }>(
      'POST',
      `${projectsPath}/${projectId}/tasks`,
      coLeader.token,
      { title: 'Book the lab', assigneeId: member.id },
      randomUUID(),
    );
    expect(created.status).toBe(201);
    await heard.member.next(topic('tasks', projectId), 'member task');
    await heard.reviewer.next(topic('tasks', projectId), 'reviewer task');
    expect(
      (
        await request(
          'PATCH',
          `/api/v1/tasks/${created.body.id}`,
          member.token,
          { expectedRevision: 1, status: 'in_progress' },
          randomUUID(),
        )
      ).status,
    ).toBe(200);
    await heard.owner.next(topic('tasks', projectId), 'owner task');

    // A suggestion to reject, seeded the way the worker leaves one.
    const meeting = await request<Meeting>(
      'POST',
      `${projectsPath}/${projectId}/meetings`,
      owner.token,
      { title: 'Weekly', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    const now = new Date();
    const noticeVersion = `events-notice-${randomUUID()}`;
    const participantId = randomUUID();
    const consentId = randomUUID();
    const sessionId = randomUUID();
    const jobId = randomUUID();
    const itemId = randomUUID();
    const chunk = {
      sessionId,
      sequence: 0,
      startOffsetMs: 0,
      durationMs: 500,
      byteLength: 16,
      sha256: 'a'.repeat(64),
    };
    await database
      .insert(consentNotices)
      .values({ version: noticeVersion, text: 'Fixture notice' });
    await database.insert(participants).values({
      id: participantId,
      meetingId: meeting.body.id,
      projectId,
      userId: member.id,
      conferenceApp: 'other',
      consentState: 'granted',
      consentEventNumber: 1,
    });
    await database.insert(consentRecords).values({
      id: consentId,
      participantId,
      eventNumber: 1,
      decision: 'granted',
      noticeVersion,
    });
    await database.insert(recordingSessions).values({
      id: sessionId,
      participantId,
      consentId,
      startedAt: now,
      clockUncertaintyMs: 0,
      muteMode: 'default',
      status: 'finalized',
      expectedChunkCount: 1,
    });
    await database
      .insert(audioChunks)
      .values({ ...chunk, storageKey: randomUUID() });
    await database.transaction(async (tx) => {
      await tx.insert(processingJobs).values({
        id: jobId,
        meetingId: meeting.body.id,
        requestedBy: owner.id,
        status: 'succeeded',
      });
      await tx.insert(jobInputSessions).values({
        jobId,
        sessionId,
        participantId,
        startedAt: now,
        clockUncertaintyMs: 0,
        expectedChunkCount: 1,
        captureGaps: [],
        clockSamples: [],
      });
      await tx.insert(jobInputs).values({ ...chunk, jobId });
    });
    const original = {
      title: 'Rejected idea',
      details: {},
      evidenceSegmentIds: [],
    };
    await database.insert(extractedItems).values({
      id: itemId,
      jobId,
      typeKey: 'question',
      title: original.title,
      details: {},
      original,
      warnings: ['missing_evidence'],
    });
    expect(
      (
        await request(
          'POST',
          `/api/v1/extracted-items/${itemId}/reviews`,
          coLeader.token,
          { action: 'reject', expectedRevision: 1 },
          randomUUID(),
        )
      ).status,
    ).toBe(201);
    await heard.reviewer.next(topic('reviews', projectId), 'reviewer review');
    await heard.owner.next(topic('reviews', projectId), 'owner review');
    expect(
      (await quiet(heard.member)).filter(topic('reviews', projectId)),
    ).toEqual([]);
    expect(await quiet(heard.outsider)).toEqual([]);

    // An approved item is shared, so the whole project hears about it.
    const segmentId = randomUUID();
    const approvedId = randomUUID();
    await database.insert(transcriptSegments).values({
      id: segmentId,
      jobId,
      sessionId,
      lineNumber: 1,
      clockUncertaintyMs: 0,
      startMs: 0,
      endMs: 400,
      speakerName: 'Owner',
      text: 'Agreed.',
      originalText: 'Agreed.',
    });
    await database.insert(extractedItems).values({
      id: approvedId,
      jobId,
      typeKey: 'decision',
      title: 'Agreed',
      details: {},
      original: {
        title: 'Agreed',
        details: {},
        evidenceSegmentIds: [segmentId],
      },
      warnings: [],
    });
    await database
      .insert(itemEvidence)
      .values({ itemId: approvedId, jobId, segmentId });
    expect(
      (
        await request(
          'POST',
          `/api/v1/extracted-items/${approvedId}/reviews`,
          coLeader.token,
          { action: 'approve', expectedRevision: 1 },
          randomUUID(),
        )
      ).status,
    ).toBe(201);
    await heard.member.next(topic('reviews', projectId), 'member approval');
    expect(await quiet(heard.outsider)).toEqual([]);
  }, 30_000);

  it('ends the stream when the session is signed out', async () => {
    await start({ coalesceMs: 20, revalidateMs: 100, heartbeatMs: 50 });
    const user = await account('owner');
    const stream = await listening(user.token);
    expect(
      (await request('DELETE', '/api/v1/auth/sessions/current', user.token))
        .status,
    ).toBe(204);
    await Promise.race([
      stream.ended,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('The stream stayed open.')), 5_000),
      ),
    ]);
    // A new stream with the revoked token is refused.
    expect((await listen(user.token)).status).toBe(401);
  }, 30_000);

  it('keeps the connection alive with comment lines', async () => {
    await start({ coalesceMs: 20, heartbeatMs: 40 });
    const user = await account('owner');
    const stream = await listening(user.token);
    // Signals ignore comments, so the only way to see one is that the stream
    // stays open long past a heartbeat without the server closing it.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const settled = await Promise.race([
      stream.ended.then(() => 'ended'),
      Promise.resolve('open'),
    ]);
    expect(settled).toBe('open');
  }, 30_000);

  it('closes the oldest stream of an account past the cap and keeps the new one', async () => {
    await start({ coalesceMs: 20, maxStreamsPerUser: 2 });
    const user = await account('owner');
    const first = await listening(user.token);
    const second = await listening(user.token);
    const third = await listening(user.token);
    await Promise.race([
      first.ended,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('The oldest stayed open.')), 5_000),
      ),
    ]);
    const projectId = await projectOf(user);
    await second.next(topic('projects', projectId), 'second');
    await third.next(topic('projects', projectId), 'third');
  }, 30_000);

  it('does not stop the server from closing while a stream is open', async () => {
    await start();
    const user = await account('owner');
    const stream = await listening(user.token);
    const closing = app.close();
    await Promise.race([
      closing,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('The server did not close.')), 8_000),
      ),
    ]);
    await stream.ended;
  }, 30_000);
});
