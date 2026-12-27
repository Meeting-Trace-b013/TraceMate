import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../src/main/recorder/chunk-store';
import {
  migrateRecordingDatabase,
  recordingSchemaVersion,
} from '../src/main/recorder/recording-database';
import {
  createUploadJournal,
  type UploadScope,
} from '../src/main/upload/upload-journal';
import { meetingId, otherUserId, participantId, userId } from './fakes/api';
import { readFile } from 'node:fs/promises';

const origin = 'https://api.example';
const scope: UploadScope = {
  apiOrigin: origin,
  accountId: userId,
  meetingId,
  participantId,
};
const hash = (n: number) => String(n).padStart(64, '0');
const session = (id: string, openedAt: string) =>
  `INSERT INTO recording_sessions
     (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms, started_at, clock_uncertainty_ms)
   VALUES ('${id}', '${origin}', '${userId}', '${meetingId}', '${participantId}', '${openedAt}', 10000, '${openedAt}', 50)`;
const chunk = (
  id: string,
  sequence: number,
  file: string,
  upload = 'pending',
  state = 'available',
) =>
  `INSERT INTO recording_chunks VALUES ('${id}', ${sequence}, ${sequence * 1000}, 1000, 16000,
     '2026-12-10T10:00:00Z', '2026-12-10T10:00:00Z', '${file}', 100, '${hash(sequence)}', '${state}', '${upload}')`;
const a = 'aaaaaaaa-0000-4000-8000-00000000000a';
const b = 'bbbbbbbb-0000-4000-8000-00000000000b';

const dropV13 = `
  DROP TABLE silent_attendances;`;
const dropV12 = `${dropV13}
  DROP TABLE recording_original_starts;`;
const dropV11 = `${dropV12}
  DROP TABLE held_chunks;`;
const dropV10 = `${dropV11}
  DROP TABLE local_removals;`;
const dropV9 = `${dropV10}
  DROP TABLE privacy_holds;`;
const dropV8 = `${dropV9}
  DROP TABLE consent_withdrawals;
  ALTER TABLE recording_sessions DROP COLUMN consent_id;`;
const dropV7 = `${dropV8}
  DROP TABLE recording_clock_samples;
  ALTER TABLE recording_sessions DROP COLUMN clock_source;`;
const dropV5 = `${dropV7}
  DROP TABLE upload_manifests; DROP TABLE upload_chunks; DROP TABLE upload_sessions;
  DROP TABLE upload_holds; DROP TABLE upload_grants;
  ALTER TABLE recording_sessions DROP COLUMN mute_mode;`;

describe('schema v5 migration', () => {
  it('upgrades v4 in place, keeping every row and upload_state', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`${dropV5} PRAGMA user_version = 4;`);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac', 'pending'));
    db.exec(chunk(a, 1, 'x/1.flac', 'uploaded'));
    db.exec(chunk(a, 2, 'x/2.flac', 'pending', 'corrupt'));
    const before = db
      .prepare('SELECT * FROM recording_chunks ORDER BY sequence')
      .all();
    const sessions = db.prepare('SELECT * FROM recording_sessions').all();

    migrateRecordingDatabase(db);

    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    expect(
      db.prepare('SELECT * FROM recording_chunks ORDER BY sequence').all(),
    ).toEqual(before);
    expect(db.prepare('SELECT * FROM recording_sessions').all()).toEqual(
      sessions.map((row) => ({
        ...row,
        mute_mode: null,
        clock_source: null,
        consent_id: null,
      })),
    );
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    for (const table of [
      'upload_grants',
      'upload_holds',
      'upload_sessions',
      'upload_chunks',
    ])
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
        n: 0,
      });
  });

  it('upgrades the Task 2.10 v1 fixture through every version and keeps legacy uploaded rows', async () => {
    using db = new DatabaseSync(':memory:');
    db.exec(
      await readFile(
        new URL('./fakes/recording-journal-v1.sql', import.meta.url),
        'utf8',
      ),
    );
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac', 'uploaded'));
    db.exec(chunk(a, 1, 'x/1.flac', 'pending'));
    migrateRecordingDatabase(db);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    expect(
      db
        .prepare('SELECT upload_state FROM recording_chunks ORDER BY sequence')
        .all(),
    ).toEqual([{ upload_state: 'uploaded' }, { upload_state: 'pending' }]);

    const journal = createUploadJournal(db, tmpdir());
    expect(journal.enqueue(origin, userId)).toBe(2);
    expect(journal.counts(scope)).toMatchObject({
      saved: 2,
      uploaded: 1,
      waiting: 1,
    });
    expect(journal.head(scope)).toMatchObject({ sequence: 1, apiSequence: 1 });
  });

  it('refuses a database from a newer version', () => {
    using db = new DatabaseSync(':memory:');
    db.exec(`PRAGMA user_version = ${recordingSchemaVersion + 1}`);
    expect(() => migrateRecordingDatabase(db)).toThrow(/Unsupported/u);
  });
});

