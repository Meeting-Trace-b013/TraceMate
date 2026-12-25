import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDatabaseConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrations.js';

/**
 * Migrations 0010 to 0012 (results ADR 033, extraction ADR 035): the
 * database rules for transcript lines, meeting summaries and their evidence,
 * the hardening rules R10 to R12, and published items and task sources. These tests write SQL directly, as
 * the publishing routes of later pull requests will, and check that the
 * database refuses what a route must never store. All text is synthetic.
 */

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: testUrl });
const databaseName = `tracemate_results_${randomUUID().replaceAll('-', '')}`;
const url = new URL(testUrl);
url.pathname = `/${databaseName}`;

const refused = (message: string) => ({
  code: '23000',
  message: expect.stringContaining(message),
});
const checkFailed = (constraint: string) => ({ code: '23514', constraint });

describe(
  'results schema (migrations 0010 to 0012)',
  { timeout: 30_000 },
  () => {
    let db: Client;

    async function connect() {
      const client = new Client({ connectionString: url.href });
      await client.connect();
      return client;
    }

    beforeAll(async () => {
      await admin.connect();
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      await applyMigrations(readDatabaseConfig({ DATABASE_URL: url.href })!);
      db = await connect();
      await db.query(
        `INSERT INTO consent_notices (version, text) VALUES ('results-fixture', 'Fixture notice')`,
      );
    });

    afterAll(async () => {
      try {
        await db?.end();
        await admin.query(
          `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
        );
      } finally {
        await admin.end();
      }
    });

    /** An ended meeting with one consenting participant and one sealed chunk. */
    async function meeting() {
      const userId = randomUUID();
      const projectId = randomUUID();
      const meetingId = randomUUID();
      const participantId = randomUUID();
      const consentId = randomUUID();
      const sessionId = randomUUID();
      await db.query(
        `INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, 'Speaker', 'unused')`,
        [userId, `${userId}@example.test`],
      );
      // A project needs its owner by the end of the creating transaction.
      await db.query('BEGIN');
      await db.query(
        `INSERT INTO projects (id, name) VALUES ($1, 'Fixture project')`,
        [projectId],
      );
      await db.query(
        `INSERT INTO project_members (project_id, user_id, role_key) VALUES ($1, $2, 'leader')`,
        [projectId, userId],
      );
      await db.query('COMMIT');
      await db.query(
        `INSERT INTO meetings (id, project_id, title, starts_at, status, started_at, ended_at, host_user_id)
       VALUES ($1, $2, 'Fixture meeting', now(), 'ended', now(), now(), $3)`,
        [meetingId, projectId, userId],
      );
      await db.query(
        `INSERT INTO participants (id, meeting_id, project_id, user_id, conference_app, consent_state, consent_event_number)
       VALUES ($1, $2, $3, $4, 'other', 'granted', 1)`,
        [participantId, meetingId, projectId, userId],
      );
      await db.query(
        `INSERT INTO consent_records (id, participant_id, event_number, decision, notice_version)
       VALUES ($1, $2, 1, 'granted', 'results-fixture')`,
        [consentId, participantId],
      );
      await db.query(
        `INSERT INTO recording_sessions (id, participant_id, consent_id, started_at, clock_uncertainty_ms, mute_mode, status, expected_chunk_count)
       VALUES ($1, $2, $3, now(), 40, 'default', 'finalized', 1)`,
        [sessionId, participantId, consentId],
      );
      await db.query(
        `INSERT INTO audio_chunks (session_id, sequence, start_offset_ms, duration_ms, byte_length, sha256, storage_key)
       VALUES ($1, 0, 0, 30000, 16, $2, $3)`,
        [sessionId, 'a'.repeat(64), randomUUID()],
      );
      return { userId, meetingId, participantId, sessionId };
    }

    type Meeting = Awaited<ReturnType<typeof meeting>>;

    /** A job with its frozen input, created in one transaction as Finalize does. */
    async function job(
      m: Meeting,
      options: {
        status?: string;
        leaseEpoch?: number;
        previousJobId?: string;
      } = {},
    ) {
      const id = randomUUID();
      const status = options.status ?? 'succeeded';
      await db.query('BEGIN');
      try {
        await db.query(
          `INSERT INTO processing_jobs (id, meeting_id, requested_by, status, lease_epoch, previous_job_id, rerun_mode)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            id,
            m.meetingId,
            m.userId,
            status,
            options.leaseEpoch ?? 1,
            options.previousJobId ?? null,
            options.previousJobId ? 'analysis_only' : null,
          ],
        );
        await db.query(
          `INSERT INTO job_input_sessions (job_id, session_id, participant_id, started_at, clock_uncertainty_ms, expected_chunk_count, capture_gaps, clock_samples)
         VALUES ($1, $2, $3, now(), 40, 1, '[]', '[]')`,
          [id, m.sessionId, m.participantId],
        );
        await db.query(
          `INSERT INTO job_inputs (job_id, session_id, sequence, start_offset_ms, duration_ms, byte_length, sha256)
         VALUES ($1, $2, 0, 0, 30000, 16, $3)`,
          [id, m.sessionId, 'a'.repeat(64)],
        );
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      }
      return id;
    }

    interface Line {
      line: number;
      startMs?: number;
      endMs?: number;
      epoch?: number | null;
      media?: boolean;
      flags?: string[];
      duplicateOf?: number | null;
      sourceId?: string | null;
      text?: string;
      sessionId?: string;
    }

    /** Writes one transcript line and returns its ID. */
    async function line(
      client: Client,
      m: Meeting,
      jobId: string,
      l: Line,
    ): Promise<string> {
      const id = randomUUID();
      const start = l.startMs ?? l.line * 1000;
      await client.query(
        `INSERT INTO transcript_segments (id, job_id, session_id, line_number, start_ms, end_ms, clock_uncertainty_ms,
         media_start_ms, media_end_ms, speaker_name, language_tag, original_text, text, quality_flags,
         duplicate_of_line, published_epoch, source_segment_id)
       VALUES ($1, $2, $3, $4, $5, $6, 40, $7, $8, 'Speaker', 'en', $9, $9, $10, $11, $12, $13)`,
        [
          id,
          jobId,
          l.sessionId ?? m.sessionId,
          l.line,
          start,
          l.endMs ?? start + 900,
          l.media === false ? null : start,
          l.media === false ? null : start + 900,
          l.text ?? `Synthetic line ${l.line}`,
          l.flags ?? [],
          l.duplicateOf ?? null,
          l.epoch === undefined ? 1 : l.epoch,
          l.sourceId ?? null,
        ],
      );
      return id;
    }

    function seal(client: Client, jobId: string, count: number) {
      return client.query(
        `UPDATE processing_jobs SET transcript_sealed_at = now(), transcript_line_count = $2 WHERE id = $1`,
        [jobId, count],
      );
    }

    /** A job with a sealed two-line transcript, one line suppressed as an echo. */
    async function sealedJob(m: Meeting) {
      const jobId = await job(m);
      const kept = await line(db, m, jobId, { line: 1, flags: ['overlap'] });
      const echo = await line(db, m, jobId, {
        line: 2,
        flags: ['echo'],
        duplicateOf: 1,
      });
      await seal(db, jobId, 2);
      return { jobId, kept, echo };
    }

    async function summary(
      jobId: string,
      values: {
        epoch?: number | null;
        sourceJobId?: string | null;
        language?: string;
        main?: boolean;
      } = {},
    ) {
      await db.query(
        `INSERT INTO meeting_summaries (job_id, overview, published_epoch, source_job_id, language_tag, is_main)
       VALUES ($1, 'Synthetic overview', $2, $3, $4, $5)`,
        [
          jobId,
          values.epoch === undefined ? 1 : values.epoch,
          values.sourceJobId ?? null,
          values.language ?? 'en',
          values.main ?? true,
        ],
      );
    }

    function entry(
      jobId: string,
      kind: 'topic' | 'next_step',
      position: number,
      title: string | null,
      body: string,
      language = 'en',
    ) {
      return db.query(
        `INSERT INTO summary_entries (job_id, kind, position, title, body, language_tag) VALUES ($1, $2, $3, $4, $5, $6)`,
        [jobId, kind, position, title, body, language],
      );
    }

    function evidence(
      jobId: string,
      kind: 'topic' | 'next_step',
      position: number,
      segmentId: string,
      language = 'en',
    ) {
      return db.query(
        `INSERT INTO summary_evidence (job_id, kind, position, segment_id, language_tag) VALUES ($1, $2, $3, $4, $5)`,
        [jobId, kind, position, segmentId, language],
      );
    }

    /** Resolves once another session of this database waits on a row lock. */
    async function lockWaiter(monitor: Client) {
      const deadline = Date.now() + 2_500;
      for (;;) {
        const { rows } = await monitor.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows[0]!.waiting >= 1) return;
        if (Date.now() > deadline) throw new Error('Nothing waits on a lock.');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    const sealSummary = (jobId: string) =>
      db.query(
        `UPDATE meeting_summaries SET sealed_at = now() WHERE job_id = $1`,
        [jobId],
      );

    it('fixes a sealed transcript and keeps only text corrections', async () => {
      const m = await meeting();
      const { jobId, kept } = await sealedJob(m);

      await expect(line(db, m, jobId, { line: 3 })).rejects.toMatchObject(
        refused('A sealed transcript is fixed'),
      );
      await expect(
        db.query(`DELETE FROM transcript_segments WHERE id = $1`, [kept]),
      ).rejects.toMatchObject(refused('A sealed transcript is fixed'));
      for (const change of [
        'start_ms = start_ms + 1',
        "speaker_name = 'Someone else'",
        "original_text = 'Changed'",
        "quality_flags = '{}'",
        'published_epoch = 2',
      ])
        await expect(
          db.query(`UPDATE transcript_segments SET ${change} WHERE id = $1`, [
            kept,
          ]),
        ).rejects.toMatchObject(refused('keeps its job, source, timing'));
      await expect(
        db.query(
          `UPDATE processing_jobs SET transcript_sealed_at = NULL, transcript_line_count = NULL WHERE id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject(refused('A sealed transcript stays sealed'));
      await expect(seal(db, jobId, 5)).rejects.toMatchObject(
        refused('A sealed transcript stays sealed'),
      );

      // A correction changes the text and revision and keeps the original.
      await db.query(
        `UPDATE transcript_segments SET text = 'Corrected line', revision = 2 WHERE id = $1`,
        [kept],
      );
      const { rows } = await db.query(
        `SELECT text, original_text, revision FROM transcript_segments WHERE id = $1`,
        [kept],
      );
      expect(rows).toEqual([
        {
          text: 'Corrected line',
          original_text: 'Synthetic line 1',
          revision: '2',
        },
      ]);
    });

    it('refuses a stale fencing token when a line is written and when it is sealed', async () => {
      const m = await meeting();
      // A claimed job reads queued until its first stage starts.
      const jobId = await job(m, { status: 'queued', leaseEpoch: 2 });
      await expect(
        line(db, m, jobId, { line: 1, epoch: 1 }),
      ).rejects.toMatchObject(
        refused('A transcript line needs the current fencing token'),
      );

      const stale = await line(db, m, jobId, { line: 1, epoch: 2 });
      // The lease expires and the job is claimed again with a new token.
      await db.query(
        `UPDATE processing_jobs SET lease_epoch = 3 WHERE id = $1`,
        [jobId],
      );
      await expect(seal(db, jobId, 1)).rejects.toMatchObject(
        refused(
          'Only lines of the current claim or a rerun copy can be sealed',
        ),
      );

      // The new claim discards the unsealed staging line and writes its own.
      await db.query(`DELETE FROM transcript_segments WHERE id = $1`, [stale]);
      await line(db, m, jobId, { line: 1, epoch: 3 });
      await seal(db, jobId, 1);

      // A line without a fencing token or a rerun source can never be sealed.
      const legacy = await job(m);
      await line(db, m, legacy, { line: 1, epoch: null, media: false });
      await expect(seal(db, legacy, 1)).rejects.toMatchObject(
        refused(
          'Only lines of the current claim or a rerun copy can be sealed',
        ),
      );
    });

    it('checks the line count, timeline order and suppressed lines at the seal', async () => {
      const m = await meeting();
      const counted = await job(m);
      await line(db, m, counted, { line: 1 });
      await line(db, m, counted, { line: 3 }); // a withheld line leaves a gap
      await expect(seal(db, counted, 3)).rejects.toMatchObject(
        refused('The sealed line count must match the stored lines'),
      );
      await seal(db, counted, 2);

      const disordered = await job(m);
      await line(db, m, disordered, { line: 1, startMs: 5000 });
      await line(db, m, disordered, { line: 2, startMs: 4000 });
      await expect(seal(db, disordered, 2)).rejects.toMatchObject(
        refused('Transcript lines must be numbered in timeline order'),
      );

      const dangling = await job(m);
      await line(db, m, dangling, { line: 1 });
      await line(db, m, dangling, {
        line: 2,
        flags: ['repeat'],
        duplicateOf: 7,
      });
      await expect(seal(db, dangling, 2)).rejects.toMatchObject(
        refused('A suppressed line must point to a stored line'),
      );

      // An empty transcript is a valid, explicit result.
      await seal(db, await job(m), 0);
    });

    it('constrains every line to its job, session and provenance', async () => {
      const m = await meeting();
      const jobId = await job(m);
      await line(db, m, jobId, { line: 1 });
      await expect(line(db, m, jobId, { line: 1 })).rejects.toMatchObject({
        code: '23505',
        constraint: 'transcript_segments_job_line_key',
      });

      // A session of another meeting is not an input of this job.
      const other = await meeting();
      await expect(
        line(db, m, jobId, { line: 2, sessionId: other.sessionId }),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'transcript_segments_job_session_fk',
      });

      const cases: [Line, string][] = [
        [{ line: 0 }, 'transcript_segments_line_valid'],
        [{ line: 3, media: false }, 'transcript_segments_provenance_valid'],
        [{ line: 4, flags: ['laughter'] }, 'transcript_segments_flags_valid'],
        [
          { line: 5, flags: ['overlap'], duplicateOf: 1 },
          'transcript_segments_duplicate_valid',
        ],
        [
          { line: 6, flags: ['echo'], duplicateOf: 6 },
          'transcript_segments_duplicate_valid',
        ],
        [
          { line: 7, startMs: 100, endMs: 100 },
          'transcript_segments_timing_valid',
        ],
      ];
      for (const [values, constraint] of cases)
        await expect(line(db, m, jobId, values)).rejects.toMatchObject(
          checkFailed(constraint),
        );
    });

    it('keeps summary evidence inside the sealed transcript of the same job', async () => {
      const m = await meeting();
      const unsealed = await job(m);
      await expect(summary(unsealed)).rejects.toMatchObject(
        refused('A summary needs a sealed transcript'),
      );

      const { jobId, kept, echo } = await sealedJob(m);
      await expect(summary(jobId, { epoch: 2 })).rejects.toMatchObject(
        refused('A summary needs the current fencing token'),
      );
      await summary(jobId);
      await entry(jobId, 'topic', 1, 'Synthetic topic', 'Synthetic detail');
      await entry(jobId, 'next_step', 1, null, 'Synthetic next step');
      await expect(
        entry(jobId, 'topic', 2, null, 'No title'),
      ).rejects.toMatchObject(checkFailed('summary_entries_text_valid'));
      await expect(
        entry(jobId, 'next_step', 2, 'Title', 'Text'),
      ).rejects.toMatchObject(checkFailed('summary_entries_text_valid'));

      // Evidence from another job, even of the same meeting, is refused.
      const elsewhere = (await sealedJob(m)).kept;
      await expect(
        evidence(jobId, 'topic', 1, elsewhere),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'summary_evidence_job_segment_fk',
      });
      await expect(evidence(jobId, 'topic', 1, echo)).rejects.toMatchObject(
        refused('Evidence cannot cite a suppressed duplicate line'),
      );
      await evidence(jobId, 'topic', 1, kept);
      await expect(sealSummary(jobId)).rejects.toMatchObject(
        refused('Every summary entry cites at least one transcript line'),
      );
      await evidence(jobId, 'next_step', 1, kept);
      await sealSummary(jobId);

      await expect(
        entry(jobId, 'topic', 2, 'Late topic', ''),
      ).rejects.toMatchObject(refused('A sealed summary is fixed'));
      await expect(
        db.query(
          `DELETE FROM summary_evidence WHERE job_id = $1 AND kind = 'topic'`,
          [jobId],
        ),
      ).rejects.toMatchObject(refused('A sealed summary is fixed'));
      await expect(
        db.query(
          `UPDATE meeting_summaries SET overview = 'Changed' WHERE job_id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject(refused('A sealed summary is fixed'));
      await expect(
        db.query(`DELETE FROM meeting_summaries WHERE job_id = $1`, [jobId]),
      ).rejects.toMatchObject(refused('A sealed summary is fixed'));
      // A line of a sealed transcript cannot be removed, cited or not.
      await expect(
        db.query(`DELETE FROM transcript_segments WHERE id = $1`, [kept]),
      ).rejects.toMatchObject({ code: '23000' });

      // An explicit empty summary: no entries, sealed.
      const empty = (await sealedJob(m)).jobId;
      await summary(empty);
      await sealSummary(empty);
    });

    it('keeps an Arabic and an English summary of one job apart (ADR 041)', async () => {
      const m = await meeting();
      const { jobId, kept } = await sealedJob(m);
      await summary(jobId, { language: 'ar' });
      await expect(
        summary(jobId, { language: 'en', main: true }),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'meeting_summaries_one_main_idx',
      });
      await summary(jobId, { language: 'en', main: false });
      await expect(
        summary(jobId, { language: 'en', main: false }),
      ).rejects.toMatchObject({ code: '23505' });
      await expect(
        summary(jobId, { language: 'fr', main: false }),
      ).rejects.toMatchObject(checkFailed('meeting_summaries_language_valid'));

      // The same place in both languages, but only the Arabic one has evidence.
      await entry(jobId, 'topic', 1, 'موضوع', 'تفاصيل', 'ar');
      await entry(jobId, 'topic', 1, 'Topic', 'Detail', 'en');
      await evidence(jobId, 'topic', 1, kept, 'ar');
      await expect(sealSummary(jobId)).rejects.toMatchObject(
        refused('Every summary entry cites at least one transcript line'),
      );

      // Sealing one language fixes that one only.
      await db.query(
        `UPDATE meeting_summaries SET sealed_at = now() WHERE job_id = $1 AND language_tag = 'ar'`,
        [jobId],
      );
      await expect(
        entry(jobId, 'topic', 2, 'متأخر', '', 'ar'),
      ).rejects.toMatchObject(refused('A sealed summary is fixed'));
      await evidence(jobId, 'topic', 1, kept, 'en');
      await db.query(
        `UPDATE meeting_summaries SET sealed_at = now() WHERE job_id = $1 AND language_tag = 'en'`,
        [jobId],
      );
    });

    it('replaces an unsealed summary and refuses inconsistent provenance', async () => {
      const m = await meeting();
      const { jobId, kept } = await sealedJob(m);
      await expect(
        db.query(
          `INSERT INTO meeting_summaries (job_id, overview, language_tag, published_epoch, source_job_id)
         VALUES ($1, 'x', 'en', NULL, NULL)`,
          [jobId],
        ),
      ).rejects.toMatchObject(
        checkFailed('meeting_summaries_provenance_valid'),
      );
      await expect(
        db.query(
          `INSERT INTO meeting_summaries (job_id, overview, language_tag, published_epoch, sealed_at)
         VALUES ($1, 'x', 'en', 1, now())`,
          [jobId],
        ),
      ).rejects.toMatchObject(
        refused('A summary is sealed after its entries are written'),
      );

      // A staging summary can be withdrawn and written again before the seal.
      await summary(jobId);
      await entry(jobId, 'topic', 1, 'Draft topic', '');
      await evidence(jobId, 'topic', 1, kept);
      await db.query(`DELETE FROM summary_evidence WHERE job_id = $1`, [jobId]);
      await db.query(`DELETE FROM summary_entries WHERE job_id = $1`, [jobId]);
      await db.query(`DELETE FROM meeting_summaries WHERE job_id = $1`, [
        jobId,
      ]);
      await summary(jobId);
      await expect(
        db.query(
          `UPDATE meeting_summaries SET published_epoch = 2 WHERE job_id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject(refused('A summary keeps its job and source'));
    });

    it('copies sealed results into a rerun unchanged and leaves the earlier job alone', async () => {
      const m = await meeting();
      const earlier = await sealedJob(m);
      await summary(earlier.jobId);
      await entry(earlier.jobId, 'topic', 1, 'Synthetic topic', '');
      await evidence(earlier.jobId, 'topic', 1, earlier.kept);
      await sealSummary(earlier.jobId);

      const rerun = await job(m, {
        status: 'queued',
        previousJobId: earlier.jobId,
      });
      // A line is a worker's or a copy, never both.
      await expect(
        line(db, m, rerun, {
          line: 1,
          flags: ['overlap'],
          epoch: 1,
          sourceId: earlier.kept,
        }),
      ).rejects.toMatchObject(
        checkFailed('transcript_segments_provenance_valid'),
      );
      // A copy must repeat its source exactly.
      await expect(
        line(db, m, rerun, {
          line: 1,
          flags: ['overlap'],
          epoch: null,
          sourceId: earlier.kept,
          text: 'Altered',
        }),
      ).rejects.toMatchObject(
        refused(
          'A rerun copies a sealed line of the job it replaced unchanged',
        ),
      );
      // A line of a job other than the replaced one is not a valid source.
      const unrelated = await sealedJob(await meeting());
      await expect(
        line(db, m, rerun, {
          line: 1,
          flags: ['overlap'],
          epoch: null,
          sourceId: unrelated.kept,
        }),
      ).rejects.toMatchObject(
        refused(
          'A rerun copies a sealed line of the job it replaced unchanged',
        ),
      );

      const copiedKept = await line(db, m, rerun, {
        line: 1,
        flags: ['overlap'],
        epoch: null,
        sourceId: earlier.kept,
      });
      await line(db, m, rerun, {
        line: 2,
        flags: ['echo'],
        duplicateOf: 1,
        epoch: null,
        sourceId: earlier.echo,
      });
      await seal(db, rerun, 2);

      await expect(
        db.query(
          `INSERT INTO meeting_summaries (job_id, overview, language_tag, source_job_id)
         VALUES ($1, 'Different overview', 'en', $2)`,
          [rerun, earlier.jobId],
        ),
      ).rejects.toMatchObject(
        refused('A rerun copies the sealed summary of the job it replaced'),
      );
      await summary(rerun, { epoch: null, sourceJobId: earlier.jobId });
      await entry(rerun, 'topic', 1, 'Synthetic topic', '');
      // The copy cites its own job's lines, never the earlier job's.
      await expect(
        evidence(rerun, 'topic', 1, earlier.kept),
      ).rejects.toMatchObject({ code: '23503' });
      await evidence(rerun, 'topic', 1, copiedKept);
      await sealSummary(rerun);

      const { rows } = await db.query(
        `SELECT job_id, count(*)::int AS lines FROM transcript_segments
       WHERE job_id = ANY($1) GROUP BY job_id ORDER BY job_id`,
        [[earlier.jobId, rerun]],
      );
      expect(rows).toEqual(
        [
          { job_id: earlier.jobId, lines: 2 },
          { job_id: rerun, lines: 2 },
        ].sort((a, b) => a.job_id.localeCompare(b.job_id)),
      );
    });

    it('serializes a seal with a line written in another transaction', async () => {
      const m = await meeting();
      const writer = await connect();
      const sealer = await connect();
      const monitor = await connect();
      const waitingForLock = () => lockWaiter(monitor);
      try {
        // A line in flight: the seal waits, then counts the committed line.
        const first = await job(m);
        await writer.query('BEGIN');
        await line(writer, m, first, { line: 1 });
        const sealing = seal(sealer, first, 0).then(
          () => 'sealed',
          (error: { message: string }) => error.message,
        );
        await waitingForLock();
        await writer.query('COMMIT');
        expect(await sealing).toContain(
          'The sealed line count must match the stored lines',
        );

        // A seal in flight: the writer waits, then sees the seal.
        const second = await job(m);
        await sealer.query('BEGIN');
        await seal(sealer, second, 0);
        const writing = line(writer, m, second, { line: 1 }).then(
          () => 'written',
          (error: { message: string }) => error.message,
        );
        await waitingForLock();
        await sealer.query('COMMIT');
        expect(await writing).toContain('A sealed transcript is fixed');
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined);
        await sealer.query('ROLLBACK').catch(() => undefined);
        await Promise.all([writer.end(), sealer.end(), monitor.end()]);
      }
    });

    /**
     * The statements of a consent withdrawal, in the lock order of
     * `recordConsent` (meetings/store.ts): the meeting FOR SHARE, the participant
     * FOR UPDATE, the event, the consent state, then every open or finalized
     * session quarantined. The caller begins and commits the transaction.
     */
    async function withdrawIn(client: Client, m: Meeting) {
      await client.query(`SELECT 1 FROM meetings WHERE id = $1 FOR SHARE`, [
        m.meetingId,
      ]);
      await client.query(
        `SELECT 1 FROM participants WHERE id = $1 FOR UPDATE`,
        [m.participantId],
      );
      await client.query(
        `INSERT INTO consent_records (participant_id, event_number, decision, notice_version)
       VALUES ($1, 2, 'withdrawn', 'results-fixture')`,
        [m.participantId],
      );
      await client.query(
        `UPDATE participants SET consent_state = 'withdrawn', consent_event_number = 2 WHERE id = $1`,
        [m.participantId],
      );
      await client.query(
        `UPDATE recording_sessions SET status = 'quarantined'
       WHERE participant_id = $1 AND status IN ('open', 'finalized')`,
        [m.participantId],
      );
    }

    async function withdraw(m: Meeting) {
      await db.query('BEGIN');
      await withdrawIn(db, m);
      await db.query('COMMIT');
    }

    it('R10: refuses a chain or a cycle of suppressed lines at the seal', async () => {
      const m = await meeting();
      const chain = await job(m);
      await line(db, m, chain, { line: 1, flags: ['overlap'] });
      await line(db, m, chain, { line: 2, flags: ['echo'], duplicateOf: 1 });
      await line(db, m, chain, { line: 3, flags: ['repeat'], duplicateOf: 2 });
      await expect(seal(db, chain, 3)).rejects.toMatchObject(
        refused(
          'A suppressed line must point to a line that is not suppressed',
        ),
      );

      const cycle = await job(m);
      await line(db, m, cycle, { line: 1, flags: ['echo'], duplicateOf: 2 });
      await line(db, m, cycle, { line: 2, flags: ['repeat'], duplicateOf: 1 });
      await expect(seal(db, cycle, 2)).rejects.toMatchObject(
        refused(
          'A suppressed line must point to a line that is not suppressed',
        ),
      );

      // Two duplicates of one canonical line are fine.
      const fan = await job(m);
      await line(db, m, fan, { line: 1 });
      await line(db, m, fan, { line: 2, flags: ['echo'], duplicateOf: 1 });
      await line(db, m, fan, { line: 3, flags: ['repeat'], duplicateOf: 1 });
      await seal(db, fan, 3);
    });

    it('R11: refuses a suppressed line as extracted-item evidence', async () => {
      const m = await meeting();
      const { jobId, kept, echo } = await sealedJob(m);
      const itemId = randomUUID();
      await db.query(
        `INSERT INTO extracted_items (id, job_id, type_key, title, details, original, warnings)
       VALUES ($1, $2, 'decision', 'Synthetic item', '{}', $3, '{}')`,
        [
          itemId,
          jobId,
          { title: 'Synthetic item', details: {}, evidenceSegmentIds: [] },
        ],
      );
      const cite = (segmentId: string) =>
        db.query(
          `INSERT INTO item_evidence (item_id, job_id, segment_id) VALUES ($1, $2, $3)`,
          [itemId, jobId, segmentId],
        );
      await expect(cite(echo)).rejects.toMatchObject(
        refused('Evidence cannot cite a suppressed duplicate line'),
      );
      await cite(kept);
      await expect(
        db.query(
          `UPDATE item_evidence SET segment_id = $2 WHERE item_id = $1`,
          [itemId, echo],
        ),
      ).rejects.toMatchObject(
        refused('Evidence cannot cite a suppressed duplicate line'),
      );
    });

    it('R12: refuses a new line after a withdrawal made in the meeting or a quarantine and keeps earlier lines and rerun copies', async () => {
      const m = await meeting();
      const earlier = await sealedJob(m);
      // A job stores one line while consent stands. A meeting has one active
      // job at a time and the rerun below is that job, so this one is created
      // finished: the line rules do not depend on the job's status.
      const running = await job(m);
      const before = await line(db, m, running, { line: 1 });

      await withdraw(m);

      // No worker line is accepted once the withdrawal has committed.
      await expect(line(db, m, running, { line: 2 })).rejects.toMatchObject(
        refused('A transcript line needs an unquarantined session'),
      );
      // The earlier line stays and can still be sealed and corrected (D5).
      await seal(db, running, 1);
      await db.query(
        `UPDATE transcript_segments SET text = 'Corrected', revision = 2 WHERE id = $1`,
        [before],
      );

      // A rerun copies lines sealed before the withdrawal, but derives no new one.
      const rerun = await job(m, {
        status: 'queued',
        previousJobId: earlier.jobId,
      });
      await line(db, m, rerun, {
        line: 1,
        flags: ['overlap'],
        epoch: null,
        sourceId: earlier.kept,
      });
      await line(db, m, rerun, {
        line: 2,
        flags: ['echo'],
        duplicateOf: 1,
        epoch: null,
        sourceId: earlier.echo,
      });
      await expect(line(db, m, rerun, { line: 3 })).rejects.toMatchObject(
        refused('needs an unquarantined session'),
      );
      await seal(db, rerun, 2);

      // A quarantined session is refused even while consent still reads granted.
      const other = await meeting();
      const quarantinedJob = await job(other, { status: 'queued' });
      await db.query(
        `UPDATE recording_sessions SET status = 'quarantined' WHERE id = $1`,
        [other.sessionId],
      );
      await expect(
        line(db, other, quarantinedJob, { line: 1 }),
      ).rejects.toMatchObject(refused('an unquarantined session'));
    });

    it('R12 as amended by ADR 037: keeps deriving lines from audio recorded before a Settings withdrawal', async () => {
      const m = await meeting();
      const running = await job(m);
      await line(db, m, running, { line: 1 });
      // A Settings withdrawal writes the meeting record as the account and
      // quarantines nothing (migration 0015).
      await db.query(
        `INSERT INTO consent_records (participant_id, event_number, decision, notice_version, source)
       VALUES ($1, 2, 'withdrawn', 'results-fixture', 'account')`,
        [m.participantId],
      );
      await db.query(
        `UPDATE participants SET consent_state = 'withdrawn', consent_event_number = 2 WHERE id = $1`,
        [m.participantId],
      );
      await line(db, m, running, { line: 2 });
      await seal(db, running, 2);
      const { rows } = await db.query(
        `SELECT count(*)::int AS lines FROM transcript_segments WHERE job_id = $1`,
        [running],
      );
      expect(rows).toEqual([{ lines: 2 }]);
      // A quarantine still refuses, whatever the consent reads.
      const other = await meeting();
      const quarantinedJob = await job(other, { status: 'queued' });
      await db.query(
        `UPDATE recording_sessions SET status = 'quarantined' WHERE id = $1`,
        [other.sessionId],
      );
      await expect(
        line(db, other, quarantinedJob, { line: 1 }),
      ).rejects.toMatchObject(refused('an unquarantined session'));
    });

    it('R12: serializes a withdrawal with a line written in another transaction, without a deadlock', async () => {
      const writer = await connect();
      const withdrawer = await connect();
      const monitor = await connect();
      for (const client of [writer, withdrawer])
        await client.query(`SET lock_timeout = '5s'`);
      // A publishing route locks the job row FOR UPDATE before it writes lines.
      const lockJob = (client: Client, jobId: string) =>
        client.query(`SELECT 1 FROM processing_jobs WHERE id = $1 FOR UPDATE`, [
          jobId,
        ]);
      try {
        // A line in flight: the withdrawal waits, and the line stays.
        const first = await meeting();
        const firstJob = await job(first, { status: 'queued' });
        await writer.query('BEGIN');
        await lockJob(writer, firstJob);
        await line(writer, first, firstJob, { line: 1 });
        await withdrawer.query('BEGIN');
        const withdrawing = withdrawIn(withdrawer, first).then(
          () => 'withdrawn',
          (error: { message: string }) => error.message,
        );
        await lockWaiter(monitor);
        await writer.query('COMMIT');
        expect(await withdrawing).toBe('withdrawn');
        await withdrawer.query('COMMIT');
        const { rows } = await db.query(
          `SELECT count(*)::int AS lines FROM transcript_segments WHERE job_id = $1`,
          [firstJob],
        );
        expect(rows).toEqual([{ lines: 1 }]);

        // A withdrawal in flight: the line waits, then is refused.
        const second = await meeting();
        const secondJob = await job(second, { status: 'queued' });
        await withdrawer.query('BEGIN');
        await withdrawIn(withdrawer, second);
        await writer.query('BEGIN');
        await lockJob(writer, secondJob);
        const writing = line(writer, second, secondJob, { line: 1 }).then(
          () => 'written',
          (error: { message: string }) => error.message,
        );
        await lockWaiter(monitor);
        await withdrawer.query('COMMIT');
        expect(await writing).toContain('needs an unquarantined session');
        await writer.query('ROLLBACK');
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined);
        await withdrawer.query('ROLLBACK').catch(() => undefined);
        await Promise.all([writer.end(), withdrawer.end(), monitor.end()]);
      }
    });

    // Migration 0012 (ADR 035, Tasks 3.15 and 3.17).

    /** Writes one item as a worker publishes it and returns its ID. */
    async function publishItem(
      client: Client,
      jobId: string,
      values: {
        position: number;
        epoch?: number;
        type?: string;
        duplicateOf?: string | null;
      },
    ) {
      const id = randomUUID();
      await client.query(
        `INSERT INTO extracted_items (id, job_id, type_key, title, details, original, warnings, position, published_epoch, duplicate_of_task_id)
       VALUES ($1, $2, $3, 'Synthetic item', '{}', $4, '{}', $5, $6, $7)`,
        [
          id,
          jobId,
          values.type ?? 'task',
          { title: 'Synthetic item', details: {}, evidenceSegmentIds: [] },
          values.position,
          values.epoch ?? 1,
          values.duplicateOf ?? null,
        ],
      );
      return id;
    }

    const sealItems = (client: Client, jobId: string) =>
      client.query(
        `UPDATE processing_jobs SET items_sealed_at = now() WHERE id = $1`,
        [jobId],
      );

    async function projectOf(m: Meeting) {
      const { rows } = await db.query<{ project_id: string }>(
        `SELECT project_id FROM meetings WHERE id = $1`,
        [m.meetingId],
      );
      return rows[0]!.project_id;
    }

    async function openTask(projectId: string) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO tasks (id, project_id, title) VALUES ($1, $2, 'Existing task')`,
        [id, projectId],
      );
      return id;
    }

    it('copies only a sealed pending item of the replaced job, once and unchanged (migration 0027)', async () => {
      const m = await meeting();
      const earlier = await sealedJob(m);
      const pending = await publishItem(db, earlier.jobId, { position: 1 });
      const decided = await publishItem(db, earlier.jobId, { position: 2 });
      const rerun = await job(m, {
        leaseEpoch: 0,
        previousJobId: earlier.jobId,
      });
      const copy = (
        source: string,
        values: { position?: number; title?: string; status?: string } = {},
      ) =>
        db.query(
          `INSERT INTO extracted_items (job_id, type_key, title, details, original, warnings, position, source_item_id, review_status)
         VALUES ($1, 'task', $2, '{}', $3, '{}', $4, $5, $6)`,
          [
            rerun,
            values.title ?? 'Synthetic item',
            { title: 'Synthetic item', details: {}, evidenceSegmentIds: [] },
            values.position ?? 1,
            source,
            values.status ?? 'pending',
          ],
        );
      const unchanged = refused(
        'A rerun copies a sealed pending item of the job it replaced unchanged',
      );
      await expect(copy(pending)).rejects.toMatchObject(
        refused('Items need a sealed transcript'),
      );
      await line(db, m, rerun, {
        line: 1,
        epoch: null,
        flags: ['overlap'],
        sourceId: earlier.kept,
      });
      await seal(db, rerun, 1);
      // The source is still staging.
      await expect(copy(pending)).rejects.toMatchObject(unchanged);
      await sealItems(db, earlier.jobId);
      await db.query(
        `UPDATE extracted_items SET review_status = 'rejected', revision = 2 WHERE id = $1`,
        [decided],
      );
      await expect(copy(decided, { position: 2 })).rejects.toMatchObject(
        unchanged,
      );
      await expect(copy(pending, { title: 'Other' })).rejects.toMatchObject(
        unchanged,
      );
      await expect(copy(pending, { position: 3 })).rejects.toMatchObject(
        unchanged,
      );
      await expect(copy(pending, { status: 'approved' })).rejects.toMatchObject(
        refused('A published item starts pending at revision 1'),
      );
      const other = await sealedJob(await meeting());
      const foreign = await publishItem(db, other.jobId, { position: 1 });
      await sealItems(db, other.jobId);
      await expect(copy(foreign)).rejects.toMatchObject(unchanged);

      await copy(pending);
      await sealItems(db, rerun);
      // The earlier copy is not decided any more; the new one is, once sealed.
      const reject = `UPDATE extracted_items SET review_status = 'rejected', revision = 2 WHERE `;
      await expect(
        db.query(`${reject} id = $1`, [pending]),
      ).rejects.toMatchObject(
        refused('An item carried to a rerun is reviewed there'),
      );
      const { rowCount } = await db.query(`${reject} source_item_id = $1`, [
        pending,
      ]);
      expect(rowCount).toBe(1);
    });

    it('E2: publishes items only for the current claim over a sealed transcript', async () => {
      const m = await meeting();
      const unsealed = await job(m);
      await expect(
        publishItem(db, unsealed, { position: 1 }),
      ).rejects.toMatchObject(refused('Items need a sealed transcript'));

      const { jobId } = await sealedJob(m);
      await db.query(
        `UPDATE processing_jobs SET lease_epoch = 2 WHERE id = $1`,
        [jobId],
      );
      await expect(
        publishItem(db, jobId, { position: 1, epoch: 1 }),
      ).rejects.toMatchObject(
        refused('An item needs the current fencing token'),
      );
      await expect(
        db.query(
          `INSERT INTO extracted_items (job_id, type_key, title, details, original, warnings, position, published_epoch, review_status)
           VALUES ($1, 'task', 'x', '{}', '{}', '{}', 1, 2, 'approved')`,
          [jobId],
        ),
      ).rejects.toMatchObject(
        refused('A published item starts pending at revision 1'),
      );
      await publishItem(db, jobId, { position: 1, epoch: 2 });
      await expect(
        publishItem(db, jobId, { position: 1, epoch: 2 }),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'extracted_items_job_position_key',
      });
      await expect(
        db.query(
          `INSERT INTO extracted_items (job_id, type_key, title, details, original, warnings, position)
           VALUES ($1, 'task', 'x', '{}', '{}', '{}', 2)`,
          [jobId],
        ),
      ).rejects.toMatchObject(checkFailed('extracted_items_publication_valid'));
    });

    it('E3: replaces staging items, hides them from review and fixes them after the seal', async () => {
      const m = await meeting();
      const { jobId, kept } = await sealedJob(m);
      const first = await publishItem(db, jobId, { position: 1 });
      await db.query(
        `INSERT INTO item_evidence (item_id, job_id, segment_id) VALUES ($1, $2, $3)`,
        [first, jobId, kept],
      );
      await expect(
        db.query(
          `UPDATE extracted_items SET title = 'Edited', revision = 2 WHERE id = $1`,
          [first],
        ),
      ).rejects.toMatchObject(
        refused("An item is reviewed only after its job's items are sealed"),
      );

      // A retry replaces the list whole.
      await db.query(`DELETE FROM item_evidence WHERE item_id = $1`, [first]);
      await db.query(`DELETE FROM extracted_items WHERE id = $1`, [first]);
      const second = await publishItem(db, jobId, { position: 1 });
      await sealItems(db, jobId);

      await expect(
        db.query(`DELETE FROM extracted_items WHERE id = $1`, [second]),
      ).rejects.toMatchObject(refused('Sealed items are fixed'));
      await expect(
        publishItem(db, jobId, { position: 2 }),
      ).rejects.toMatchObject(refused('Sealed items are fixed'));
      await expect(
        db.query(`UPDATE extracted_items SET position = 3 WHERE id = $1`, [
          second,
        ]),
      ).rejects.toMatchObject(
        refused('An item keeps its job, place, token and duplicate link'),
      );
      await expect(
        db.query(
          `UPDATE extracted_items SET suggested_task_status = 'done' WHERE id = $1`,
          [second],
        ),
      ).rejects.toMatchObject(refused('An item keeps its status suggestion'));
      await db.query(
        `UPDATE extracted_items SET title = 'Edited', revision = 2 WHERE id = $1`,
        [second],
      );
      await expect(
        db.query(
          `UPDATE processing_jobs SET items_sealed_at = NULL WHERE id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject(refused('Sealed items stay sealed'));
    });

    it('E3: seals items only after the transcript and only from the current claim', async () => {
      const m = await meeting();
      const unsealed = await job(m);
      await expect(sealItems(db, unsealed)).rejects.toMatchObject(
        refused('Items are sealed after the transcript'),
      );

      const { jobId } = await sealedJob(m);
      await publishItem(db, jobId, { position: 1 });
      await db.query(
        `UPDATE processing_jobs SET lease_epoch = 2 WHERE id = $1`,
        [jobId],
      );
      await expect(sealItems(db, jobId)).rejects.toMatchObject(
        refused('Only items of the current claim can be sealed'),
      );
      await db.query(`DELETE FROM extracted_items WHERE job_id = $1`, [jobId]);
      await publishItem(db, jobId, { position: 1, epoch: 2 });
      await sealItems(db, jobId);
    });

    it('E5 and E6: links a task item only to a task of its own project', async () => {
      const m = await meeting();
      const other = await meeting();
      const { jobId } = await sealedJob(m);
      const own = await openTask(await projectOf(m));
      const foreign = await openTask(await projectOf(other));

      await expect(
        publishItem(db, jobId, { position: 1, duplicateOf: foreign }),
      ).rejects.toMatchObject(
        refused('A duplicate link names a task of the same project'),
      );
      await expect(
        publishItem(db, jobId, {
          position: 1,
          type: 'decision',
          duplicateOf: own,
        }),
      ).rejects.toMatchObject(checkFailed('extracted_items_duplicate_valid'));
      const linked = await publishItem(db, jobId, {
        position: 1,
        duplicateOf: own,
      });
      await sealItems(db, jobId);
      await expect(
        db.query(
          `UPDATE extracted_items SET duplicate_of_task_id = NULL WHERE id = $1`,
          [linked],
        ),
      ).rejects.toMatchObject(
        refused('An item keeps its job, place, token and duplicate link'),
      );
    });

    it('E7: lists only approved task items of the same project as task sources, append-only', async () => {
      const m = await meeting();
      const other = await meeting();
      const { jobId } = await sealedJob(m);
      const task = await openTask(await projectOf(m));
      const foreignTask = await openTask(await projectOf(other));
      const item = await publishItem(db, jobId, {
        position: 1,
        duplicateOf: task,
      });
      const decision = await publishItem(db, jobId, {
        position: 2,
        type: 'decision',
      });
      await sealItems(db, jobId);
      const link = (taskId: string, itemId: string) =>
        db.query(
          `INSERT INTO task_source_items (task_id, item_id) VALUES ($1, $2)`,
          [taskId, itemId],
        );

      await expect(link(task, item)).rejects.toMatchObject(
        refused('A task source is an approved task item of the same project'),
      );
      await db.query(
        `UPDATE extracted_items SET review_status = 'approved', revision = 2 WHERE id IN ($1, $2)`,
        [item, decision],
      );
      await expect(link(task, decision)).rejects.toMatchObject(
        refused('A task source is an approved task item of the same project'),
      );
      await expect(link(foreignTask, item)).rejects.toMatchObject(
        refused('A task source is an approved task item of the same project'),
      );
      await link(task, item);
      await expect(link(task, item)).rejects.toMatchObject({
        code: '23505',
      });
      await expect(
        db.query(`DELETE FROM task_source_items WHERE item_id = $1`, [item]),
      ).rejects.toMatchObject(
        refused('A task source is never changed or removed'),
      );
    });
  },
);
