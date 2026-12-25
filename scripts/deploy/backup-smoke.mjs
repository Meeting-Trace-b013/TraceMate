/* global AbortSignal, Buffer, console, fetch, setTimeout, URL */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { newestBackup } from './backup.mjs';

const [address, project] = process.argv.slice(2);
const origin = URL.parse(address);
assert(
  origin?.protocol === 'http:' &&
    origin.hostname === '127.0.0.1' &&
    origin.origin === address &&
    (/^tracemate-backup-test-[a-z0-9-]+$/.test(project) ||
      (process.env.GITHUB_ACTIONS === 'true' &&
        project === 'tracemate-server')),
  'Backup smoke needs a disposable server project and a loopback origin.',
);
const tool = fileURLToPath(new URL('./backup.mjs', import.meta.url));
const config = { ...process.env, TRACEMATE_BACKUP_PROJECT: project };
const label = `label=com.docker.compose.project=${project}`;
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();
const api = docker(
  'ps',
  '-q',
  '--filter',
  label,
  '--filter',
  'label=com.docker.compose.service=api',
);
const mapped = docker('port', api, '3000/tcp');
assert.equal(
  mapped,
  `127.0.0.1:${origin.port}`,
  'Fixture URL must match the disposable API.',
);

async function call(method, path, expected, { body, token, headers } = {}) {
  const binary = Buffer.isBuffer(body);
  const response = await fetch(`${address}/api/v1${path}`, {
    method,
    redirect: 'error',
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body && {
        'content-type': binary
          ? 'application/octet-stream'
          : 'application/json',
      }),
      'idempotency-key': randomUUID(),
      connection: 'close',
      ...headers,
    },
    body: binary ? body : body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  }).catch((error) => {
    throw new Error(`${method} ${path} failed`, { cause: error });
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  return expected === 204 ? null : response.json();
}

function run(args, env = config) {
  const result = spawnSync(process.execPath, [tool, ...args], {
    env,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

const root = mkdtempSync(join(tmpdir(), 'tracemate-backup-smoke-'));
/** The current agreement versions, read the way a signing-up person would (ADR 037). */
async function currentAgreements() {
  const policies = await call('GET', '/policies/current', 200);
  return {
    termsVersion: policies.terms.version,
    privacyVersion: policies.privacy.version,
    recordingVersion: policies.recording.version,
  };
}

try {
  const agreements = await currentAgreements();
  const email = `backup-smoke-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString('base64url');
  await call('POST', '/auth/accounts', 201, {
    body: { email, password, displayName: 'Backup smoke', agreements },
  });
  const { accessToken: token } = await call('POST', '/auth/sessions', 201, {
    body: { email, password },
  });
  const workspace = await call('POST', '/projects', 201, {
    token,
    body: { name: 'Backup smoke' },
  });
  const meeting = await call(
    'POST',
    `/projects/${workspace.id}/meetings`,
    201,
    {
      token,
      body: { title: 'Synthetic tone', startsAt: new Date().toISOString() },
    },
  );
  const meetingPath = `/meetings/${meeting.id}`;
  await call('PATCH', meetingPath, 200, {
    token,
    body: { status: 'in_progress' },
  });
  await call('PUT', meetingPath + '/recording', 200, {
    token,
    body: { recording: true },
  });
  // Joining with the account's recording consent grants the attendance
  // (ADR 037), and the answer names that grant.
  const participant = await call('PUT', meetingPath + '/participants/me', 201, {
    token,
    body: { conferenceApp: 'teams' },
  });
  // Read after the join, so the capture starts after the grant.
  const { serverTime } = await call('GET', '/time', 200, { token });
  const session = await call(
    'POST',
    `/participants/${participant.id}/recording-sessions`,
    201,
    {
      token,
      body: {
        consentId: participant.consentId,
        startedAt: serverTime,
        clockUncertaintyMs: 0,
        mediaType: 'audio/flac',
        channelCount: 1,
        sampleRateHz: 16000,
        muteMode: 'default',
      },
    },
  );
  const bytes = execFileSync('docker', [
    'exec',
    api,
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=16000:duration=0.1',
    '-ac',
    '1',
    '-f',
    'flac',
    '-',
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await call('PUT', `/recording-sessions/${session.id}/chunks/0`, 201, {
    token,
    body: bytes,
    headers: {
      'x-chunk-start-ms': '0',
      'x-chunk-duration-ms': '100',
      'x-chunk-sha256': createHash('sha256').update(bytes).digest('hex'),
    },
  });
  // A withdrawal in Settings, so the backup holds one (ADR 037).
  await call('POST', '/users/me/recording-consent', 201, {
    token,
    body: { decision: 'withdrawn' },
  });

  const identity = join(root, 'identity.txt');
  const wrongIdentity = join(root, 'wrong.txt');
  for (const path of [identity, wrongIdentity]) {
    execFileSync('age-keygen', ['-o', path], { stdio: 'ignore' });
  }
  const recipient = execFileSync('age-keygen', ['-y', identity], {
    encoding: 'utf8',
  }).trim();
  const directory = join(root, 'bundles');
  const env = { ...config, TRACEMATE_BACKUP_RECIPIENT: recipient };
  const before = docker('ps', '-aq', '--filter', 'name=tracemate-restore-');
  const created = run(['create', directory], env);
  assert.equal(created.status, 0, created.stderr);
  const [name, ...extra] = readdirSync(directory);
  assert.equal(extra.length, 0);
  const bundle = join(directory, name);
  assert.equal(statSync(bundle).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(bundle).sort(), [
    'audio.tar.age',
    'manifest.json',
    'postgres.dump.age',
  ]);
  for (const file of readdirSync(bundle))
    assert.equal(statSync(join(bundle, file)).mode & 0o777, 0o600);

  const verified = run(['verify', bundle, identity]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(
    verified.stdout,
    /[1-9]\d* account\(s\) and 1 audio receipt\(s\)/,
  );
  assert.equal(run(['verify', bundle, wrongIdentity]).status, 1);
  assert.equal(
    docker('ps', '-aq', '--filter', 'name=tracemate-restore-'),
    before,
  );

  // The scheduled job skips a night that has its backup, waits while audio arrives, and
  // backs up once the recording is over.
  const current = run(['scheduled', directory], env);
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(readdirSync(directory), [name]);
  const nightly = join(root, 'nightly');
  const waiting = run(['scheduled', nightly], env);
  assert.equal(waiting.status, 0, waiting.stderr);
  assert.match(waiting.stdout, /Postponed for an hour/);
  assert.equal(newestBackup(readdirSync(nightly)), undefined);
  const postgres = docker(
    'ps',
    '-q',
    '--filter',
    label,
    '--filter',
    'label=com.docker.compose.service=postgres',
  );
  docker(
    'exec',
    postgres,
    'sh',
    '-ec',
    `psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
      UPDATE audio_chunks SET received_at = received_at - interval '1 hour';
      UPDATE meeting_recording_windows SET started_at = started_at - interval '1 hour'"`,
  );
  const retried = run(['scheduled', nightly], env);
  assert.equal(retried.status, 0, retried.stderr);
  assert(newestBackup(readdirSync(nightly)));

  const damaged = join(root, 'backup-damaged');
  cpSync(bundle, damaged, { recursive: true });
  // Recursive copy on macOS can create the destination with the host umask.
  // Keep the negative fixture private so it reaches checksum verification.
  chmodSync(damaged, 0o700);
  appendFileSync(join(damaged, 'audio.tar.age'), 'damaged');
  const rejected = run(['verify', damaged, identity]);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /checksum failed/);

  const invalidRecipient =
    recipient.slice(0, -1) + (recipient.endsWith('q') ? 'p' : 'q');
  assert.equal(
    run(['create', directory], {
      ...env,
      TRACEMATE_BACKUP_RECIPIENT: invalidRecipient,
    }).status,
    1,
  );
  assert.deepEqual(readdirSync(directory), [name]);
  assert.equal(docker('ps', '-aq', '--filter', `name=^${project}-backup$`), '');
  assert.equal((await call('GET', '/users/me', 200, { token })).email, email);
  await call('DELETE', '/auth/sessions/current', 204, { token });
  console.log(
    'PASS encrypted backup, isolated account/audio restoration, corruption/wrong key rejection, and API recovery after a failed backup.',
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