describe('upload constraints', () => {
  function setup() {
    const db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac'));
    db.exec(chunk(a, 1, 'x/1.flac'));
    return db;
  }
  const row = (sequence: number, state: string, rest: string) =>
    `INSERT INTO upload_chunks (session_id, sequence, api_origin, account_id, participant_id, api_sequence, state, queued_at${rest ? ', ' + rest.split('|')[0] : ''})
     VALUES ('${a}', ${sequence}, '${origin}', '${userId}', '${participantId}', ${sequence}, '${state}', 'now'${rest ? ', ' + rest.split('|')[1] : ''})`;

  it('requires a receipt time for uploaded and a reason for failed', () => {
    using db = setup();
    expect(() => db.exec(row(0, 'uploaded', ''))).toThrow(/CHECK/u);
    expect(() => db.exec(row(0, 'failed', ''))).toThrow(/CHECK/u);
    expect(() => db.exec(row(0, 'queued', "uploaded_at|'t'"))).toThrow(
      /CHECK/u,
    );
    expect(() => db.exec(row(0, 'sent', ''))).toThrow(/CHECK/u);
    db.exec(row(0, 'queued', ''));
    db.exec(row(1, 'uploaded', "uploaded_at|'t'"));
  });

  it('keeps one chunk per API sequence and requires a saved chunk', () => {
    using db = setup();
    db.exec(row(0, 'queued', ''));
    expect(() =>
      db.exec(row(1, 'queued', '').replace("1, 'queued'", "0, 'queued'")),
    ).toThrow(/UNIQUE/u);
    expect(() =>
      db.exec(
        `INSERT INTO upload_chunks (session_id, sequence, api_origin, account_id, participant_id, api_sequence, state, queued_at)
         VALUES ('${a}', 9, '${origin}', '${userId}', '${participantId}', 9, 'queued', 'now')`,
      ),
    ).toThrow(/FOREIGN KEY/u);
  });

  it('pairs the API session ID with its open time and bounds other columns', () => {
    using db = setup();
    const open = (extra: string) =>
      `INSERT INTO upload_sessions (api_origin, account_id, meeting_id, participant_id, consent_id, idempotency_key, anchor_session_id, started_at, clock_uncertainty_ms, mute_mode${extra ? ', api_session_id, opened_at' : ''})
       VALUES ('${origin}', '${userId}', '${meetingId}', '${participantId}', 'c', 'k', '${a}', 't', 50, 'default'${extra})`;
    expect(() => db.exec(open(", 'id', NULL"))).toThrow(/CHECK/u);
    expect(() => db.exec(open('').replace("'default'", "'loud'"))).toThrow(
      /CHECK/u,
    );
    expect(() => db.exec(open('').replace(', 50,', ', -1,'))).toThrow(/CHECK/u);
    db.exec(open(", 'id', 'now'"));
    expect(() => db.exec(open(''))).toThrow(/UNIQUE|PRIMARY/u);
  });

  it('allows only declined or withdrawn holds and mute modes default or strict', () => {
    using db = setup();
    const hold = (decision: string) =>
      `INSERT INTO upload_holds VALUES ('${origin}', '${userId}', '${meetingId}', '${decision}', 'v', 'r', 'zoom', 't')`;
    expect(() => db.exec(hold('granted'))).toThrow(/CHECK/u);
    db.exec(hold('withdrawn'));
    expect(() =>
      db.exec(`UPDATE recording_sessions SET mute_mode = 'quiet'`),
    ).toThrow(/CHECK/u);
  });

  it('has no column for a token, header, raw response, audio or meeting content', () => {
    using db = setup();
    const names = [
      'upload_grants',
      'upload_holds',
      'upload_sessions',
      'upload_chunks',
    ]
      .flatMap((table) =>
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => String(c.name)),
      )
      .join(' ');
    expect(names).not.toMatch(
      /token|header|body|response|audio|bytes|transcript|password|authorization/iu,
    );
  });
});

