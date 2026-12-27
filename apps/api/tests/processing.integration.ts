import { randomBytes, randomUUID } from 'node:crypto';
import type {
  AuthSession,
  Meeting,
  MeetingRecordingCoverage,
  NoAudioConfirmation,
  OwnParticipant,
  ProcessingBlocked,
  ProcessingJob,
  RecordingConsentStatus,
  RecordingFinalize,
  RecordingStatus,
} from '@tracemate/contracts';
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
  jobInputs,
  jobInputSessions,
  meetings,
  participants,
  processingJobs,
  recorderPresence,
  recordingSessions,
} from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';
import { legacyDecision, pendingAttendance } from './legacy-consent.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');

/** Runs against disposable PostgreSQL. Chunk receipts are seeded directly, so
 * no audio volume or FFmpeg is needed: Finalize reads rows and never a file. */
describe(
  'processing jobs, manifests and Finalize over HTTP and PostgreSQL',
  { timeout: 120_000 },
  () => {
    let databaseName: string;
    let app: ReturnType<typeof buildServer>;
    let origin: string;
    let nextUser = 0;

    const db = () => app.database!;
    const configFor = (name: string) => {
      const url = new URL(databaseUrl!);
      url.pathname = `/${name}`;
      return readApiConfig({
        DATABASE_URL: url.href,
        API_LOG_LEVEL: 'silent',
        JWT_SECRET: secret,
      });
    };

    beforeAll(async () => admin.connect());
    afterAll(async () => admin.end());
    beforeEach(async () => {
      databaseName = `tracemate_processing_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      await applyMigrations(configFor(databaseName).database!);
      app = buildServer(configFor(databaseName));
      origin = await app.listen({ host: '127.0.0.1', port: 0 });
    });
    afterEach(async () => {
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
        signal: AbortSignal.timeout(15_000),
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(key ? { 'idempotency-key': key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        headers: response.headers,
        body: (await response.json()) as T,
      };
    }

    async function account(label: string) {
      const email = `${label}-${++nextUser}@example.test`;
      const password = 'Disposable processing test password';
      await request('POST', '/api/v1/auth/accounts', undefined, {
        email,
        password,
        displayName: label,
        agreements: currentAgreements,
      });
      const signedIn = await request<AuthSession>(
        'POST',
        '/api/v1/auth/sessions',
        undefined,
        { email, password },
      );
      expect(signedIn.status).toBe(201);
      return {
        id: signedIn.body.user.id,
        email,
        token: signedIn.body.accessToken,
      };
    }

    type Person = Awaited<ReturnType<typeof account>>;

    /** An owner who is the project owner, a leader, a reviewer, a member and a stranger. */
    async function team() {
      const [owner, leader, reviewer, member, outsider] = await Promise.all(
        ['owner', 'leader', 'reviewer', 'member', 'outsider'].map(account),
      );
      if (!owner || !leader || !reviewer || !member || !outsider)
        throw new Error('Test accounts were not created.');
      const project = await request<{ id: string }>(
        'POST',
        '/api/v1/projects',
        owner.token,
        { name: 'Processing' },
        randomUUID(),
      );
      for (const [person, roleKey] of [
        [leader, 'co_leader'],
        [reviewer, 'member'],
        [member, 'member'],
      ] as const) {
        expect(
          (
            await request(
              'POST',
              `/api/v1/projects/${project.body.id}/members`,
              owner.token,
              { email: person.email },
              randomUUID(),
            )
          ).status,
        ).toBe(201);
        if (roleKey === 'co_leader')
          expect(
            (
              await request(
                'PUT',
                `/api/v1/projects/${project.body.id}/members/${person.id}`,
                owner.token,
                { roleKey },
              )
            ).status,
          ).toBe(200);
      }
      const scheduled = await request<Meeting>(
        'POST',
        `/api/v1/projects/${project.body.id}/meetings`,
        owner.token,
        { title: 'Sprint review', startsAt: '2026-12-20T17:00:00.000Z' },
        randomUUID(),
      );
      const meetingId = scheduled.body.id;
      expect(
        (
          await request('PATCH', `/api/v1/meetings/${meetingId}`, owner.token, {
            status: 'in_progress',
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            'PUT',
            `/api/v1/meetings/${meetingId}/recording`,
            owner.token,
            { recording: true },
          )
        ).status,
      ).toBe(200);
      return {
        owner,
        leader,
        reviewer,
        member,
        outsider,
        projectId: project.body.id,
        meetingId,
      };
    }

    const endMeeting = (meetingId: string, token: string) =>
      request('PATCH', `/api/v1/meetings/${meetingId}`, token, {
        status: 'ended',
      });

    /**
     * Joins a live meeting. Joining with the account's consent grants the
     * attendance (ADR 037), so `granted` and `withdrawn` (withdrawn later by
     * the test) join over HTTP. `pending` and `declined` are attendance a join
     * no longer makes: one from before the account answered, and a "no" given
     * in the meeting before FEAT-03. They are written directly.
     */
    async function join(
      meetingId: string,
      person: Person,
      decision: 'granted' | 'declined' | 'withdrawn' | 'pending' = 'granted',
    ) {
      if (decision === 'pending' || decision === 'declined') {
        const participantId = await pendingAttendance(
          db(),
          meetingId,
          person.id,
        );
        if (decision === 'declined')
          await legacyDecision(db(), participantId, 'declined');
        return { participantId, consentId: undefined };
      }
      const attendance = await request<OwnParticipant>(
        'PUT',
        `/api/v1/meetings/${meetingId}/participants/me`,
        person.token,
        { conferenceApp: 'teams' },
      );
      expect(attendance.status).toBe(201);
      expect(attendance.body.consentState).toBe('granted');
      return {
        participantId: attendance.body.id,
        consentId: attendance.body.consentId ?? undefined,
      };
    }

    /** A withdrawal made in the meeting before FEAT-03: it quarantined. */
    const legacyWithdraw = (participantId: string) =>
      legacyDecision(db(), participantId, 'withdrawn');

    /** Settings → Privacy & recording, for the whole account (ADR 037). */
    const changeConsent = (
      person: Person,
      decision: 'granted' | 'withdrawn',
      key: string = randomUUID(),
      decidedAt?: string,
    ) =>
      request<RecordingConsentStatus & { code?: string }>(
        'POST',
        '/api/v1/users/me/recording-consent',
        person.token,
        decision === 'granted'
          ? { decision, noticeVersion: currentAgreements.recordingVersion }
          : { decision, ...(decidedAt && { decidedAt }) },
        key,
      );

    /** Seeds an open session with receipts 0..chunks-1, as the upload route would. */
    async function seedSession(
      participantId: string,
      consentId: string,
      chunks: number,
    ) {
      const [session] = await db()
        .insert(recordingSessions)
        .values({
          participantId,
          consentId,
          startedAt: new Date('2026-12-20T17:00:00.000Z'),
          clockUncertaintyMs: 40,
          muteMode: 'default',
        })
        .returning();
      for (let sequence = 0; sequence < chunks; sequence++)
        await db()
          .insert(audioChunks)
          .values({
            sessionId: session!.id,
            sequence,
            startOffsetMs: sequence * 10_000,
            durationMs: 10_000,
            byteLength: 1_000 + sequence,
            sha256: randomBytes(32).toString('hex'),
            storageKey: randomUUID(),
          });
      return session!.id;
    }

    const manifest = (
      expectedChunkCount: number,
      overrides: Partial<RecordingFinalize> = {},
    ): RecordingFinalize => ({
      expectedChunkCount,
      captureGaps: [],
      clockSamples: [],
      ...overrides,
    });
    const seal = (sessionId: string, token: string, body: RecordingFinalize) =>
      request<RecordingStatus>(
        'PUT',
        `/api/v1/recording-sessions/${sessionId}/finalization`,
        token,
        body,
      );

    /** One participant who consented, recorded `chunks` chunks and sealed. */
    async function recorded(
      meetingId: string,
      person: Person,
      chunks = 3,
      options: { seal?: boolean; gaps?: RecordingFinalize['captureGaps'] } = {},
    ) {
      const { participantId, consentId } = await join(meetingId, person);
      const sessionId = await seedSession(participantId, consentId!, chunks);
      if (options.seal !== false) {
        const sealed = await seal(
          sessionId,
          person.token,
          manifest(chunks, { captureGaps: options.gaps ?? [] }),
        );
        expect(sealed.status).toBe(200);
      }
      return { participantId, consentId: consentId!, sessionId };
    }

    const finalize = (
      meetingId: string,
      token: string | undefined,
      key: string | undefined = randomUUID(),
      body?: unknown,
    ) =>
      request<ProcessingJob & ProcessingBlocked>(
        'POST',
        `/api/v1/meetings/${meetingId}/processing-jobs`,
        token,
        body,
        key,
      );
    const coverage = (meetingId: string, token: string) =>
      request<MeetingRecordingCoverage>(
        'GET',
        `/api/v1/meetings/${meetingId}/recording-coverage`,
        token,
      );

    /** Two complete recordings and an ended meeting: ready for Finalize. */
    async function ready(chunksA = 3, chunksB = 2) {
      const t = await team();
      const a = await recorded(t.meetingId, t.owner, chunksA);
      const b = await recorded(t.meetingId, t.leader, chunksB);
      expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
      return { ...t, a, b };
    }

    async function rejectsWith(promise: Promise<unknown>, pattern: RegExp) {
      const error = (await promise.then(
        () => undefined,
        (failure: unknown) => failure,
      )) as { message?: string; cause?: { message?: string } } | undefined;
      expect(error, 'expected the statement to be rejected').toBeDefined();
      expect(`${error?.message} ${error?.cause?.message}`).toMatch(pattern);
    }

    describe('recording manifests (sealing)', () => {
      it('seals once, replays an identical manifest and rejects a conflicting one', async () => {
        const t = await team();
        const { participantId, consentId } = await join(t.meetingId, t.owner);
        const sessionId = await seedSession(participantId, consentId!, 3);
        const body = manifest(3, {
          captureGaps: [
            { startOffsetMs: 100, endOffsetMs: 200, kind: 'paused' },
          ],
          clockSamples: [
            {
              offsetMs: 0,
              estimatedServerTime: '2026-12-20T17:00:00.000Z',
              uncertaintyMs: 5,
            },
          ],
        });
        const first = await seal(sessionId, t.owner.token, body);
        expect(first.status).toBe(200);
        expect(first.body.session).toMatchObject({
          status: 'finalized',
          expectedChunkCount: 3,
          captureGaps: body.captureGaps,
        });
        expect(first.body.missingSequenceRanges).toEqual([]);
        expect(await seal(sessionId, t.owner.token, body)).toMatchObject({
          status: 200,
          body: first.body,
        });
        expect((await seal(sessionId, t.owner.token, manifest(4))).status).toBe(
          409,
        );
        expect(
          (
            await seal(
              sessionId,
              t.owner.token,
              manifest(3, {
                captureGaps: [
                  { startOffsetMs: 100, endOffsetMs: 300, kind: 'paused' },
                ],
              }),
            )
          ).status,
        ).toBe(409);
      });

      it('reports missing ranges, refuses a count below the receipts and validates the body', async () => {
        const t = await team();
        const { participantId, consentId } = await join(t.meetingId, t.owner);
        const sessionId = await seedSession(participantId, consentId!, 3);
        await db()
          .delete(audioChunks)
          .where(
            and(
              eq(audioChunks.sessionId, sessionId),
              eq(audioChunks.sequence, 1),
            ),
          );
        expect((await seal(sessionId, t.owner.token, manifest(2))).status).toBe(
          409,
        );
        const sealed = await seal(sessionId, t.owner.token, manifest(5));
        expect(sealed.body.missingSequenceRanges).toEqual([
          { first: 1, last: 1 },
          { first: 3, last: 4 },
        ]);
        const other = await seedSession(participantId, consentId!, 1);
        for (const bad of [
          { expectedChunkCount: -1, captureGaps: [], clockSamples: [] },
          { expectedChunkCount: 1, captureGaps: [] },
          { ...manifest(1), extra: true },
          manifest(1, {
            captureGaps: [{ startOffsetMs: 5, endOffsetMs: 5, kind: 'paused' }],
          }),
        ])
          expect(
            (
              await request(
                'PUT',
                `/api/v1/recording-sessions/${other}/finalization`,
                t.owner.token,
                bad,
              )
            ).status,
          ).toBe(400);
        expect(
          (await seal(randomUUID(), t.owner.token, manifest(1))).status,
        ).toBe(404);
      });

      it('is the owner only: another member and an outsider cannot seal', async () => {
        const t = await team();
        const { participantId, consentId } = await join(t.meetingId, t.owner);
        const sessionId = await seedSession(participantId, consentId!, 1);
        expect(
          (await seal(sessionId, t.leader.token, manifest(1))).status,
        ).toBe(404);
        expect(
          (await seal(sessionId, t.outsider.token, manifest(1))).status,
        ).toBe(404);
        expect(
          (await seal(sessionId, undefined as never, manifest(1))).status,
        ).toBe(401);
      });

      it('reads recording status for the recording owner and the Meeting Host', async () => {
        const t = await team();
        const { participantId, consentId } = await join(t.meetingId, t.member);
        const sessionId = await seedSession(participantId, consentId!, 2);
        const path = `/api/v1/recording-sessions/${sessionId}`;
        expect((await request('GET', path, t.member.token)).status).toBe(200);
        expect((await request('GET', path, t.owner.token)).status).toBe(200);
        expect((await request('GET', path, t.leader.token)).status).toBe(403);
        expect((await request('GET', path, t.reviewer.token)).status).toBe(403);
        expect((await request('GET', path, t.outsider.token)).status).toBe(404);
        // Another member never reads someone else's recording status (FIX-06).
        const other = await account('member-two');
        expect(
          (
            await request(
              'POST',
              `/api/v1/projects/${t.projectId}/members`,
              t.owner.token,
              { email: other.email, roleKey: 'member' },
              randomUUID(),
            )
          ).status,
        ).toBe(201);
        expect(await request('GET', path, other.token)).toMatchObject({
          status: 403,
          body: { code: 'meeting_host_required' },
        });
      });

      it('quarantines a sealed session on withdrawal and changes nothing else', async () => {
        const t = await team();
        const sealedOne = await recorded(t.meetingId, t.owner, 2);
        const sealedTwo = await recorded(t.meetingId, t.leader, 2);
        const open = await join(t.meetingId, t.member);
        const openSession = await seedSession(
          open.participantId,
          open.consentId!,
          1,
        );
        const declined = await join(t.meetingId, t.reviewer, 'declined');

        await legacyWithdraw(sealedOne.participantId);
        const rows = await db().select().from(recordingSessions);
        const status = (id: string) => rows.find((row) => row.id === id)!;
        // The fix: a sealed session is quarantined and keeps its sealed count.
        expect(status(sealedOne.sessionId)).toMatchObject({
          status: 'quarantined',
          expectedChunkCount: 2,
        });
        // Nothing else changed: other sessions keep their state.
        expect(status(sealedTwo.sessionId).status).toBe('finalized');
        expect(status(openSession).status).toBe('open');
        const [declinedRow] = await db()
          .select()
          .from(participants)
          .where(eq(participants.id, declined.participantId));
        expect(declinedRow?.consentState).toBe('declined');
        // An open session is still quarantined by its own participant's withdrawal.
        await legacyWithdraw(open.participantId);
        expect(
          (await db().select().from(recordingSessions)).find(
            (row) => row.id === openSession,
          )?.status,
        ).toBe('quarantined');
        // Receipts are never deleted.
        expect(await db().select().from(audioChunks)).toHaveLength(5);
        // A quarantined sealed session cannot be sealed again or uploaded to.
        expect(
          (await seal(sealedOne.sessionId, t.owner.token, manifest(2))).status,
        ).toBe(403);
      });
    });

    describe('recording coverage', () => {
      it('is for the current Host only', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner);
        expect((await coverage(t.meetingId, t.owner.token)).status).toBe(200);
        expect((await coverage(t.meetingId, t.leader.token)).status).toBe(403);
        expect((await coverage(t.meetingId, t.reviewer.token)).status).toBe(
          403,
        );
        expect((await coverage(t.meetingId, t.member.token)).status).toBe(403);
        expect((await coverage(t.meetingId, t.outsider.token)).status).toBe(
          404,
        );
        expect((await coverage(randomUUID(), t.owner.token)).status).toBe(404);
        expect((await coverage('not-a-uuid', t.owner.token)).status).toBe(400);
        expect(
          (
            await request(
              'GET',
              `/api/v1/meetings/${t.meetingId}/recording-coverage`,
            )
          ).status,
        ).toBe(401);
      });

      it('names missing, incomplete and complete participants and gives eligibility only after the end', async () => {
        const t = await team();
        const done = await recorded(t.meetingId, t.owner, 2);
        const unsealed = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        const none = await join(t.meetingId, t.member);

        const live = await coverage(t.meetingId, t.owner.token);
        expect(live.body).toMatchObject({
          meetingStatus: 'in_progress',
          uploadReady: false,
          eligibleForFinalization: false,
        });
        const byId = new Map(
          live.body.expectedParticipants.map((entry) => [
            entry.participantId,
            entry,
          ]),
        );
        expect(byId.get(done.participantId)?.uploadStatus).toBe('complete');
        expect(byId.get(unsealed.participantId)).toMatchObject({
          uploadStatus: 'incomplete',
          sessions: [{ expectedChunkCount: null, receivedChunkCount: 2 }],
        });
        expect(byId.get(none.participantId)).toEqual({
          participantId: none.participantId,
          uploadStatus: 'missing',
          sessions: [],
        });

        // Seal with a missing chunk: incomplete, with the range.
        await db()
          .delete(audioChunks)
          .where(
            and(
              eq(audioChunks.sessionId, unsealed.sessionId),
              eq(audioChunks.sequence, 1),
            ),
          );
        await seal(unsealed.sessionId, t.leader.token, manifest(2));
        const partial = await coverage(t.meetingId, t.owner.token);
        expect(
          partial.body.expectedParticipants.find(
            (entry) => entry.participantId === unsealed.participantId,
          )?.sessions[0],
        ).toMatchObject({
          uploadStatus: 'incomplete',
          expectedChunkCount: 2,
          receivedChunkCount: 1,
          missingSequenceRanges: [{ first: 1, last: 1 }],
        });
      });

      it('is ready, but not eligible, until the meeting ends, and then eligible', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        await recorded(t.meetingId, t.leader, 2);
        expect((await coverage(t.meetingId, t.owner.token)).body).toMatchObject(
          {
            uploadReady: true,
            eligibleForFinalization: false,
          },
        );
        await endMeeting(t.meetingId, t.owner.token);
        expect((await coverage(t.meetingId, t.owner.token)).body).toMatchObject(
          {
            meetingStatus: 'ended',
            uploadReady: true,
            eligibleForFinalization: true,
          },
        );
      });

      it('excludes declined, pending and withdrawn participants without revealing why', async () => {
        const t = await team();
        const owner = await recorded(t.meetingId, t.owner, 2);
        const leaver = await recorded(t.meetingId, t.leader, 2);
        const declined = await join(t.meetingId, t.reviewer, 'declined');
        const pending = await join(t.meetingId, t.member, 'pending');
        await legacyWithdraw(leaver.participantId);
        const result = await coverage(t.meetingId, t.owner.token);
        const ids = result.body.expectedParticipants.map(
          ({ participantId }) => participantId,
        );
        expect(ids).toEqual([owner.participantId]);
        const text = JSON.stringify(result.body);
        for (const hidden of [
          leaver.participantId,
          leaver.sessionId,
          declined.participantId,
          pending.participantId,
        ])
          expect(text).not.toContain(hidden);
        expect(result.body.uploadReady).toBe(true);
      });

      it('does not let an interrupted or paused gap keep a sealed session incomplete', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2, {
          gaps: [
            { startOffsetMs: 1_000, endOffsetMs: 2_000, kind: 'paused' },
            { startOffsetMs: 5_000, endOffsetMs: 9_000, kind: 'interrupted' },
          ],
        });
        expect(
          (await coverage(t.meetingId, t.owner.token)).body.uploadReady,
        ).toBe(true);
      });

      it('treats a sealed session with no receipts as incomplete and needs one usable chunk', async () => {
        const t = await team();
        const empty = await recorded(t.meetingId, t.owner, 0);
        const result = await coverage(t.meetingId, t.owner.token);
        expect(result.body.expectedParticipants[0]).toMatchObject({
          participantId: empty.participantId,
          uploadStatus: 'incomplete',
        });
        expect(result.body.uploadReady).toBe(false);
      });
    });

    describe('Finalize & process', () => {
      it('allows only the Host and hides the meeting from outsiders', async () => {
        const t = await ready();
        expect((await finalize(t.meetingId, t.reviewer.token)).status).toBe(
          403,
        );
        expect((await finalize(t.meetingId, t.member.token)).status).toBe(403);
        expect((await finalize(t.meetingId, t.outsider.token)).status).toBe(
          404,
        );
        expect((await finalize(t.meetingId, undefined)).status).toBe(401);
        expect((await finalize('not-a-uuid', t.owner.token)).status).toBe(400);
        expect((await finalize(randomUUID(), t.owner.token)).status).toBe(404);
        expect(await db().select().from(processingJobs)).toHaveLength(0);
        expect((await finalize(t.meetingId, t.leader.token)).status).toBe(403);
        const leader = await finalize(t.meetingId, t.owner.token);
        expect(leader.status).toBe(202);
        expect(leader.headers.get('cache-control')).toBe('no-store');
      });

      it('requires an idempotency key', async () => {
        const t = await ready();
        expect(
          (await finalize(t.meetingId, t.owner.token, null as never)).status,
        ).toBe(400);
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('can be created by the owner, freezes every chunk and returns the public job', async () => {
        const t = await ready(3, 2);
        const created = await finalize(t.meetingId, t.owner.token);
        expect(created.status).toBe(202);
        expect(created.body).toEqual({
          id: expect.any(String),
          meetingId: t.meetingId,
          status: 'queued',
          inputCoverage: 'complete',
          omissions: [],
          partialInputs: [],
          createdAt: expect.any(String),
          progressPercent: 0,
          failure: null,
          previousJobId: null,
          rerunMode: null,
          supersededAt: null,
        });
        const inputs = await db()
          .select()
          .from(jobInputs)
          .where(eq(jobInputs.jobId, created.body.id));
        expect(inputs).toHaveLength(5);
        const sessions = await db()
          .select()
          .from(jobInputSessions)
          .where(eq(jobInputSessions.jobId, created.body.id));
        expect(sessions.map((row) => row.sessionId).sort()).toEqual(
          [t.a.sessionId, t.b.sessionId].sort(),
        );
        // The snapshot carries what alignment needs.
        expect(sessions[0]).toMatchObject({
          clockUncertaintyMs: 40,
          captureGaps: [],
          clockSamples: [],
        });
        expect(inputs[0]).toMatchObject({
          durationMs: 10_000,
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
      });

      it('replays the same key to the same job, conflicts on a new key and refuses a body', async () => {
        const t = await ready();
        const key = randomUUID();
        const first = await finalize(t.meetingId, t.owner.token, key);
        const replay = await finalize(t.meetingId, t.owner.token, key);
        expect(replay).toMatchObject({ status: 202, body: first.body });
        expect((await finalize(t.meetingId, t.owner.token)).body).toMatchObject(
          {
            code: 'processing_already_requested',
          },
        );
        expect(await db().select().from(processingJobs)).toHaveLength(1);
        expect(
          (await finalize(t.meetingId, t.owner.token, key, { partial: true }))
            .status,
        ).toBe(400);
        // An empty object is the same as no body.
        expect(
          (await finalize(t.meetingId, t.owner.token, key, {})).body,
        ).toEqual(first.body);
      });

      it('collapses concurrent requests to one job', async () => {
        const t = await ready();
        const sameKey = randomUUID();
        const results = await Promise.all([
          finalize(t.meetingId, t.owner.token, sameKey),
          finalize(t.meetingId, t.owner.token, sameKey),
          finalize(t.meetingId, t.owner.token),
          finalize(t.meetingId, t.owner.token),
        ]);
        const accepted = results.filter(({ status }) => status === 202);
        const refused = results.filter(({ status }) => status === 409);
        expect(accepted.length + refused.length).toBe(4);
        expect(await db().select().from(processingJobs)).toHaveLength(1);
        expect(new Set(accepted.map(({ body }) => body.id)).size).toBe(1);
        expect(await db().select().from(jobInputs)).toHaveLength(5);
      });

      it('refuses a meeting that has not ended', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const result = await finalize(t.meetingId, t.owner.token);
        expect(result.status).toBe(409);
        expect(result.body.code).toBe('meeting_not_ended');
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('lists who is missing or incomplete in a 409 and then accepts after they finish', async () => {
        const t = await team();
        const done = await recorded(t.meetingId, t.owner, 2);
        const unsealed = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        const missing = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);

        const key = randomUUID();
        const blocked = await finalize(t.meetingId, t.owner.token, key);
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('recordings_incomplete');
        const entries = new Map(
          blocked.body.coverage.expectedParticipants.map((entry) => [
            entry.participantId,
            entry.uploadStatus,
          ]),
        );
        expect(entries.get(done.participantId)).toBe('complete');
        expect(entries.get(unsealed.participantId)).toBe('incomplete');
        expect(entries.get(missing.participantId)).toBe('missing');
        expect(blocked.body.coverage.eligibleForFinalization).toBe(false);
        expect(await db().select().from(processingJobs)).toHaveLength(0);

        // The failed attempt rolled its key back, so the same key retries.
        await seal(unsealed.sessionId, t.leader.token, manifest(2));
        const memberSession = await seedSession(
          missing.participantId,
          missing.consentId!,
          1,
        );
        await seal(memberSession, t.member.token, manifest(1));
        expect((await finalize(t.meetingId, t.owner.token, key)).status).toBe(
          202,
        );
      });

      it('refuses when nobody is expected', async () => {
        const t = await team();
        await join(t.meetingId, t.owner, 'declined');
        await endMeeting(t.meetingId, t.owner.token);
        const result = await finalize(t.meetingId, t.owner.token);
        expect(result.status).toBe(409);
        expect(result.body.coverage.expectedParticipants).toEqual([]);
      });

      it('excludes a participant who withdrew before Finalize and does not block', async () => {
        const t = await team();
        const stays = await recorded(t.meetingId, t.owner, 2);
        const leaves = await recorded(t.meetingId, t.leader, 4);
        const declined = await join(t.meetingId, t.member, 'declined');
        await legacyWithdraw(leaves.participantId);
        await endMeeting(t.meetingId, t.owner.token);

        const created = await finalize(t.meetingId, t.owner.token);
        expect(created.status).toBe(202);
        const sessions = await db()
          .select()
          .from(jobInputSessions)
          .where(eq(jobInputSessions.jobId, created.body.id));
        expect(sessions.map((row) => row.sessionId)).toEqual([stays.sessionId]);
        const inputs = await db()
          .select()
          .from(jobInputs)
          .where(eq(jobInputs.jobId, created.body.id));
        expect(inputs).toHaveLength(2);
        expect(inputs.every((row) => row.sessionId === stays.sessionId)).toBe(
          true,
        );
        // The response never names the excluded participants.
        const text = JSON.stringify(created.body);
        expect(text).not.toContain(leaves.participantId);
        expect(text).not.toContain(declined.participantId);
      });

      it('does not reveal a withdrawn participant in a blocked response', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2, { seal: false });
        const leaves = await recorded(t.meetingId, t.leader, 4);
        await legacyWithdraw(leaves.participantId);
        await endMeeting(t.meetingId, t.owner.token);
        const blocked = await finalize(t.meetingId, t.owner.token);
        expect(blocked.status).toBe(409);
        const text = JSON.stringify(blocked.body);
        expect(text).not.toContain(leaves.participantId);
        expect(text).not.toContain(leaves.sessionId);
      });

      it('keeps the job frozen when a withdrawal arrives after the freeze', async () => {
        const t = await ready(3, 2);
        const created = await finalize(t.meetingId, t.owner.token);
        await legacyWithdraw(t.b.participantId);
        // The frozen snapshot is unchanged and the job keeps running (D5).
        expect(
          await db()
            .select()
            .from(jobInputs)
            .where(eq(jobInputs.jobId, created.body.id)),
        ).toHaveLength(5);
        const job = await request<ProcessingJob>(
          'GET',
          `/api/v1/processing-jobs/${created.body.id}`,
          t.owner.token,
        );
        expect(job.body).toMatchObject({ status: 'queued', failure: null });
        // The withdrawing participant's session is quarantined for later reads.
        expect(
          (await db().select().from(recordingSessions)).find(
            (row) => row.id === t.b.sessionId,
          )?.status,
        ).toBe('quarantined');
      });

      it('serializes a withdrawal that races with Finalize: the snapshot is all or nothing', async () => {
        for (let round = 0; round < 3; round++) {
          const t = await ready(2, 2);
          const [result] = await Promise.all([
            finalize(t.meetingId, t.owner.token),
            legacyWithdraw(t.b.participantId),
          ]);
          // Whichever commits first, the owner's own track keeps Finalize valid.
          expect(result.status).toBe(202);
          const sessions = (
            await db()
              .select()
              .from(jobInputSessions)
              .where(eq(jobInputSessions.jobId, result.body.id))
          ).map((row) => row.sessionId);
          const inputs = await db()
            .select()
            .from(jobInputs)
            .where(eq(jobInputs.jobId, result.body.id));
          const withdrawn = sessions.includes(t.b.sessionId);
          // Withdrawal after the freeze keeps the frozen rows; before it, none.
          expect(inputs).toHaveLength(withdrawn ? 4 : 2);
          expect(sessions).toContain(t.a.sessionId);
        }
      });

      it('keeps the audio of a Settings withdrawal that races with Finalize, without a deadlock (ADR 037)', async () => {
        for (let round = 0; round < 3; round++) {
          const t = await ready(2, 2);
          // Decided offline before the end, so it closes the ended meeting's
          // grant and takes the same rows as Finalize.
          const [meeting] = await db()
            .select({ endedAt: meetings.endedAt })
            .from(meetings)
            .where(eq(meetings.id, t.meetingId));
          const decidedAt = new Date(
            meeting!.endedAt!.getTime() - 1,
          ).toISOString();
          const [result, withdrawn] = await Promise.all([
            finalize(t.meetingId, t.owner.token),
            changeConsent(t.leader, 'withdrawn', randomUUID(), decidedAt),
          ]);
          expect(result.status).toBe(202);
          expect(withdrawn.status).toBe(201);
          const [row] = await db()
            .select({ state: participants.consentState })
            .from(participants)
            .where(eq(participants.id, t.b.participantId));
          expect(row?.state).toBe('withdrawn');
          // Whichever commits first, nothing is quarantined: both tracks are in.
          const sessions = (
            await db()
              .select()
              .from(jobInputSessions)
              .where(eq(jobInputSessions.jobId, result.body.id))
          ).map((row) => row.sessionId);
          expect(sessions.sort()).toEqual(
            [t.a.sessionId, t.b.sessionId].sort(),
          );
        }
      });

      it('does not change the frozen inputs when a chunk arrives after the freeze', async () => {
        const t = await ready(2, 2);
        const created = await finalize(t.meetingId, t.owner.token);
        await db()
          .insert(audioChunks)
          .values({
            sessionId: t.a.sessionId,
            sequence: 9,
            startOffsetMs: 90_000,
            durationMs: 10_000,
            byteLength: 10,
            sha256: randomBytes(32).toString('hex'),
            storageKey: randomUUID(),
          });
        expect(
          await db()
            .select()
            .from(jobInputs)
            .where(eq(jobInputs.jobId, created.body.id)),
        ).toHaveLength(4);
      });

      it('returns a retryable 503 with Retry-After when a lock cannot be taken', async () => {
        const t = await ready();
        const url = new URL(databaseUrl!);
        url.pathname = `/${databaseName}`;
        const holder = new Client({ connectionString: url.href });
        await holder.connect();
        try {
          // A slow upload holds the meeting row in share mode.
          await holder.query('BEGIN');
          await holder.query('SELECT 1 FROM meetings WHERE id = $1 FOR SHARE', [
            t.meetingId,
          ]);
          const started = Date.now();
          const result = await finalize(t.meetingId, t.owner.token);
          expect(result.status).toBe(503);
          expect(result.headers.get('retry-after')).toBe('2');
          expect(result.body.code).toBe('processing_busy');
          expect(Date.now() - started).toBeLessThan(8_000);
        } finally {
          await holder.query('ROLLBACK');
          await holder.end();
        }
        // No job was left behind and a retry succeeds.
        expect(await db().select().from(processingJobs)).toHaveLength(0);
        expect((await finalize(t.meetingId, t.owner.token)).status).toBe(202);
      });
    });

    describe('participants with no recorded audio', () => {
      const confirm = (participantId: string, token: string) =>
        request<NoAudioConfirmation & { code?: string }>(
          'PUT',
          `/api/v1/participants/${participantId}/no-audio`,
          token,
        );

      it('processes everyone else as complete and never counts the confirmed one as missing', async () => {
        const t = await team();
        const speaker = await recorded(t.meetingId, t.owner, 2);
        const silent = await join(t.meetingId, t.member);
        expect(
          (await confirm(silent.participantId, t.member.token)).body.code,
        ).toBe('meeting_not_ended');
        await endMeeting(t.meetingId, t.owner.token);

        // Until their desktop says so, no audio is a possible failure.
        const before = (await coverage(t.meetingId, t.owner.token)).body;
        expect(before).toMatchObject({
          uploadReady: false,
          noAudioParticipantIds: [],
        });
        expect((await finalize(t.meetingId, t.owner.token)).body.code).toBe(
          'recordings_incomplete',
        );

        const confirmed = await confirm(silent.participantId, t.member.token);
        expect(confirmed.status).toBe(200);
        // A retry after a lost answer changes nothing.
        expect(
          (await confirm(silent.participantId, t.member.token)).body,
        ).toEqual(confirmed.body);
        expect((await coverage(t.meetingId, t.owner.token)).body).toMatchObject(
          {
            expectedParticipants: [{ participantId: speaker.participantId }],
            noAudioParticipantIds: [silent.participantId],
            uploadReady: true,
            eligibleForFinalization: true,
          },
        );

        const job = await finalize(t.meetingId, t.owner.token);
        expect(job.status).toBe(202);
        expect(job.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
          partialInputs: [],
        });
        // No empty track is frozen for the worker.
        expect(
          (
            await db()
              .select({ participantId: jobInputSessions.participantId })
              .from(jobInputSessions)
              .where(eq(jobInputSessions.jobId, job.body.id))
          ).map((row) => row.participantId),
        ).toEqual([speaker.participantId]);
        // Attendance is untouched.
        const attendance = await request<{
          participant: { intervals: unknown[] } | null;
        }>(
          'GET',
          `/api/v1/meetings/${t.meetingId}/participants/me`,
          t.member.token,
        );
        expect(attendance.body.participant?.intervals).toHaveLength(1);
      });

      it('refuses the confirmation when anything says that audio exists', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 1);
        const unsealed = await recorded(t.meetingId, t.leader, 1, {
          seal: false,
        });
        const reported = await join(t.meetingId, t.member);
        await db().insert(recorderPresence).values({
          participantId: reported.participantId,
          status: 'idle',
          muteMode: 'default',
          chunksSaved: 3,
          chunksUploaded: 0,
          chunksWaiting: 3,
          lastHeartbeatAt: new Date(),
        });
        await endMeeting(t.meetingId, t.owner.token);
        for (const [id, token] of [
          [unsealed.participantId, t.leader.token],
          [reported.participantId, t.member.token],
        ] as const) {
          const refused = await confirm(id, token);
          expect(refused.status).toBe(409);
          expect(refused.body.code).toBe('recording_exists');
        }
        const result = (await coverage(t.meetingId, t.owner.token)).body;
        expect(result.noAudioParticipantIds).toEqual([]);
        expect(
          result.expectedParticipants.map((entry) => entry.uploadStatus).sort(),
        ).toEqual(['complete', 'incomplete', 'missing']);
      });

      it('lets a recording that arrives later override the confirmation', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 1);
        const late = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);
        await confirm(late.participantId, t.member.token);
        await seedSession(late.participantId, late.consentId!, 1);
        const result = (await coverage(t.meetingId, t.owner.token)).body;
        expect(result.noAudioParticipantIds).toEqual([]);
        expect(
          result.expectedParticipants.find(
            (entry) => entry.participantId === late.participantId,
          )?.uploadStatus,
        ).toBe('incomplete');
      });

      it('takes it only from the participant, and does not name one who withdrew', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 1);
        const silent = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);
        for (const token of [t.owner.token, t.leader.token, t.outsider.token])
          expect((await confirm(silent.participantId, token)).status).toBe(404);
        expect(
          (await confirm(silent.participantId, t.member.token)).status,
        ).toBe(200);
        await legacyWithdraw(silent.participantId);
        expect(
          JSON.stringify((await coverage(t.meetingId, t.owner.token)).body),
        ).not.toContain(silent.participantId);
      });

      it('has nothing to process when nobody recorded audio', async () => {
        const t = await team();
        const silent = await join(t.meetingId, t.owner);
        await endMeeting(t.meetingId, t.owner.token);
        await confirm(silent.participantId, t.owner.token);
        const refused = await finalize(t.meetingId, t.owner.token);
        expect(refused.status).toBe(409);
        expect(refused.body.coverage).toMatchObject({
          expectedParticipants: [],
          noAudioParticipantIds: [silent.participantId],
        });
      });
    });

    describe('partial finalize (Task 3.4)', () => {
      type Team = Awaited<ReturnType<typeof team>>;

      const omit = (
        t: Team,
        ids: string[],
        token = t.owner.token,
        key: string = randomUUID(),
      ) => finalize(t.meetingId, token, key, { omitParticipantIds: ids });

      const invalidOmission = {
        error: 'Conflict',
        code: 'invalid_omission',
        message:
          'A named participant cannot be left out or processed with the audio they have. Read the recording coverage again.',
      };

      /** The job's frozen sessions and the sessions that have frozen chunks. */
      async function frozen(jobId: string) {
        const sessions = await db()
          .select()
          .from(jobInputSessions)
          .where(eq(jobInputSessions.jobId, jobId));
        const chunks = await db()
          .select()
          .from(jobInputs)
          .where(eq(jobInputs.jobId, jobId));
        return {
          sessions: sessions.map((row) => row.sessionId).sort(),
          chunkSessions: chunks.map((row) => row.sessionId).sort(),
        };
      }

      /**
       * The job read and the latest read show the same coverage to everyone.
       * Who was left out is for the owner and the leader only (FIX-08).
       */
      async function expectReadsToShow(
        t: Team,
        jobId: string,
        inputCoverage: ProcessingJob['inputCoverage'],
        omissions: ProcessingJob['omissions'],
      ) {
        for (const path of [
          `/api/v1/processing-jobs/${jobId}`,
          `/api/v1/meetings/${t.meetingId}/processing-jobs/latest`,
        ]) {
          for (const [person, sees] of [
            [t.owner, omissions],
            [t.leader, []],
            [t.reviewer, []],
            [t.member, []],
          ] as const) {
            const read = await request<ProcessingJob>(
              'GET',
              path,
              person.token,
            );
            expect(read.status).toBe(200);
            expect(read.body).toMatchObject({
              id: jobId,
              inputCoverage,
              omissions: sees,
            });
          }
        }
      }

      const bySession = (omissions: ProcessingJob['omissions']) =>
        [...omissions].sort((a, b) =>
          String(a.sessionId).localeCompare(String(b.sessionId)),
        );

      const connect = async () => {
        const url = new URL(databaseUrl!);
        url.pathname = `/${databaseName}`;
        const client = new Client({ connectionString: url.href });
        await client.connect();
        return client;
      };

      /**
       * Holds a row lock while `run` starts requests. `blocked(n)` returns once
       * n statements wait for a lock, so the order of the writes is fixed and
       * not left to timing. The lock is released when `run` returns.
       */
      async function holding(
        statement: string,
        values: unknown[],
        run: (
          blocked: (count: number) => Promise<void>,
          release: () => Promise<unknown>,
        ) => Promise<void>,
      ) {
        const holder = await connect();
        const monitor = await connect();
        try {
          await holder.query('BEGIN');
          await holder.query(statement, values);
          await run(
            async (count) => {
              const deadline = Date.now() + 2_500;
              for (;;) {
                const { rows } = await monitor.query<{ waiting: number }>(
                  `SELECT count(*)::int AS waiting FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'`,
                );
                if (rows[0]!.waiting >= count) return;
                if (Date.now() > deadline)
                  throw new Error(
                    `Fewer than ${count} statements are blocked.`,
                  );
                await new Promise((resolve) => setTimeout(resolve, 25));
              }
            },
            () => holder.query('ROLLBACK'),
          );
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
          await monitor.end();
        }
      }

      /** Pauses a Finalize after its meeting lock: the next lock is the member row. */
      const memberRow =
        'SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 FOR UPDATE';
      /** Pauses a seal or a withdrawal after its meeting lock. */
      const participantRow =
        'SELECT 1 FROM participants WHERE id = $1 FOR SHARE';

      it('leaves a complete meeting as it was with no body, {} or an empty list', async () => {
        const t = await ready(3, 2);
        const key = randomUUID();
        const created = await omit(t, [], t.owner.token, key);
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
        });
        for (const body of [undefined, {}, { omitParticipantIds: [] }]) {
          const replay = await finalize(t.meetingId, t.owner.token, key, body);
          expect(replay).toMatchObject({ status: 202, body: created.body });
        }
        expect((await frozen(created.body.id)).chunkSessions).toHaveLength(5);
        await expectReadsToShow(t, created.body.id, 'complete', []);
      });

      it.each([
        {
          name: 'a participant with no session',
          reason: 'no_audio' as const,
          prepare: async (t: Team) => ({
            participantId: (await join(t.meetingId, t.leader)).participantId,
            sessionId: null,
          }),
        },
        {
          name: 'a participant with an unsealed session',
          reason: 'unfinished_session' as const,
          prepare: (t: Team) =>
            recorded(t.meetingId, t.leader, 2, { seal: false }),
        },
        {
          name: 'a participant with a sealed session that misses chunks',
          reason: 'missing_chunks' as const,
          prepare: async (t: Team) => {
            const person = await recorded(t.meetingId, t.leader, 2, {
              seal: false,
            });
            expect(
              (await seal(person.sessionId, t.leader.token, manifest(4)))
                .status,
            ).toBe(200);
            return person;
          },
        },
        {
          name: 'a participant with a sealed session of zero chunks',
          reason: 'participant_omitted' as const,
          prepare: (t: Team) => recorded(t.meetingId, t.leader, 0),
        },
      ])('leaves out $name as $reason', async ({ reason, prepare }) => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 3);
        const left = await prepare(t);
        await endMeeting(t.meetingId, t.owner.token);
        const blocked = await finalize(t.meetingId, t.owner.token);
        expect(blocked.body.code).toBe('recordings_incomplete');

        const created = await omit(t, [left.participantId]);
        expect(created.status).toBe(202);
        const omissions = [
          {
            participantId: left.participantId,
            sessionId: left.sessionId,
            reason,
          },
        ];
        expect(created.body).toMatchObject({
          inputCoverage: 'partial',
          omissions,
        });
        expect(await frozen(created.body.id)).toEqual({
          sessions: [kept.sessionId],
          chunkSessions: [kept.sessionId, kept.sessionId, kept.sessionId],
        });
        await expectReadsToShow(t, created.body.id, 'partial', omissions);
      });

      // ADR 037 reverses the earlier rule that a sealed session from an
      // earlier grant had to be left out: audio recorded under a grant stays
      // usable after a later decision, so the meeting needs no omission.
      it('keeps a sealed session from an earlier consent grant without an omission (ADR 037)', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 3);
        const person = await recorded(t.meetingId, t.leader, 2);
        // A withdrawal in Settings and a new agreement make a new grant.
        for (const decision of ['withdrawn', 'granted'] as const)
          expect((await changeConsent(t.leader, decision)).status).toBe(201);
        await endMeeting(t.meetingId, t.owner.token);

        const created = await finalize(t.meetingId, t.owner.token);
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
        });
        const inputs = await frozen(created.body.id);
        expect([...inputs.sessions].sort()).toEqual(
          [kept.sessionId, person.sessionId].sort(),
        );
        expect(inputs.chunkSessions).toHaveLength(5);
      });

      it('leaves out every session of a participant, the complete one too', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 2);
        const left = await recorded(t.meetingId, t.leader, 3);
        const second = await seedSession(left.participantId, left.consentId, 2);
        await endMeeting(t.meetingId, t.owner.token);

        const created = await omit(t, [left.participantId]);
        expect(created.status).toBe(202);
        expect(bySession(created.body.omissions)).toEqual(
          bySession([
            {
              participantId: left.participantId,
              sessionId: left.sessionId,
              reason: 'participant_omitted',
            },
            {
              participantId: left.participantId,
              sessionId: second,
              reason: 'unfinished_session',
            },
          ]),
        );
        expect(await frozen(created.body.id)).toEqual({
          sessions: [kept.sessionId],
          chunkSessions: [kept.sessionId, kept.sessionId],
        });
      });

      it('leaves out several participants of different kinds at once', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.leader);
        const unsealed = await recorded(t.meetingId, t.reviewer, 1, {
          seal: false,
        });
        await endMeeting(t.meetingId, t.owner.token);

        const created = await omit(t, [
          unsealed.participantId.toUpperCase(),
          absent.participantId,
        ]);
        expect(created.status).toBe(202);
        expect(created.body.omissions).toEqual(
          [
            {
              participantId: absent.participantId,
              sessionId: null,
              reason: 'no_audio',
            },
            {
              participantId: unsealed.participantId,
              sessionId: unsealed.sessionId,
              reason: 'unfinished_session',
            },
          ].sort((a, b) => a.participantId.localeCompare(b.participantId)),
        );
        expect((await frozen(created.body.id)).sessions).toEqual([
          kept.sessionId,
        ]);
      });

      it('answers the same for a complete, unknown, foreign, declined, pending or withdrawn participant', async () => {
        const other = await team();
        const foreign = await join(other.meetingId, other.leader);
        const t = await team();
        const complete = await recorded(t.meetingId, t.owner, 2);
        const withdrawn = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        await legacyWithdraw(withdrawn.participantId);
        const declined = await join(t.meetingId, t.member, 'declined');
        const pending = await join(t.meetingId, t.reviewer, 'pending');
        await endMeeting(t.meetingId, t.owner.token);

        for (const id of [
          complete.participantId,
          randomUUID(),
          foreign.participantId,
          declined.participantId,
          pending.participantId,
          withdrawn.participantId,
        ]) {
          const refused = await omit(t, [id]);
          expect(refused.status).toBe(409);
          expect(refused.body).toEqual(invalidOmission);
        }
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('refuses the whole request when one of several names cannot be left out', async () => {
        const t = await team();
        const complete = await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.leader);
        await endMeeting(t.meetingId, t.owner.token);
        const refused = await omit(t, [
          absent.participantId,
          complete.participantId,
        ]);
        expect(refused.body).toEqual(invalidOmission);
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('still blocks, with the coverage, on an incomplete participant who was not named', async () => {
        const t = await team();
        const complete = await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.leader);
        const unsealed = await recorded(t.meetingId, t.member, 2, {
          seal: false,
        });
        await endMeeting(t.meetingId, t.owner.token);

        const blocked = await omit(t, [absent.participantId]);
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('recordings_incomplete');
        expect(blocked.body.coverage).toEqual(
          (await coverage(t.meetingId, t.owner.token)).body,
        );
        expect(
          blocked.body.coverage.expectedParticipants
            .map((entry) => entry.participantId)
            .sort(),
        ).toEqual(
          [
            complete.participantId,
            absent.participantId,
            unsealed.participantId,
          ].sort(),
        );
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('refuses to leave out everyone', async () => {
        const t = await team();
        const absent = await join(t.meetingId, t.owner);
        const unsealed = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        await endMeeting(t.meetingId, t.owner.token);
        const refused = await omit(t, [
          absent.participantId,
          unsealed.participantId,
        ]);
        expect(refused.status).toBe(409);
        expect(refused.body).toEqual({
          error: 'Conflict',
          code: 'no_recordings_to_process',
          message: 'At least one complete recording is needed for processing.',
        });
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('refuses a malformed list with 400 and takes up to 50 IDs', async () => {
        const t = await ready();
        const id = t.a.participantId;
        const many = Array.from({ length: 51 }, () => randomUUID());
        for (const body of [
          [],
          [id],
          'omit',
          { omitParticipantIds: id },
          { omitParticipantIds: null },
          { omitParticipantIds: ['not-a-uuid'] },
          { omitParticipantIds: [id, id] },
          { omitParticipantIds: [id, id.toUpperCase()] },
          { omitParticipantIds: many },
          { omitParticipantIds: [id], force: true },
        ]) {
          const refused = await finalize(
            t.meetingId,
            t.owner.token,
            randomUUID(),
            body,
          );
          expect(refused.status, JSON.stringify(body)).toBe(400);
          expect(refused.body.code).toBe('invalid_input');
        }
        // 50 IDs fit the body limit and reach the omission check.
        expect((await omit(t, many.slice(0, 50))).body).toEqual(
          invalidOmission,
        );
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('keeps the permissions: 403 for a member or reviewer, 404 for an outsider', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);
        const ids = [absent.participantId];
        expect((await omit(t, ids, t.member.token)).status).toBe(403);
        expect((await omit(t, ids, t.reviewer.token)).status).toBe(403);
        expect((await omit(t, ids, t.outsider.token)).status).toBe(404);
        expect(await db().select().from(processingJobs)).toHaveLength(0);
        expect((await omit(t, ids, t.owner.token)).status).toBe(202);
      });

      it('checks the meeting end and an earlier job before it judges the omissions', async () => {
        const t = await team();
        const complete = await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.leader);
        const choices = [
          [absent.participantId],
          [complete.participantId],
          [randomUUID()],
        ];

        for (const ids of choices)
          expect((await omit(t, ids)).body.code).toBe('meeting_not_ended');
        expect(await db().select().from(processingJobs)).toHaveLength(0);

        await endMeeting(t.meetingId, t.owner.token);
        expect((await omit(t, [absent.participantId])).status).toBe(202);

        for (const ids of choices)
          expect((await omit(t, ids)).body.code).toBe(
            'processing_already_requested',
          );
        // The empty path too, although its coverage is still incomplete.
        expect((await finalize(t.meetingId, t.owner.token)).body.code).toBe(
          'processing_already_requested',
        );
        expect(await db().select().from(processingJobs)).toHaveLength(1);
      });

      it('checks the sign-in and the project role before it reads the body', async () => {
        const t = await ready();
        const send = async (token: string | undefined, body: string) => {
          const response = await fetch(
            `${origin}/api/v1/meetings/${t.meetingId}/processing-jobs`,
            {
              method: 'POST',
              signal: AbortSignal.timeout(15_000),
              headers: {
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                'content-type': 'application/json',
                'idempotency-key': randomUUID(),
              },
              body,
            },
          );
          const { code } = (await response.json()) as { code: string };
          return [response.status, code];
        };

        // Not JSON, and JSON with a malformed list: the caller is judged first.
        for (const body of [
          '{"omitParticipantIds":',
          '{"omitParticipantIds":["not-a-uuid"]}',
        ]) {
          expect((await send(undefined, body))[0]).toBe(401);
          expect(await send(t.outsider.token, body)).toEqual([
            404,
            'meeting_not_found',
          ]);
          expect(await send(t.member.token, body)).toEqual([
            403,
            'meeting_host_required',
          ]);
          expect(await send(t.reviewer.token, body)).toEqual([
            403,
            'meeting_host_required',
          ]);
          expect(await send(t.owner.token, body)).toEqual([
            400,
            'invalid_input',
          ]);
        }
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('replays the same choice and conflicts on the same key with another body', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const first = await join(t.meetingId, t.leader);
        const second = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);
        const ids = [first.participantId, second.participantId];
        const key = randomUUID();
        const created = await omit(t, ids, t.owner.token, key);
        expect(created.status).toBe(202);

        // The order of the list and the case of an ID do not change the choice.
        for (const same of [
          ids,
          [...ids].reverse(),
          ids.map((id) => id.toUpperCase()),
        ]) {
          const replay = await omit(t, same, t.owner.token, key);
          expect(replay).toMatchObject({ status: 202, body: created.body });
        }
        for (const body of [
          undefined,
          {},
          { omitParticipantIds: [first.participantId] },
          { omitParticipantIds: [...ids, randomUUID()] },
        ]) {
          const conflict = await finalize(
            t.meetingId,
            t.owner.token,
            key,
            body,
          );
          expect(conflict.status).toBe(409);
          expect(conflict.body.code).toBe('idempotency_key_conflict');
        }
        expect((await omit(t, ids)).body.code).toBe(
          'processing_already_requested',
        );
        expect(await db().select().from(processingJobs)).toHaveLength(1);
      });

      it('releases the key of a refused request, so the corrected body can use it', async () => {
        const t = await team();
        const complete = await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.leader);
        await endMeeting(t.meetingId, t.owner.token);
        const key = randomUUID();
        expect(
          (await omit(t, [complete.participantId], t.owner.token, key)).body,
        ).toEqual(invalidOmission);
        expect(
          (await omit(t, [absent.participantId], t.owner.token, key)).status,
        ).toBe(202);
      });

      it('does not leave out a participant who finished after the coverage was read', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const late = await recorded(t.meetingId, t.leader, 2, { seal: false });
        await endMeeting(t.meetingId, t.owner.token);
        const before = await coverage(t.meetingId, t.owner.token);
        expect(before.body.uploadReady).toBe(false);

        await seal(late.sessionId, t.leader.token, manifest(2));
        const refused = await omit(t, [late.participantId]);
        expect(refused.body).toEqual(invalidOmission);
        expect(await db().select().from(processingJobs)).toHaveLength(0);

        const after = await coverage(t.meetingId, t.owner.token);
        expect(after.body.eligibleForFinalization).toBe(true);
        expect((await finalize(t.meetingId, t.owner.token)).body).toMatchObject(
          { inputCoverage: 'complete', omissions: [] },
        );
      });

      it('judges a participant who finishes while Finalize waits for the upload', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const late = await recorded(t.meetingId, t.leader, 2, { seal: false });
        await endMeeting(t.meetingId, t.owner.token);
        await holding(
          participantRow,
          [late.participantId],
          async (blocked, release) => {
            // The seal holds the meeting and waits for its participant row.
            const sealing = seal(late.sessionId, t.leader.token, manifest(2));
            await blocked(1);
            const finalizing = omit(t, [late.participantId]);
            await blocked(2);
            await release();
            expect((await sealing).status).toBe(200);
            const refused = await finalizing;
            expect(refused.status).toBe(409);
            expect(refused.body).toEqual(invalidOmission);
          },
        );
        expect(await db().select().from(processingJobs)).toHaveLength(0);
      });

      it('keeps a participant left out when the upload finishes during the write', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 2);
        const late = await recorded(t.meetingId, t.leader, 2, { seal: false });
        await endMeeting(t.meetingId, t.owner.token);
        let jobId = '';
        await holding(
          memberRow,
          [t.projectId, t.owner.id],
          async (blocked, release) => {
            // Finalize holds the meeting row, so the seal has to wait for it.
            const finalizing = omit(t, [late.participantId]);
            await blocked(1);
            const sealing = seal(late.sessionId, t.leader.token, manifest(2));
            await blocked(2);
            await release();
            const created = await finalizing;
            expect(created.status).toBe(202);
            jobId = created.body.id;
            expect((await sealing).status).toBe(200);
          },
        );
        expect(await frozen(jobId)).toEqual({
          sessions: [kept.sessionId],
          chunkSessions: [kept.sessionId, kept.sessionId],
        });
        await expectReadsToShow(t, jobId, 'partial', [
          {
            participantId: late.participantId,
            sessionId: late.sessionId,
            reason: 'unfinished_session',
          },
        ]);
      });

      it('excludes a participant whose withdrawal commits before the write', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const leaving = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        await endMeeting(t.meetingId, t.owner.token);
        await holding(
          participantRow,
          [leaving.participantId],
          async (blocked, release) => {
            const withdrawing = legacyWithdraw(leaving.participantId);
            await blocked(1);
            const finalizing = omit(t, [leaving.participantId]);
            await blocked(2);
            await release();
            await withdrawing;
            expect((await finalizing).body).toEqual(invalidOmission);
          },
        );
        // Read the coverage again: nobody is missing, and nobody is named.
        const created = await finalize(t.meetingId, t.owner.token);
        expect(created.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
        });
      });

      it('lets a withdrawal that arrives during the write wait for the freeze', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 2);
        const leaving = await recorded(t.meetingId, t.leader, 2, {
          seal: false,
        });
        await endMeeting(t.meetingId, t.owner.token);
        let jobId = '';
        await holding(
          memberRow,
          [t.projectId, t.owner.id],
          async (blocked, release) => {
            const finalizing = omit(t, [leaving.participantId]);
            await blocked(1);
            const withdrawing = legacyWithdraw(leaving.participantId);
            await blocked(2);
            await release();
            const created = await finalizing;
            expect(created.status).toBe(202);
            jobId = created.body.id;
            await withdrawing;
          },
        );
        expect((await frozen(jobId)).sessions).toEqual([kept.sessionId]);
        // The stored omission stays after the withdrawal (rule of ADR 030 D9).
        await expectReadsToShow(t, jobId, 'partial', [
          {
            participantId: leaving.participantId,
            sessionId: leaving.sessionId,
            reason: 'unfinished_session',
          },
        ]);
      });

      it('never names a participant who withdrew before Finalize', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const leaves = await recorded(t.meetingId, t.leader, 2);
        const absent = await join(t.meetingId, t.member);
        await legacyWithdraw(leaves.participantId);
        await endMeeting(t.meetingId, t.owner.token);
        const created = await omit(t, [absent.participantId]);
        expect(created.body.omissions).toEqual([
          {
            participantId: absent.participantId,
            sessionId: null,
            reason: 'no_audio',
          },
        ]);
        const text = JSON.stringify(created.body);
        expect(text).not.toContain(leaves.participantId);
        expect(text).not.toContain(leaves.sessionId);
      });

      it('creates one job when two Finalize requests run at once', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 2);
        const absent = await join(t.meetingId, t.member);
        await endMeeting(t.meetingId, t.owner.token);
        await holding(
          memberRow,
          [t.projectId, t.owner.id],
          async (blocked, release) => {
            const first = omit(t, [absent.participantId]);
            await blocked(1);
            const second = omit(t, [absent.participantId], t.owner.token);
            await blocked(2);
            await release();
            expect((await first).status).toBe(202);
            expect((await second).body.code).toBe(
              'processing_already_requested',
            );
          },
        );
        expect(await db().select().from(processingJobs)).toHaveLength(1);

        // The same key sent twice at once returns one job to both.
        const other = await team();
        await recorded(other.meetingId, other.owner, 2);
        const gone = await join(other.meetingId, other.member);
        await endMeeting(other.meetingId, other.owner.token);
        const key = randomUUID();
        const [one, two] = await Promise.all([
          omit(other, [gone.participantId], other.owner.token, key),
          omit(other, [gone.participantId], other.owner.token, key),
        ]);
        expect([one.status, two.status]).toEqual([202, 202]);
        expect(two.body).toEqual(one.body);
        expect(await db().select().from(processingJobs)).toHaveLength(2);
      });
    });

    describe('partial audio finalization (FIX-04)', () => {
      type Team = Awaited<ReturnType<typeof team>>;
      const at = (sequence: number) => sequence * 10_000;

      /** An open session with receipts at `sequences` only, as uploads with holes leave it. */
      async function seedSequences(
        participantId: string,
        consentId: string,
        sequences: number[],
      ) {
        const sessionId = await seedSession(participantId, consentId, 0);
        for (const sequence of sequences) await addChunk(sessionId, sequence);
        return sessionId;
      }

      const addChunk = (sessionId: string, sequence: number) =>
        db()
          .insert(audioChunks)
          .values({
            sessionId,
            sequence,
            startOffsetMs: at(sequence),
            durationMs: 10_000,
            byteLength: 1_000 + sequence,
            sha256: randomBytes(32).toString('hex'),
            storageKey: randomUUID(),
          });

      /** A participant whose session received `sequences` and, when sealed, expected `expected`. */
      async function holed(
        t: Team,
        person: Person,
        sequences: number[],
        expected: number | null,
      ) {
        const { participantId, consentId } = await join(t.meetingId, person);
        const sessionId = await seedSequences(
          participantId,
          consentId!,
          sequences,
        );
        if (expected !== null)
          expect(
            (await seal(sessionId, person.token, manifest(expected))).status,
          ).toBe(200);
        return { participantId, consentId: consentId!, sessionId };
      }

      /** The owner recorded 3 complete chunks; the leader has `sequences`. */
      async function partialMeeting(
        sequences: number[],
        expected: number | null,
      ) {
        const t = await team();
        const a = await recorded(t.meetingId, t.owner, 3);
        const b = await holed(t, t.leader, sequences, expected);
        expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
        return { ...t, a, b };
      }

      const choose = (
        t: Team,
        available: string[],
        omitted: string[] = [],
        key: string = randomUUID(),
      ) =>
        finalize(t.meetingId, t.owner.token, key, {
          ...(omitted.length ? { omitParticipantIds: omitted } : {}),
          processAvailableParticipantIds: available,
        });

      /** The frozen receipts of one session in one job, by sequence. */
      async function frozenChunks(jobId: string, sessionId: string) {
        const rows = await db()
          .select()
          .from(jobInputs)
          .where(
            and(eq(jobInputs.jobId, jobId), eq(jobInputs.sessionId, sessionId)),
          );
        return rows
          .map(({ sequence, startOffsetMs }) => ({ sequence, startOffsetMs }))
          .sort((x, y) => x.sequence - y.sequence);
      }

      async function frozenSession(jobId: string, sessionId: string) {
        const [row] = await db()
          .select()
          .from(jobInputSessions)
          .where(
            and(
              eq(jobInputSessions.jobId, jobId),
              eq(jobInputSessions.sessionId, sessionId),
            ),
          );
        return row;
      }

      const rerun = (jobId: string, token: string, key = randomUUID()) =>
        request<ProcessingJob & ProcessingBlocked>(
          'POST',
          `/api/v1/processing-jobs/${jobId}/reruns`,
          token,
          { mode: 'include_late_audio' },
          key,
        );

      const succeed = (jobId: string) =>
        db()
          .update(processingJobs)
          .set({
            status: 'succeeded',
            currentStage: 'validating',
            progressPercent: 100,
          })
          .where(eq(processingJobs.id, jobId));

      it.each([
        {
          name: 'the first chunk',
          sequences: [1, 2, 3],
          expected: 4,
          ranges: [{ first: 0, last: 0 }],
          intervals: [{ startOffsetMs: 0, endOffsetMs: at(1) }],
        },
        {
          name: 'a middle chunk',
          sequences: [0, 2, 3],
          expected: 4,
          ranges: [{ first: 1, last: 1 }],
          intervals: [{ startOffsetMs: at(1), endOffsetMs: at(2) }],
        },
        {
          name: 'the final chunk',
          sequences: [0, 1, 2],
          expected: 4,
          ranges: [{ first: 3, last: 3 }],
          intervals: [{ startOffsetMs: at(3), endOffsetMs: null }],
        },
        {
          name: 'several chunks',
          sequences: [0, 2, 5],
          expected: 7,
          ranges: [
            { first: 1, last: 1 },
            { first: 3, last: 4 },
            { first: 6, last: 6 },
          ],
          intervals: [
            { startOffsetMs: at(1), endOffsetMs: at(2) },
            { startOffsetMs: at(3), endOffsetMs: at(5) },
            { startOffsetMs: at(6), endOffsetMs: null },
          ],
        },
      ])(
        'processes the audio that arrived when $name is missing and freezes the gaps',
        async ({ sequences, expected, ranges, intervals }) => {
          const t = await partialMeeting(sequences, expected);
          const created = await choose(t, [t.b.participantId]);
          expect(created.status).toBe(202);
          const partialInputs = [
            {
              participantId: t.b.participantId,
              sessionId: t.b.sessionId,
              includedChunkCount: sequences.length,
              expectedChunkCount: expected,
              missingSequenceRanges: ranges,
              missingIntervals: intervals,
            },
          ];
          expect(created.body).toMatchObject({
            inputCoverage: 'partial',
            omissions: [],
            partialInputs,
          });
          // Exactly the received chunks, at their own offsets: nothing is
          // renumbered or moved to close a gap.
          expect(await frozenChunks(created.body.id, t.b.sessionId)).toEqual(
            sequences.map((sequence) => ({
              sequence,
              startOffsetMs: at(sequence),
            })),
          );
          expect(await frozenChunks(created.body.id, t.a.sessionId)).toEqual(
            [0, 1, 2].map((sequence) => ({
              sequence,
              startOffsetMs: at(sequence),
            })),
          );
          expect(
            await frozenSession(created.body.id, t.b.sessionId),
          ).toMatchObject({
            expectedChunkCount: expected,
            missingSequenceRanges: ranges,
            missingIntervals: intervals,
          });
          // Whose audio has gaps is for the owner and the leader (FIX-08).
          for (const path of [
            `/api/v1/processing-jobs/${created.body.id}`,
            `/api/v1/meetings/${t.meetingId}/processing-jobs/latest`,
          ]) {
            for (const [person, sees] of [
              [t.owner, partialInputs],
              [t.leader, []],
              [t.reviewer, []],
              [t.member, []],
            ] as const) {
              const read = await request<ProcessingJob>(
                'GET',
                path,
                person.token,
              );
              expect(read.status).toBe(200);
              expect(read.body).toMatchObject({
                inputCoverage: 'partial',
                omissions: [],
                partialInputs: sees,
              });
            }
          }
        },
      );

      it('processes an unfinished session and leaves its expected count unknown', async () => {
        const t = await team();
        const a = await recorded(t.meetingId, t.owner, 3);
        const b = await holed(t, t.leader, [0, 2], null);
        const c = await holed(t, t.reviewer, [0, 1], null);
        expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
        const created = await choose(t, [b.participantId, c.participantId]);
        expect(created.status).toBe(202);
        const bySession = [...created.body.partialInputs].sort((x, y) =>
          x.sessionId.localeCompare(y.sessionId),
        );
        expect(bySession).toEqual(
          [
            {
              participantId: b.participantId,
              sessionId: b.sessionId,
              includedChunkCount: 2,
              expectedChunkCount: null,
              missingSequenceRanges: [{ first: 1, last: 1 }],
              missingIntervals: [{ startOffsetMs: at(1), endOffsetMs: at(2) }],
            },
            {
              // No hole is known, but the end of the recording may be missing.
              participantId: c.participantId,
              sessionId: c.sessionId,
              includedChunkCount: 2,
              expectedChunkCount: null,
              missingSequenceRanges: [],
              missingIntervals: [],
            },
          ].sort((x, y) => x.sessionId.localeCompare(y.sessionId)),
        );
        expect(await frozenChunks(created.body.id, a.sessionId)).toHaveLength(
          3,
        );
        expect(await frozenSession(created.body.id, b.sessionId)).toMatchObject(
          { expectedChunkCount: null },
        );
      });

      it('mixes the three choices in one request', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 3);
        const b = await holed(t, t.leader, [0, 2], 3);
        const c = await holed(t, t.reviewer, [1], 2);
        expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
        const created = await choose(t, [b.participantId], [c.participantId]);
        expect(created.status).toBe(202);
        expect(created.body.inputCoverage).toBe('partial');
        expect(created.body.omissions).toEqual([
          {
            participantId: c.participantId,
            sessionId: c.sessionId,
            reason: 'missing_chunks',
          },
        ]);
        expect(created.body.partialInputs.map((p) => p.sessionId)).toEqual([
          b.sessionId,
        ]);
        expect(await frozenChunks(created.body.id, c.sessionId)).toEqual([]);
        expect(await frozenSession(created.body.id, c.sessionId)).toBe(
          undefined,
        );
      });

      it('refuses choices that do not match the coverage', async () => {
        const t = await team();
        const a = await recorded(t.meetingId, t.owner, 3);
        const b = await holed(t, t.leader, [0, 2], 3);
        const silent = await join(t.meetingId, t.reviewer);
        expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
        const invalid = {
          error: 'Conflict',
          code: 'invalid_omission',
          message:
            'A named participant cannot be left out or processed with the audio they have. Read the recording coverage again.',
        };
        // A complete recording, a participant with no audio and a stranger.
        for (const available of [
          [a.participantId, b.participantId],
          [b.participantId, silent.participantId],
          [b.participantId, randomUUID()],
        ]) {
          const refused = await choose(t, available);
          expect(refused.status).toBe(409);
          expect(refused.body).toEqual(invalid);
        }
        // The same participant in both lists.
        const both = await choose(t, [b.participantId], [b.participantId]);
        expect(both.status).toBe(400);
        expect(both.body.code).toBe('invalid_input');
        // Another incomplete participant left unnamed blocks Finalize.
        const unnamed = await choose(t, [b.participantId], []);
        expect(unnamed.status).toBe(409);
        expect(unnamed.body.code).toBe('recordings_incomplete');
        expect(await db().select().from(processingJobs)).toEqual([]);
        // The participant with no audio can still be left out.
        const created = await choose(
          t,
          [b.participantId],
          [silent.participantId],
        );
        expect(created.status).toBe(202);
      });

      it('refuses audio whose consent was withdrawn', async () => {
        const t = await partialMeeting([0, 2], 3);
        await legacyWithdraw(t.b.participantId);
        const refused = await choose(t, [t.b.participantId]);
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('invalid_omission');
        // A withdrawal already excludes the participant without a choice.
        const created = await finalize(t.meetingId, t.owner.token);
        expect(created.status).toBe(202);
        expect(created.body.partialInputs).toEqual([]);
        expect(await frozenChunks(created.body.id, t.b.sessionId)).toEqual([]);
      });

      it('reads two full lists sent as indented JSON', async () => {
        const t = await partialMeeting([0, 2], 3);
        const ids = () => Array.from({ length: 50 }, () => randomUUID());
        const body = JSON.stringify(
          { omitParticipantIds: ids(), processAvailableParticipantIds: ids() },
          null,
          2,
        );
        expect(body.length).toBeGreaterThan(4096);
        const response = await fetch(
          `${origin}/api/v1/meetings/${t.meetingId}/processing-jobs`,
          {
            method: 'POST',
            signal: AbortSignal.timeout(15_000),
            headers: {
              authorization: `Bearer ${t.owner.token}`,
              'content-type': 'application/json',
              'idempotency-key': randomUUID(),
            },
            body,
          },
        );
        // The body is read; the strangers in it are refused as a choice.
        expect(response.status).toBe(409);
        expect(((await response.json()) as { code: string }).code).toBe(
          'invalid_omission',
        );
      });

      it('replays a repeated request and refuses a different one', async () => {
        const t = await team();
        await recorded(t.meetingId, t.owner, 3);
        const b = await holed(t, t.leader, [0, 2], 3);
        const c = await holed(t, t.reviewer, [1], 2);
        expect((await endMeeting(t.meetingId, t.owner.token)).status).toBe(200);
        const key = randomUUID();
        const ids = [b.participantId, c.participantId];
        const created = await choose(t, ids, [], key);
        expect(created.status).toBe(202);
        const replay = await choose(t, [...ids].reverse(), [], key);
        expect(replay).toMatchObject({ status: 202, body: created.body });
        const changed = await choose(
          t,
          [b.participantId],
          [c.participantId],
          key,
        );
        expect(changed.status).toBe(409);
        expect(changed.body.code).toBe('idempotency_key_conflict');
        const again = await choose(t, ids);
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('processing_already_requested');
        expect(await db().select().from(processingJobs)).toHaveLength(1);
      });

      it('keeps a frozen job as it was when the missing audio arrives later', async () => {
        const t = await partialMeeting([0, 2], 4);
        const created = await choose(t, [t.b.participantId]);
        expect(created.status).toBe(202);
        const before = {
          chunks: await frozenChunks(created.body.id, t.b.sessionId),
          session: await frozenSession(created.body.id, t.b.sessionId),
        };
        await addChunk(t.b.sessionId, 1);
        await addChunk(t.b.sessionId, 3);
        expect(await frozenChunks(created.body.id, t.b.sessionId)).toEqual(
          before.chunks,
        );
        expect(await frozenSession(created.body.id, t.b.sessionId)).toEqual(
          before.session,
        );
        // The owner reads the list; a member gets none (FIX-08).
        const read = await request<ProcessingJob>(
          'GET',
          `/api/v1/processing-jobs/${created.body.id}`,
          t.owner.token,
        );
        expect(read.body.partialInputs).toEqual(created.body.partialInputs);
        // The frozen record cannot be rewritten either.
        await rejectsWith(
          db()
            .update(processingJobs)
            .set({ partialInputs: [] })
            .where(eq(processingJobs.id, created.body.id)),
          /keeps the partial inputs/,
        );
      });

      it('includes late audio only through an explicit rerun', async () => {
        const t = await partialMeeting([0, 3], 5);
        const first = await choose(t, [t.b.participantId]);
        expect(first.status).toBe(202);
        await succeed(first.body.id);
        // Nothing new arrived yet.
        const early = await rerun(first.body.id, t.owner.token);
        expect(early.status).toBe(409);
        expect(early.body.code).toBe('no_late_audio');

        // One of the two holes is filled: the rerun is still partial.
        await addChunk(t.b.sessionId, 1);
        await addChunk(t.b.sessionId, 2);
        const second = await rerun(first.body.id, t.owner.token);
        expect(second.status).toBe(202);
        expect(second.body).toMatchObject({
          previousJobId: first.body.id,
          rerunMode: 'include_late_audio',
          inputCoverage: 'partial',
          partialInputs: [
            {
              sessionId: t.b.sessionId,
              includedChunkCount: 4,
              expectedChunkCount: 5,
              missingSequenceRanges: [{ first: 4, last: 4 }],
              missingIntervals: [{ startOffsetMs: at(4), endOffsetMs: null }],
            },
          ],
        });
        expect(
          (await frozenChunks(second.body.id, t.b.sessionId)).map(
            (c) => c.sequence,
          ),
        ).toEqual([0, 1, 2, 3]);
        expect(await frozenChunks(second.body.id, t.a.sessionId)).toHaveLength(
          3,
        );
        // The first job keeps its own snapshot.
        expect(
          (await frozenChunks(first.body.id, t.b.sessionId)).map(
            (c) => c.sequence,
          ),
        ).toEqual([0, 3]);
        const [old] = await db()
          .select()
          .from(processingJobs)
          .where(eq(processingJobs.id, first.body.id));
        expect(old?.supersededAt).not.toBeNull();

        // The last chunk arrives: the next rerun is complete.
        await succeed(second.body.id);
        await addChunk(t.b.sessionId, 4);
        const third = await rerun(second.body.id, t.owner.token);
        expect(third.status).toBe(202);
        expect(third.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
          partialInputs: [],
        });
        expect(await frozenSession(third.body.id, t.b.sessionId)).toMatchObject(
          {
            expectedChunkCount: 5,
            missingSequenceRanges: [],
            missingIntervals: [],
          },
        );
        expect(await frozenChunks(third.body.id, t.b.sessionId)).toHaveLength(
          5,
        );
      });

      it('refuses the late audio rerun without partial inputs or after a withdrawal', async () => {
        const complete = await ready(3, 2);
        const whole = await finalize(complete.meetingId, complete.owner.token);
        await succeed(whole.body.id);
        const refused = await rerun(whole.body.id, complete.owner.token);
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('rerun_requires_partial_inputs');

        const t = await partialMeeting([0, 2], 3);
        const created = await choose(t, [t.b.participantId]);
        await succeed(created.body.id);
        await addChunk(t.b.sessionId, 1);
        await legacyWithdraw(t.b.participantId);
        const blocked = await rerun(created.body.id, t.owner.token);
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('rerun_blocked_by_withdrawal');
        expect(
          await db()
            .select()
            .from(processingJobs)
            .where(eq(processingJobs.meetingId, t.meetingId)),
        ).toHaveLength(1);
      });
    });

    describe('reading jobs', () => {
      it('lets any project member read, and nobody else', async () => {
        const t = await ready();
        const created = await finalize(t.meetingId, t.owner.token);
        const path = `/api/v1/processing-jobs/${created.body.id}`;
        for (const person of [t.owner, t.leader, t.reviewer, t.member]) {
          const read = await request<ProcessingJob>('GET', path, person.token);
          expect(read.status).toBe(200);
          expect(read.body).toEqual(created.body);
          expect(read.headers.get('cache-control')).toBe('no-store');
        }
        expect((await request('GET', path, t.outsider.token)).status).toBe(404);
        expect((await request('GET', path)).status).toBe(401);
        expect(
          (
            await request(
              'GET',
              `/api/v1/processing-jobs/${randomUUID()}`,
              t.owner.token,
            )
          ).status,
        ).toBe(404);
        expect(
          (await request('GET', '/api/v1/processing-jobs/nope', t.owner.token))
            .status,
        ).toBe(400);
      });

      it('does not expose a job of another project', async () => {
        const t = await ready();
        const created = await finalize(t.meetingId, t.owner.token);
        const stranger = await account('stranger');
        await request(
          'POST',
          '/api/v1/projects',
          stranger.token,
          { name: 'Other' },
          randomUUID(),
        );
        expect(
          (
            await request(
              'GET',
              `/api/v1/processing-jobs/${created.body.id}`,
              stranger.token,
            )
          ).status,
        ).toBe(404);
      });

      it('reports progress, a failure and never the internal withdrawal record', async () => {
        const t = await ready();
        const created = await finalize(t.meetingId, t.owner.token);
        await db()
          .update(processingJobs)
          .set({
            status: 'failed',
            currentStage: 'extracting',
            progressPercent: 55,
            errorStage: 'extracting',
            errorCode: 'worker_error',
            errorMessage: 'The extraction stage stopped.',
            internalWithdrawals: [
              {
                participantId: t.b.participantId,
                at: new Date().toISOString(),
              },
            ],
            leaseOwner: 'worker-1',
            leaseUntil: new Date(),
            stageCheckpoints: { transcribing: { done: true } },
          })
          .where(eq(processingJobs.id, created.body.id));
        const read = await request<ProcessingJob>(
          'GET',
          `/api/v1/processing-jobs/${created.body.id}`,
          t.member.token,
        );
        expect(read.body).toEqual({
          id: created.body.id,
          meetingId: t.meetingId,
          status: 'failed',
          inputCoverage: 'complete',
          omissions: [],
          partialInputs: [],
          createdAt: created.body.createdAt,
          progressPercent: 55,
          failure: {
            stage: 'extracting',
            code: 'worker_error',
            message: 'The extraction stage stopped.',
          },
          previousJobId: null,
          rerunMode: null,
          supersededAt: null,
        });
        const text = JSON.stringify(read.body);
        for (const secret of [
          t.b.participantId,
          'internal',
          'worker-1',
          'checkpoint',
          'withdraw',
        ])
          expect(text).not.toContain(secret);
      });

      it('finds the latest job of a meeting for a member and hides it from outsiders', async () => {
        const t = await ready();
        const path = `/api/v1/meetings/${t.meetingId}/processing-jobs/latest`;
        const none = await request<{ code: string }>(
          'GET',
          path,
          t.member.token,
        );
        expect(none).toMatchObject({
          status: 404,
          body: { code: 'processing_job_not_found' },
        });
        const created = await finalize(t.meetingId, t.owner.token);
        const latest = await request<ProcessingJob>(
          'GET',
          path,
          t.member.token,
        );
        expect(latest).toMatchObject({ status: 200, body: created.body });
        expect((await request('GET', path, t.outsider.token)).status).toBe(404);
        expect((await request('GET', path)).status).toBe(401);
        expect(
          (
            await request(
              'GET',
              `/api/v1/meetings/${randomUUID()}/processing-jobs/latest`,
              t.member.token,
            )
          ).status,
        ).toBe(404);
      });
    });

    // Task 3.22 made a repeated agreement in the meeting keep its grant, so a
    // recording bound to it still counted. Consent is given in Settings now
    // (ADR 037, FEAT-03), and the same must hold for the account's answer.
    describe('giving consent again (Task 3.22, ADR 037)', () => {
      const history = (participantId: string) =>
        db()
          .select()
          .from(consentRecords)
          .where(eq(consentRecords.participantId, participantId))
          .orderBy(consentRecords.eventNumber);
      const statuses = async (meetingId: string, token: string) =>
        Object.fromEntries(
          (await coverage(meetingId, token)).body.expectedParticipants.map(
            (p) => [p.participantId, p.uploadStatus],
          ),
        );

      async function expectAllComplete(
        meetingId: string,
        token: string,
        participantIds: string[],
      ) {
        expect(await statuses(meetingId, token)).toEqual(
          Object.fromEntries(participantIds.map((id) => [id, 'complete'])),
        );
        const created = await finalize(meetingId, token);
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          inputCoverage: 'complete',
          omissions: [],
        });
      }

      it('keeps the grant when consent is given twice, and a recording bound to it seals', async () => {
        const t = await team();
        const person = await join(t.meetingId, t.owner);
        const before = await history(person.participantId);
        expect(before).toHaveLength(1);
        expect(before[0]?.id).toBe(person.consentId);
        expect((await changeConsent(t.owner, 'granted')).status).toBe(200);
        expect(await history(person.participantId)).toEqual(before);
        const sessionId = await seedSession(
          person.participantId,
          person.consentId!,
          2,
        );
        expect((await seal(sessionId, t.owner.token, manifest(2))).status).toBe(
          200,
        );
        await endMeeting(t.meetingId, t.owner.token);
        await expectAllComplete(t.meetingId, t.owner.token, [
          person.participantId,
        ]);
      });

      it('keeps a sealed recording complete when consent is given again after the seal and after the end', async () => {
        const t = await team();
        const person = await recorded(t.meetingId, t.owner, 3);
        expect((await changeConsent(t.owner, 'granted')).status).toBe(200);
        // The sealed manifest still replays under the same grant.
        expect(
          (await seal(person.sessionId, t.owner.token, manifest(3))).status,
        ).toBe(200);
        await endMeeting(t.meetingId, t.owner.token);
        // An ended meeting is left alone.
        expect((await changeConsent(t.owner, 'granted')).status).toBe(200);
        expect(await history(person.participantId)).toHaveLength(1);
        await expectAllComplete(t.meetingId, t.owner.token, [
          person.participantId,
        ]);
      });

      it('lets an open recording seal after consent is given again', async () => {
        const t = await team();
        const person = await recorded(t.meetingId, t.owner, 2, {
          seal: false,
        });
        expect((await changeConsent(t.owner, 'granted')).status).toBe(200);
        expect(
          (await seal(person.sessionId, t.owner.token, manifest(2))).status,
        ).toBe(200);
        await endMeeting(t.meetingId, t.owner.token);
        await expectAllComplete(t.meetingId, t.owner.token, [
          person.participantId,
        ]);
      });

      it('gives two agreements that race one grant in the meeting', async () => {
        const t = await team();
        const person = await join(t.meetingId, t.owner);
        expect((await changeConsent(t.owner, 'withdrawn')).status).toBe(201);
        const answers = await Promise.all([
          changeConsent(t.owner, 'granted'),
          changeConsent(t.owner, 'granted'),
        ]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
        expect(
          (await history(person.participantId)).map((r) => r.decision),
        ).toEqual(['granted', 'withdrawn', 'granted']);
      });

      it('replays an agreement under its Idempotency-Key without granting again, and keeps the key rules', async () => {
        const t = await team();
        const person = await join(t.meetingId, t.owner);
        expect((await changeConsent(t.owner, 'withdrawn')).status).toBe(201);
        const key = randomUUID();
        const first = await changeConsent(t.owner, 'granted', key);
        expect(first.status).toBe(201);
        expect((await changeConsent(t.owner, 'withdrawn')).status).toBe(201);
        // A replay is a receipt. It does not grant again.
        const replay = await changeConsent(t.owner, 'granted', key);
        // Status and body, not the whole response: its Date header changes
        // when the replay falls in a later second.
        expect({ status: replay.status, body: replay.body }).toEqual({
          status: first.status,
          body: first.body,
        });
        const [row] = await db()
          .select()
          .from(participants)
          .where(eq(participants.id, person.participantId));
        expect(row?.consentState).toBe('withdrawn');
        expect(await changeConsent(t.owner, 'withdrawn', key)).toMatchObject({
          status: 409,
          body: { code: 'idempotency_key_conflict' },
        });
      });

      it('keeps a recording made under a grant for an earlier notice complete (ADR 037)', async () => {
        const t = await team();
        const person = await join(t.meetingId, t.owner, 'pending');
        // The API serves one version, so an earlier agreement is seeded.
        await db()
          .insert(consentNotices)
          .values({ version: 'recording-v0', text: 'An earlier notice.' });
        const [older] = await db()
          .insert(consentRecords)
          .values({
            participantId: person.participantId,
            eventNumber: 1,
            decision: 'granted',
            noticeVersion: 'recording-v0',
          })
          .returning();
        await db()
          .update(participants)
          .set({ consentState: 'granted', consentEventNumber: 1 })
          .where(eq(participants.id, person.participantId));
        const sessionId = await seedSession(person.participantId, older!.id, 2);
        expect((await seal(sessionId, t.owner.token, manifest(2))).status).toBe(
          200,
        );
        // The account agrees to the current notice: the attendance already
        // holds a grant, so its recording stays bound to that one.
        expect((await changeConsent(t.owner, 'granted')).status).toBe(200);
        expect(await history(person.participantId)).toEqual([older]);
        expect((await seal(sessionId, t.owner.token, manifest(2))).status).toBe(
          200,
        );
        await endMeeting(t.meetingId, t.owner.token);
        await expectAllComplete(t.meetingId, t.owner.token, [
          person.participantId,
        ]);
      });

      it('keeps the recording of a participant who withdrew in Settings and then agreed again (ADR 037)', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.leader, 2);
        const person = await recorded(t.meetingId, t.owner, 2);
        expect((await changeConsent(t.owner, 'withdrawn')).status).toBe(201);
        // The withdrawal keeps the audio already recorded under the grant.
        expect(await statuses(t.meetingId, t.owner.token)).toEqual({
          [kept.participantId]: 'complete',
          [person.participantId]: 'complete',
        });

        expect((await changeConsent(t.owner, 'granted')).status).toBe(201);
        const events = await history(person.participantId);
        expect(events.map((event) => event.decision)).toEqual([
          'granted',
          'withdrawn',
          'granted',
        ]);
        expect(events[2]?.id).not.toBe(person.consentId);
        await endMeeting(t.meetingId, t.owner.token);
        await expectAllComplete(t.meetingId, t.owner.token, [
          kept.participantId,
          person.participantId,
        ]);
      });

      it('keeps a quarantine from before FEAT-03 when the account agrees again', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.leader, 2);
        const person = await recorded(t.meetingId, t.owner, 2);
        await legacyWithdraw(person.participantId);
        // A withdrawal is not final any more (ADR 037): the live attendance
        // gains a new grant. The quarantined session stays out.
        expect((await changeConsent(t.owner, 'granted')).status).toBe(201);
        expect(
          (await history(person.participantId)).map((r) => r.decision),
        ).toEqual(['granted', 'withdrawn', 'granted']);
        const [session] = await db()
          .select()
          .from(recordingSessions)
          .where(eq(recordingSessions.id, person.sessionId));
        expect(session?.status).toBe('quarantined');
        // The quarantined audio never counts: the new window needs its own.
        expect(await statuses(t.meetingId, t.owner.token)).toEqual({
          [kept.participantId]: 'complete',
          [person.participantId]: 'missing',
        });
        const next = await seedSession(
          person.participantId,
          (await history(person.participantId))[2]!.id,
          2,
        );
        expect((await seal(next, t.owner.token, manifest(2))).status).toBe(200);
        await endMeeting(t.meetingId, t.owner.token);
        await expectAllComplete(t.meetingId, t.owner.token, [
          kept.participantId,
          person.participantId,
        ]);
        // The job froze the new session and never the quarantined one.
        const frozenSessions = (await db().select().from(jobInputSessions)).map(
          (row) => row.sessionId,
        );
        expect(frozenSessions).toContain(next);
        expect(frozenSessions).not.toContain(person.sessionId);
      });
    });

    describe('database guards', () => {
      it('keeps frozen inputs immutable and refuses a job without chunks', async () => {
        const t = await ready(2, 1);
        const created = await finalize(t.meetingId, t.owner.token);
        await rejectsWith(
          db()
            .update(jobInputs)
            .set({ durationMs: 1 })
            .where(eq(jobInputs.jobId, created.body.id)),
          /immutable/,
        );
        await rejectsWith(
          db().delete(jobInputs).where(eq(jobInputs.jobId, created.body.id)),
          /immutable/,
        );
        await rejectsWith(
          db()
            .update(jobInputSessions)
            .set({ clockUncertaintyMs: 1 })
            .where(eq(jobInputSessions.jobId, created.body.id)),
          /immutable/,
        );
        await rejectsWith(
          db()
            .delete(jobInputSessions)
            .where(eq(jobInputSessions.jobId, created.body.id)),
          /immutable/,
        );
        // An input cannot be added to an existing job from a later transaction.
        await rejectsWith(
          db()
            .insert(jobInputs)
            .values({
              jobId: created.body.id,
              sessionId: t.a.sessionId,
              sequence: 0,
              startOffsetMs: 0,
              durationMs: 10_000,
              byteLength: 1,
              sha256: randomBytes(32).toString('hex'),
            }),
          /only be added when the job is created|duplicate key/,
        );
        // A job needs at least one frozen chunk.
        await rejectsWith(
          db().insert(processingJobs).values({
            meetingId: t.meetingId,
            requestedBy: t.owner.id,
            status: 'failed',
            currentStage: 'preparing',
            errorStage: 'preparing',
            errorCode: 'worker_error',
            errorMessage: 'Stopped.',
          }),
          /at least one frozen chunk/,
        );
      });

      it('rejects a job input from another meeting and a changed job identity', async () => {
        const t = await ready(1, 1);
        const created = await finalize(t.meetingId, t.owner.token);
        await rejectsWith(
          db()
            .update(processingJobs)
            .set({ meetingId: randomUUID() })
            .where(eq(processingJobs.id, created.body.id)),
          /keeps its meeting|foreign key/,
        );
        await rejectsWith(
          db()
            .update(processingJobs)
            .set({ requestedBy: t.leader.id })
            .where(eq(processingJobs.id, created.body.id)),
          /keeps its meeting/,
        );
      });

      it('allows one active job per meeting and bounds states and errors', async () => {
        const t = await ready(1, 1);
        const created = await finalize(t.meetingId, t.owner.token);
        const set = (values: Partial<typeof processingJobs.$inferInsert>) =>
          db()
            .update(processingJobs)
            .set(values)
            .where(eq(processingJobs.id, created.body.id));
        await rejectsWith(set({ status: 'paused' as never }), /status_valid/);
        await rejectsWith(set({ status: 'failed' }), /error_valid/);
        await rejectsWith(
          set({
            status: 'failed',
            currentStage: 'preparing',
            errorStage: 'preparing',
            errorCode: 'Not Snake Case',
            errorMessage: 'x',
          }),
          /error_valid/,
        );
        await rejectsWith(
          set({
            status: 'failed',
            currentStage: 'preparing',
            errorStage: 'preparing',
            errorCode: 'worker_error',
            errorMessage: 'x'.repeat(501),
          }),
          /error_valid/,
        );
        await rejectsWith(
          set({ status: 'extracting' }),
          /stage_matches_status/,
        );
        await rejectsWith(set({ progressPercent: 101 }), /progress_range/);
        await rejectsWith(set({ leaseOwner: 'worker' }), /lease_pair/);
        await rejectsWith(set({ attemptCount: -1 }), /attempts_range/);
        await rejectsWith(
          set({ stageCheckpoints: { big: 'x'.repeat(1_100_000) } }),
          /checkpoints_size/,
        );
        // A terminal job leaves room for a new active one (reruns, Part 2).
        await set({
          status: 'succeeded',
          currentStage: 'validating',
          progressPercent: 100,
        });
        expect(
          (await db().select().from(processingJobs)).map(
            ({ status }) => status,
          ),
        ).toEqual(['succeeded']);
      });
    });
  },
);
