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
import { meetingId, participantId, userId } from './fakes/api';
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

const dropV5 = `
  DROP TABLE upload_chunks; DROP TABLE upload_sessions;
  DROP TABLE upload_holds; DROP TABLE upload_grants;
  ALTER TABLE recording_sessions DROP COLUMN mute_mode;`;

describe('schema v5 migration', () => {
  it('is the current version and upgrades v4 in place, keeping every row and upload_state', () => {
    expect(recordingSchemaVersion).toBe(5);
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
      user_version: 5,
    });
    expect(
      db.prepare('SELECT * FROM recording_chunks ORDER BY sequence').all(),
    ).toEqual(before);
    expect(db.prepare('SELECT * FROM recording_sessions').all()).toEqual(
      sessions.map((row) => ({ ...row, mute_mode: null })),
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
      user_version: 5,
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
    db.exec('PRAGMA user_version = 6');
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

  it('keeps a withdrawal hold over a later decline, and clears holds on a newer grant', () => {
    const journal = createUploadJournal(db, root);
    const id = { apiOrigin: origin, accountId: userId, meetingId };
    journal.setHold(id, {
      decision: 'withdrawn',
      noticeVersion: 'v',
      requestId: 'w',
      conferenceApp: 'zoom',
      requestedAt: '1',
    });
    journal.setHold(id, {
      decision: 'declined',
      noticeVersion: 'v',
      requestId: 'd',
      conferenceApp: 'zoom',
      requestedAt: '2',
    });
    expect(journal.holdFor(id)).toMatchObject({
      decision: 'withdrawn',
      requestId: 'w',
    });
    journal.clearHold(id, 'other');
    expect(journal.holdFor(id)).not.toBeNull();
    journal.recordGrant(scope, 'consent-1', '2026-12-10T10:00:00Z');
    expect(journal.holdFor(id)).toBeNull();
    expect(journal.grantFor(scope)).toBe('consent-1');
    journal.recordGrant(scope, 'older', '2026-12-09T10:00:00Z');
    expect(journal.grantFor(scope)).toBe('consent-1');
    journal.recordGrant(scope, 'newer', '2026-12-10T10:01:00Z');
    expect(journal.grantFor(scope)).toBe('newer');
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