describe('journal behavior', () => {
  let root: string;
  let db: DatabaseSync;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tracemate-journal5-'));
    db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
  });
  afterEach(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  it('queues chunks in recording order across sessions, once, with contiguous API sequences', () => {
    db.exec(session(b, '2026-12-10T11:00:00Z'));
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(b, 0, 'x/b0.flac'));
    db.exec(chunk(a, 1, 'x/a1.flac'));
    db.exec(chunk(a, 0, 'x/a0.flac'));
    const journal = createUploadJournal(db, root);
    expect(journal.enqueue(origin, userId)).toBe(3);
    expect(journal.enqueue(origin, userId)).toBe(0);
    const rows = db
      .prepare(
        'SELECT session_id, sequence, api_sequence FROM upload_chunks ORDER BY api_sequence',
      )
      .all();
    expect(rows).toEqual([
      { session_id: a, sequence: 0, api_sequence: 0 },
      { session_id: a, sequence: 1, api_sequence: 1 },
      { session_id: b, sequence: 0, api_sequence: 2 },
    ]);
  });

  it('gives missing and corrupt chunks a failed place and leaves staged ones for later', () => {
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac', 'pending', 'missing'));
    db.exec(chunk(a, 1, 'x/1.flac', 'pending', 'corrupt'));
    db.exec(chunk(a, 2, 'x/2.flac', 'pending', 'staged'));
    db.exec(chunk(a, 3, 'x/3.flac'));
    const journal = createUploadJournal(db, root);
    expect(journal.enqueue(origin, userId)).toBe(3);
    expect(
      db
        .prepare(
          'SELECT sequence, state, failed_reason, api_sequence FROM upload_chunks ORDER BY sequence',
        )
        .all(),
    ).toEqual([
      {
        sequence: 0,
        state: 'failed',
        failed_reason: 'file_missing',
        api_sequence: 0,
      },
      {
        sequence: 1,
        state: 'failed',
        failed_reason: 'file_corrupt',
        api_sequence: 1,
      },
      { sequence: 3, state: 'queued', failed_reason: null, api_sequence: 2 },
    ]);
    db.exec(
      `UPDATE recording_chunks SET file_state = 'available' WHERE sequence = 2`,
    );
    expect(journal.enqueue(origin, userId)).toBe(1);
  });

  it('marks a receipt once and keeps the first receipt time', () => {
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac'));
    let tick = 0;
    const journal = createUploadJournal(db, root, () => `t${(tick += 1)}`);
    journal.enqueue(origin, userId);
    const ref = { sessionId: a, sequence: 0 };
    expect(journal.markUploaded(ref, 'first')).toBe(true);
    expect(journal.markUploaded(ref, 'second')).toBe(false);
    expect(
      db.prepare('SELECT uploaded_at, receipt_at FROM upload_chunks').get(),
    ).toEqual({
      uploaded_at: 't2',
      receipt_at: 'first',
    });
    expect(
      db.prepare('SELECT upload_state FROM recording_chunks').get(),
    ).toEqual({ upload_state: 'uploaded' });
  });

  it('reports the latest receipt time as lastUploadedAt (Task 3.8)', () => {
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac'));
    db.exec(chunk(a, 1, 'x/1.flac'));
    const times = [
      '2026-12-10T10:00:00.000Z',
      '2026-12-10T10:00:05.000Z',
      '2026-12-10T10:00:09.000Z',
    ];
    const journal = createUploadJournal(db, root, () => times.shift()!);
    journal.enqueue(origin, userId);
    const id = {
      apiOrigin: origin,
      accountId: userId,
      meetingId,
      participantId,
    };
    expect(journal.counts(id).lastUploadedAt).toBeNull();
    journal.markUploaded({ sessionId: a, sequence: 0 }, null);
    journal.markUploaded({ sessionId: a, sequence: 1 }, null);
    expect(journal.counts(id).lastUploadedAt).toBe('2026-12-10T10:00:09.000Z');
  });

  it('keeps the first withdrawal until the server has that one (FEAT-03)', () => {
    const journal = createUploadJournal(db, root);
    expect(journal.withdrawal(origin, userId)).toBeNull();
    journal.setWithdrawal(origin, userId, {
      requestId: 'w1',
      decidedAt: '2026-12-10T10:00:00.000Z',
      requestedAt: '1',
    });
    // A second withdrawal before the first arrives keeps the first: it
    // closed the windows earlier.
    journal.setWithdrawal(origin, userId, {
      requestId: 'w2',
      decidedAt: null,
      requestedAt: '2',
    });
    expect(journal.withdrawal(origin, userId)).toEqual({
      requestId: 'w1',
      decidedAt: '2026-12-10T10:00:00.000Z',
      requestedAt: '1',
    });
    // Another account and another server are separate.
    expect(journal.withdrawal(origin, otherUserId)).toBeNull();
    expect(journal.withdrawal('https://other.example', userId)).toBeNull();
    journal.clearWithdrawal(origin, userId, 'w2');
    expect(journal.withdrawal(origin, userId)).not.toBeNull();
    journal.clearWithdrawal(origin, userId, 'w1');
    expect(journal.withdrawal(origin, userId)).toBeNull();
  });

  it('keeps a Privacy stop per server, account and meeting until it is cleared (FR-040)', () => {
    const journal = createUploadJournal(
      db,
      root,
      () => '2026-12-22T10:00:00.000Z',
    );
    const meeting = '44444444-4444-4444-8444-444444444444';
    expect(journal.privacyHeld(origin, userId, meeting)).toBe(false);
    journal.setPrivacyHold(origin, userId, meeting);
    journal.setPrivacyHold(origin, userId, meeting);
    expect(journal.privacyHeld(origin, userId, meeting)).toBe(true);
    expect(db.prepare('SELECT * FROM privacy_holds').all()).toEqual([
      {
        api_origin: origin,
        account_id: userId,
        meeting_id: meeting,
        held_at: '2026-12-22T10:00:00.000Z',
      },
    ]);
    // Another account, server or meeting is separate.
    expect(journal.privacyHeld(origin, otherUserId, meeting)).toBe(false);
    expect(journal.privacyHeld('https://other.example', userId, meeting)).toBe(
      false,
    );
    expect(
      journal.privacyHeld(
        origin,
        userId,
        '77777777-7777-4777-8777-777777777777',
      ),
    ).toBe(false);
    journal.clearPrivacyHold(origin, userId, meeting);
    expect(journal.privacyHeld(origin, userId, meeting)).toBe(false);
    // IDs and a time only.
    expect(
      db
        .prepare('PRAGMA table_info(privacy_holds)')
        .all()
        .map((column) => column.name),
    ).toEqual(['api_origin', 'account_id', 'meeting_id', 'held_at']);
  });

  it('opens the API session with the grant its first local session began under', () => {
    const journal = createUploadJournal(db, root);
    // An older session carries no grant: the one remembered for it is used.
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    expect(journal.anchor(scope)).toMatchObject({ id: a, consentId: null });
    journal.recordGrant(scope, 'consent-1', '2026-12-10T10:00:00Z');
    journal.recordGrant(scope, 'consent-2', '2026-12-10T10:01:00Z');
    // The first stays: one API session takes every window (ADR 037).
    expect(journal.grantFor(scope)).toBe('consent-1');
    db.exec(
      `UPDATE recording_sessions SET consent_id = 'grant-a' WHERE id = '${a}'`,
    );
    db.exec(session(b, '2026-12-10T10:05:00Z'));
    db.exec(
      `UPDATE recording_sessions SET consent_id = 'grant-b' WHERE id = '${b}'`,
    );
    expect(journal.anchor(scope)).toMatchObject({
      id: a,
      consentId: 'grant-a',
    });
  });

  it('reads only verified bytes and never leaves the audio directory', async () => {
    const journal = createUploadJournal(db, root);
    const rel = `${'a'.repeat(64)}/${userId}/${a}/000000.flac`;
    await mkdir(join(root, ...rel.split('/').slice(0, -1)), {
      recursive: true,
    });
    const bytes = Buffer.from('flac-bytes');
    await writeFile(join(root, ...rel.split('/')), bytes);
    const base = {
      relativePath: rel,
      byteLength: bytes.length,
      sha256: sha256(bytes),
    };
    expect(await journal.readVerified(base)).toEqual({ ok: true, bytes });
    expect(await journal.readVerified({ ...base, sha256: hash(1) })).toEqual({
      ok: false,
      reason: 'file_corrupt',
    });
    expect(await journal.readVerified({ ...base, byteLength: 3 })).toEqual({
      ok: false,
      reason: 'file_corrupt',
    });
    expect(
      await journal.readVerified({
        ...base,
        relativePath: rel.replace('000000', '000009'),
      }),
    ).toEqual({ ok: false, reason: 'file_missing' });
    for (const hostile of [
      '../../secret.flac',
      '/etc/passwd',
      `${rel}/../../x`,
      'a/b.flac',
    ])
      expect(
        await journal.readVerified({ ...base, relativePath: hostile }),
      ).toEqual({ ok: false, reason: 'file_corrupt' });
  });
});

