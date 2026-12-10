/* global console */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const pcmFormat = { codec_name: 'flac', sample_rate: '16000', channels: 1 };

function decodeLength(flac) {
  const options = {
    input: flac,
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  };
  const probe = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,sample_rate,channels',
      '-of',
      'json',
      '-f',
      'flac',
      'pipe:0',
    ],
    options,
  );
  assert.deepEqual(
    JSON.parse(probe.toString()).streams,
    [pcmFormat],
    'Expected one 16 kHz mono FLAC stream.',
  );
  return execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'crccheck+explode',
      '-f',
      'flac',
      '-i',
      'pipe:0',
      '-f',
      's16le',
      'pipe:1',
    ],
    options,
  ).length;
}

function remainingPath(root, path) {
  const local = relative(root, path);
  return (
    local &&
    local !== '..' &&
    !local.startsWith(`..${sep}`) &&
    !isAbsolute(local)
  );
}

function checkChunk(root, chunk, index, previousEnd, decode) {
  const context = `Chunk ${index}`;
  assert.equal(chunk.sequence, index, `${context} sequence`);
  assert.equal(chunk.file_state, 'available', `${context} file state`);
  assert.ok(
    chunk.start_offset_ms >= previousEnd,
    `${context} overlaps the previous chunk`,
  );
  assert.ok(
    chunk.sample_count > 0 && chunk.sample_count <= 400_000,
    `${context} sample count`,
  );
  assert.equal(
    chunk.duration_ms,
    Math.ceil(chunk.sample_count / 16),
    `${context} duration`,
  );
  const candidate = resolve(root, chunk.relative_path);
  assert.ok(
    remainingPath(root, candidate),
    `${context} path escapes recording root`,
  );
  const actual = realpathSync(candidate);
  assert.ok(
    remainingPath(root, actual),
    `${context} resolved path escapes recording root`,
  );
  assert.equal(
    statSync(actual).size,
    chunk.byte_length,
    `${context} byte length`,
  );
  assert.ok(
    chunk.byte_length > 0 && chunk.byte_length <= 2 * 1024 * 1024,
    `${context} file size`,
  );
  const flac = readFileSync(actual);
  assert.equal(
    createHash('sha256').update(flac).digest('hex'),
    chunk.sha256,
    `${context} SHA-256`,
  );
  assert.equal(
    decode(flac),
    2 * chunk.sample_count,
    `${context} decoded sample count`,
  );
}

function checkEvents(events, samples) {
  let elapsed = 0;
  let checkpoint = 0;
  for (const [index, event] of events.entries()) {
    assert.equal(event.sequence, index, 'Recording event sequence');
    assert.equal(
      event.event,
      index % 2 === 0 ? 'pause' : 'resume',
      'Recording event order',
    );
    assert.ok(
      event.captured_samples >= checkpoint && event.captured_samples <= samples,
      'Event sample checkpoint is outside retained samples',
    );
    assert.ok(
      event.elapsed_ms >= elapsed,
      'Recording event clock went backwards',
    );
    if (event.event === 'resume') {
      assert.equal(
        event.captured_samples,
        checkpoint,
        'Samples were accepted while paused',
      );
    }
    elapsed = event.elapsed_ms;
    checkpoint = event.captured_samples;
  }
  return events.map(({ event, reason, elapsed_ms, captured_samples }) => ({
    event,
    reason,
    elapsedMs: elapsed_ms,
    capturedSamples: captured_samples,
  }));
}

export function checkRecording(profile, scope, decode = decodeLength) {
  const root = realpathSync(join(profile, 'recordings', 'v1'));
  const audio = realpathSync(join(root, 'audio'));
  assert.ok(
    remainingPath(root, audio),
    'Audio directory escapes the recording root.',
  );
  using db = new DatabaseSync(join(root, 'journal.sqlite'), { readOnly: true });
  assert.equal(
    db.prepare('PRAGMA integrity_check').get().integrity_check,
    'ok',
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const schema = db.prepare('PRAGMA user_version').get().user_version;
  assert.ok(schema >= 4, 'Acceptance expects a Task 2.14 or newer journal.');
  const sessions = db
    .prepare(
      `SELECT * FROM recording_sessions
    ORDER BY opened_at, id`,
    )
    .all();
  assert.ok(sessions.length, 'No recorded sessions were found.');
  const chunksFor = db.prepare(
    'SELECT * FROM recording_chunks WHERE session_id = ? ORDER BY sequence',
  );
  const eventsFor = db.prepare(
    'SELECT * FROM recording_events WHERE session_id = ? ORDER BY sequence',
  );
  const overridesFor = db.prepare(
    'SELECT event, end_reason FROM recording_overrides WHERE session_id = ? ORDER BY sequence',
  );
  const result = [];
  for (const session of sessions) {
    assert.ok(
      session.status === 'closed' || session.status === 'interrupted',
      'Stop or recover every session before verifying.',
    );
    if (scope) {
      assert.equal(session.api_origin, scope.origin, 'Recording API origin');
      assert.equal(session.meeting_id, scope.meetingId, 'Recording meeting');
      assert.equal(session.account_id, scope.accountId, 'Recording account');
      if (scope.participantId)
        assert.equal(
          session.participant_id,
          scope.participantId,
          'Recording participant',
        );
    }
    const chunks = chunksFor.all(session.id);
    let end = 0;
    let samples = 0;
    const gapsMs = [];
    for (const [index, chunk] of chunks.entries()) {
      checkChunk(audio, chunk, index, end, decode);
      if (index > 0 && chunk.start_offset_ms > end)
        gapsMs.push(chunk.start_offset_ms - end);
      end = chunk.start_offset_ms + chunk.duration_ms;
      samples += chunk.sample_count;
    }
    const events = checkEvents(eventsFor.all(session.id), samples);
    const overrides = overridesFor
      .all(session.id)
      .map(({ event, end_reason }) => ({
        event,
        endReason: end_reason,
      }));
    result.push({
      status: session.status,
      stopReason: session.stop_reason,
      chunks: chunks.length,
      samples,
      gapsMs,
      events,
      overrides,
    });
  }
  assert.ok(
    result.some((session) => session.chunks > 0),
    'No saved FLAC chunks were verified.',
  );
  // The report contains no identifiers, paths, payloads, hashes or control text.
  return {
    sqliteIntegrity: 'ok',
    schema,
    scoped: Boolean(scope),
    sessions: result,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      options: { fixture: { type: 'string' }, device: { type: 'string' } },
      allowPositionals: true,
    });
    if (
      positionals.length !== 1 ||
      Boolean(values.fixture) !== Boolean(values.device)
    ) {
      throw new Error(
        'Usage: node scripts/acceptance/check-recording.mjs <profile> [--fixture <private-json> --device mac|windows]',
      );
    }
    let scope;
    if (values.fixture) {
      const fixture = JSON.parse(readFileSync(values.fixture, 'utf8'));
      const account = fixture.accounts.find(
        (entry) => entry.device === values.device,
      );
      if (!account)
        throw new Error('The requested device is not in this fixture.');
      scope = {
        origin: fixture.desktopOrigin ?? fixture.origin,
        meetingId: fixture.meeting.id,
        accountId: account.userId,
      };
    }
    console.log(JSON.stringify(checkRecording(positionals[0], scope), null, 2));
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError
        ? 'Recording verification failed: ' + error.message.split('\n')[0]
        : `Recording verification failed (${error.code ?? 'check'}).`,
    );
    process.exitCode = 1;
  }
}