const insertUploadSession = (participant: string, apiSession: string) =>
  `INSERT INTO upload_sessions VALUES ('${origin}', '${userId}', '${meetingId}', '${participant}',
     'consent', 'key', '${a}', '2026-12-10T10:00:00Z', 50, 'default', '${apiSession}', 'now', NULL)`;
const insertManifest = (
  participant: string,
  apiSession: string,
  over: {
    count?: number;
    body?: string;
    sealed?: string;
    blocked?: string;
  } = {},
) =>
  `INSERT INTO upload_manifests
     (api_origin, account_id, meeting_id, participant_id, api_session_id,
      expected_chunk_count, body, created_at, sealed_at, blocked_reason)
   VALUES ('${origin}', '${userId}', '${meetingId}', '${participant}', '${apiSession}',
     ${over.count ?? 1}, '${over.body ?? '{}'}', 'now',
     ${over.sealed ? `'${over.sealed}'` : 'NULL'},
     ${over.blocked ? `'${over.blocked}'` : 'NULL'})`;

describe('schema v6 migration', () => {
  it('upgrades v5 in place, keeping every row of every table', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`${dropV7} DROP TABLE upload_manifests; PRAGMA user_version = 5;`);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac', 'uploaded'));
    db.exec(chunk(a, 1, 'x/1.flac'));
    db.exec(`
      INSERT INTO recording_events VALUES ('${a}', 0, 'pause', 'manual', 400, 6400, '2026-12-10T10:00:00.400Z');
      INSERT INTO recording_overrides VALUES ('${a}', 0, 'start', 'strict', '[]', 0, NULL, 500, '2026-12-10T10:00:00.500Z');
      INSERT INTO recording_orphans VALUES ('x/orphan.flac', 'now');
      INSERT INTO upload_grants VALUES ('${origin}', '${userId}', '${meetingId}', '${participantId}', 'consent', 'now');
      INSERT INTO upload_holds VALUES ('${origin}', '${userId}', 'other-meeting', 'declined', '2026-12-05', 'r', 'zoom', 'now');
      ${insertUploadSession(participantId, 'api-session')};
      INSERT INTO upload_chunks
        (session_id, sequence, api_origin, account_id, participant_id, api_sequence, state, uploaded_at, queued_at)
        VALUES ('${a}', 0, '${origin}', '${userId}', '${participantId}', 0, 'uploaded', 'now', 'now');
    `);
    const tables = [
      'recording_sessions',
      'recording_chunks',
      'recording_events',
      'recording_overrides',
      'recording_orphans',
      'upload_grants',
      'upload_holds',
      'upload_sessions',
      'upload_chunks',
    ];
    const dump = () =>
      tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    const before = dump();
    expect(before.every((rows) => rows.length > 0)).toBe(true);

    migrateRecordingDatabase(db);

    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    // Schemas v7 and v8 add recording_sessions.clock_source and consent_id,
    // NULL for older rows. Schema v8 turns the held decline into a
    // withdrawal of the account's consent (FEAT-03).
    expect(dump()).toEqual([
      before[0]!.map((row) => ({
        ...row,
        clock_source: null,
        consent_id: null,
      })),
      ...before.slice(1, 6),
      [],
      ...before.slice(7),
    ]);
    expect(db.prepare('SELECT * FROM consent_withdrawals').all()).toEqual([
      {
        api_origin: origin,
        account_id: userId,
        request_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
        // Sent without a time: the server uses its receipt time (schema v8).
        decided_at: null,
        requested_at: 'now',
      },
    ]);
    expect(
      db.prepare('SELECT count(*) AS n FROM upload_manifests').get(),
    ).toEqual({ n: 0 });
    expect(
      db
        .prepare(
          "SELECT strict FROM pragma_table_list WHERE name = 'upload_manifests'",
        )
        .get(),
    ).toEqual({ strict: 1 });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('allows one seal per API session, of an existing upload session', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(insertUploadSession(participantId, 'api-1'));
    db.exec(insertUploadSession('other-participant', 'api-1'));
    expect(() => db.exec(insertManifest('nobody', 'api-9'))).toThrow(
      /FOREIGN KEY/u,
    );
    expect(() =>
      db.exec(insertManifest(participantId, 'api-1', { count: -1 })),
    ).toThrow(/CHECK/u);
    expect(() =>
      db.exec(insertManifest(participantId, 'api-1', { body: 'not json' })),
    ).toThrow(/CHECK/u);
    expect(() =>
      db.exec(
        insertManifest(participantId, 'api-1', {
          sealed: 'now',
          blocked: 'rejected',
        }),
      ),
    ).toThrow(/CHECK/u);
    db.exec(insertManifest(participantId, 'api-1'));
    expect(() => db.exec(insertManifest(participantId, 'api-2'))).toThrow(
      /UNIQUE/u,
    );
    expect(() => db.exec(insertManifest('other-participant', 'api-1'))).toThrow(
      /UNIQUE/u,
    );
  });

  it('computes a manifest once, only when nothing is open, staged or unmapped', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac'));
    db.exec(insertUploadSession(participantId, 'api-1'));
    const journal = createUploadJournal(db, tmpdir());

    // Still recording (no end yet).
    expect(journal.prepareManifest(scope)).toBeNull();
    db.exec(
      "UPDATE recording_sessions SET ended_at = '2026-12-10T10:00:01Z', stop_reason = 'user'",
    );
    // The chunk has no API sequence yet.
    expect(journal.prepareManifest(scope)).toBeNull();
    journal.enqueue(origin, userId);
    // Audio recorded offline and not settled yet must not be left out (ADR 024).
    db.exec(
      `INSERT INTO held_chunks VALUES ('${a}', 1, 1000, 1000,
         '2026-12-10T10:00:00Z', 50, 'measured', 2000, NULL, x'00')`,
    );
    expect(journal.prepareManifest(scope)).toBeNull();
    db.exec('DELETE FROM held_chunks');
    db.exec("UPDATE recording_chunks SET file_state = 'staged'");
    expect(journal.prepareManifest(scope)).toBeNull();
    db.exec("UPDATE recording_chunks SET file_state = 'available'");

    const first = journal.prepareManifest(scope);
    expect(first).toMatchObject({
      apiSessionId: 'api-1',
      expectedChunkCount: 1,
      body: '{"expectedChunkCount":1,"captureGaps":[],"clockSamples":[]}',
      sealedAt: null,
      blockedReason: null,
    });
    db.exec('UPDATE recording_chunks SET start_offset_ms = 5000');
    expect(journal.prepareManifest(scope)).toEqual(first);
  });

  it('does not prepare a manifest for a session blocked for a reason other than the upload window', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(
      "UPDATE recording_sessions SET ended_at = '2026-12-10T10:00:01Z', stop_reason = 'user'",
    );
    db.exec(insertUploadSession(participantId, 'api-1'));
    const journal = createUploadJournal(db, tmpdir());
    journal.blockSession(scope, 'consent_not_current');
    expect(journal.prepareManifest(scope)).toBeNull();
    expect(journal.unsealedScopes(origin, userId)).toEqual([]);
    db.exec("UPDATE upload_sessions SET blocked_reason = 'window_closed'");
    expect(journal.unsealedScopes(origin, userId)).toEqual([scope]);
    expect(journal.readyToSeal(scope)).toBe(true);
  });
});

describe('schema v8 migration (FEAT-03, ADR 037)', () => {
  const hold = (
    account: string,
    meeting: string,
    decision: string,
    at: string,
  ) =>
    `INSERT INTO upload_holds VALUES ('${origin}', '${account}', '${meeting}', '${decision}', '2026-12-05', 'r-${meeting}', 'zoom', '${at}')`;

  it('turns held decisions into one withdrawal per account and releases audio the old rule stranded', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`${dropV8} PRAGMA user_version = 7;`);
    db.exec(session(a, '2026-12-10T10:00:00Z'));
    db.exec(chunk(a, 0, 'x/0.flac', 'uploaded'));
    db.exec(`
      ${hold(userId, 'meeting-2', 'declined', '2026-12-10T10:05:00Z')};
      ${hold(userId, 'meeting-1', 'withdrawn', '2026-12-10T10:01:00Z')};
      ${hold(otherUserId, 'meeting-1', 'withdrawn', '2026-12-10T10:03:00Z')};
      ${insertUploadSession(participantId, 'api-1')};
      ${insertUploadSession('stranded', 'api-2')};
      ${insertUploadSession('quarantined', 'api-3')};
      ${insertManifest(participantId, 'api-1', { blocked: 'consent_not_current' })};
      ${insertManifest('quarantined', 'api-3', { sealed: 'then' })};
      UPDATE upload_sessions SET blocked_reason = 'consent_not_current' WHERE participant_id IN ('${participantId}', 'stranded');
      UPDATE upload_sessions SET blocked_reason = 'consent_withdrawn' WHERE participant_id = 'quarantined';
    `);
    const sessions = db.prepare('SELECT * FROM recording_sessions').all();
    const chunks = db.prepare('SELECT * FROM recording_chunks').all();

    migrateRecordingDatabase(db);

    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    // Each account's earliest decision, with a new key and no decision time:
    // the hold's laptop time could be days old and would close the windows of
    // meetings the account recorded later with consent.
    expect(
      db.prepare('SELECT * FROM consent_withdrawals ORDER BY account_id').all(),
    ).toEqual(
      [
        { account: userId, at: '2026-12-10T10:01:00Z' },
        { account: otherUserId, at: '2026-12-10T10:03:00Z' },
      ]
        .sort((x, y) => x.account.localeCompare(y.account))
        .map(({ account, at }) => ({
          api_origin: origin,
          account_id: account,
          request_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
          decided_at: null,
          requested_at: at,
        })),
    );
    expect(db.prepare('SELECT count(*) AS n FROM upload_holds').get()).toEqual({
      n: 0,
    });
    // Released: the server now judges each chunk by its consent window. A
    // session the server quarantined stays blocked.
    expect(
      db
        .prepare(
          'SELECT participant_id, blocked_reason FROM upload_sessions ORDER BY participant_id',
        )
        .all(),
    ).toEqual(
      [
        { participant_id: participantId, blocked_reason: null },
        { participant_id: 'quarantined', blocked_reason: 'consent_withdrawn' },
        { participant_id: 'stranded', blocked_reason: null },
      ].sort((x, y) => x.participant_id.localeCompare(y.participant_id)),
    );
    // A manifest held back by the old rule seals now. A sealed one is kept.
    expect(
      db
        .prepare(
          'SELECT participant_id, sealed_at, blocked_reason FROM upload_manifests ORDER BY participant_id',
        )
        .all(),
    ).toEqual(
      [
        {
          participant_id: participantId,
          sealed_at: null,
          blocked_reason: null,
        },
        {
          participant_id: 'quarantined',
          sealed_at: 'then',
          blocked_reason: null,
        },
      ].sort((x, y) => x.participant_id.localeCompare(y.participant_id)),
    );
    // Recordings are untouched. An older session carries no grant.
    expect(db.prepare('SELECT * FROM recording_sessions').all()).toEqual(
      sessions.map((row) => ({ ...row, consent_id: null })),
    );
    expect(db.prepare('SELECT * FROM recording_chunks').all()).toEqual(chunks);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});

describe('removing a deleted meeting (FR-048, ADR 043)', () => {
  const otherMeeting = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let root: string;
  let db: DatabaseSync;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tracemate-purge-'));
    db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
  });
  afterEach(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  /** One recorded, queued and held session of `meeting`, with its file. */
  async function recorded(id: string, meeting: string) {
    const folder = [sha256(origin), userId, id].join('/');
    const file = `${folder}/000000.flac`;
    db.exec(
      session(id, '2026-12-10T10:00:00Z').replace(
        `'${meetingId}'`,
        `'${meeting}'`,
      ),
    );
    db.exec(chunk(id, 0, file));
    await mkdir(join(root, ...folder.split('/')), { recursive: true });
    await writeFile(join(root, ...file.split('/')), 'flac');
    await writeFile(
      join(root, ...folder.split('/'), '000001.flac.partial'),
      'x',
    );
    return join(root, ...folder.split('/'));
  }

  const count = (table: string, where = '1 = 1') =>
    (
      db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as {
        n: number;
      }
    ).n;

  it('removes every row and file of that meeting only, and leaves one notice', async () => {
    const gone = await recorded(a, meetingId);
    const kept = await recorded(b, otherMeeting);
    let tick = 0;
    const journal = createUploadJournal(db, root, () => `t${(tick += 1)}`);
    journal.enqueue(origin, userId);
    journal.setPrivacyHold(origin, userId, meetingId);
    journal.setPrivacyHold(origin, userId, otherMeeting);
    db.exec(
      `INSERT INTO recording_events VALUES ('${a}', 0, 'pause', 'manual', 1, 1, 'now')`,
    );
    // Audio recorded offline still waits for both meetings (FR-040).
    for (const id of [a, b])
      db.exec(
        `INSERT INTO held_chunks VALUES ('${id}', 1, 1000, 1000, 'now', 0, 'measured', 2000, NULL, x'00')`,
      );
    expect(journal.heldMeetings(origin, userId).sort()).toEqual(
      [meetingId, otherMeeting].sort(),
    );

    db.exec(`INSERT INTO recording_original_starts VALUES
      ('${a}', '2026-12-09T00:00:00Z', 54, 'measured', 0, '2026-12-09T01:00:00Z')`);
    const result = await journal.purgeMeeting(origin, userId, meetingId);

    expect(result).toEqual({ sessions: 1, failedFolders: 0 });
    expect(count('recording_sessions', `id = '${a}'`)).toBe(0);
    expect(count('recording_chunks', `session_id = '${a}'`)).toBe(0);
    expect(count('recording_events', `session_id = '${a}'`)).toBe(0);
    expect(count('upload_chunks', `session_id = '${a}'`)).toBe(0);
    expect(count('held_chunks', `session_id = '${a}'`)).toBe(0);
    expect(count('recording_original_starts', 'true')).toBe(0);
    expect(count('held_chunks', `session_id = '${b}'`)).toBe(1);
    expect(journal.privacyHeld(origin, userId, meetingId)).toBe(false);
    await expect(readFile(join(gone, '000000.flac'))).rejects.toThrow();
    // The other meeting keeps its recording, queue, file and Privacy stop.
    expect(count('recording_sessions', `id = '${b}'`)).toBe(1);
    expect(count('upload_chunks', `session_id = '${b}'`)).toBe(1);
    expect(journal.privacyHeld(origin, userId, otherMeeting)).toBe(true);
    expect(await readFile(join(kept, '000000.flac'), 'utf8')).toBe('flac');
    expect(journal.heldMeetings(origin, userId)).toEqual([otherMeeting]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    expect(journal.localRemovals(origin, userId)).toEqual([
      { meetingId, removedAt: expect.any(String) },
    ]);
    // Another account on this computer is told nothing.
    expect(journal.localRemovals(origin, otherUserId)).toEqual([]);
    journal.dismissLocalRemoval(origin, userId, meetingId);
    expect(journal.localRemovals(origin, userId)).toEqual([]);
    // A second removal finds nothing and leaves no new notice.
    expect(await journal.purgeMeeting(origin, userId, meetingId)).toEqual({
      sessions: 0,
      failedFolders: 0,
    });
    expect(journal.localRemovals(origin, userId)).toEqual([]);
  });

  it('removes quietly for the person who deleted it', async () => {
    await recorded(a, meetingId);
    const journal = createUploadJournal(db, root);
    const result = await journal.purgeMeeting(origin, userId, meetingId, false);
    expect(result.sessions).toBe(1);
    expect(journal.localRemovals(origin, userId)).toEqual([]);
  });
});
