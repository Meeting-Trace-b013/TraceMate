/* global AbortSignal, Buffer, console, fetch, setTimeout, URL */

// Seeds one ended meeting with synthetic tone recordings so that the Finalize
// & process routes can be tried by hand. It talks to a LOCAL development API
// over HTTP only (no database access) and creates disposable accounts.
//
//   node scripts/dev/seed-meeting.mjs [--api http://127.0.0.1:3000]
//     [--leave-unsealed]   leave the second participant's manifest unsealed
//     [--leave-missing]    the second participant consents but records nothing
//
// Needs the built workspace packages (`npm run build:packages`). The audio is
// a generated sine wave. No real audio, transcript or credential is involved.

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { encodeFlac } from '@tracemate/shared';

const args = process.argv.slice(2);
const leaveUnsealed = args.includes('--leave-unsealed');
const leaveMissing = args.includes('--leave-missing');
const apiFlag = args.indexOf('--api');
const address =
  (apiFlag >= 0 ? args[apiFlag + 1] : undefined) ?? 'http://127.0.0.1:3000';
const origin = URL.parse(address);
assert(
  origin &&
    origin.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) &&
    origin.origin === address,
  'The seed script only talks to a local development API, for example http://127.0.0.1:3000.',
);

const chunkMs = 200;
const chunkCount = 3;
const sampleRate = 16_000;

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
      ...headers,
    },
    body: binary ? body : body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(
    response.status,
    expected,
    `${method} ${path} returned ${response.status}`,
  );
  return text ? JSON.parse(text) : null;
}

async function account(label) {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString('base64url');
  const policies = await call('GET', '/policies/current', 200);
  await call('POST', '/auth/accounts', 201, {
    body: {
      email,
      password,
      displayName: label,
      agreements: {
        termsVersion: policies.terms.version,
        privacyVersion: policies.privacy.version,
        recordingVersion: policies.recording.version,
      },
    },
  });
  const session = await call('POST', '/auth/sessions', 201, {
    body: { email, password },
  });
  return { email, token: session.accessToken, userId: session.user.id };
}

function tone(sequence) {
  const samples = new Int16Array((sampleRate * chunkMs) / 1000);
  samples.forEach((_, index) => {
    const time = (sequence * samples.length + index) / sampleRate;
    samples[index] = Math.round(Math.sin(2 * Math.PI * 440 * time) * 8_000);
  });
  return Buffer.from(encodeFlac(samples, { sampleRate }));
}

async function record(meetingPath, who, { openSession = true } = {}) {
  const participant = await call('PUT', `${meetingPath}/participants/me`, 201, {
    token: who.token,
    body: { conferenceApp: 'teams' },
  });
  const notice = await call('GET', `${meetingPath}/consent-notice`, 200, {
    token: who.token,
  });
  const grant = await call(
    'POST',
    `/participants/${participant.id}/consents`,
    201,
    {
      token: who.token,
      body: { decision: 'granted', noticeVersion: notice.version },
    },
  );
  if (!openSession) return { participant };
  const session = await call(
    'POST',
    `/participants/${participant.id}/recording-sessions`,
    201,
    {
      token: who.token,
      body: {
        consentId: grant.id,
        startedAt: grant.recordedAt,
        clockUncertaintyMs: 0,
        mediaType: 'audio/flac',
        channelCount: 1,
        sampleRateHz: sampleRate,
        muteMode: 'default',
      },
    },
  );
  return { participant, session };
}

async function upload(session, who) {
  for (let sequence = 0; sequence < chunkCount; sequence++) {
    const bytes = tone(sequence);
    await call(
      'PUT',
      `/recording-sessions/${session.id}/chunks/${sequence}`,
      201,
      {
        token: who.token,
        body: bytes,
        headers: {
          'x-chunk-start-ms': String(sequence * chunkMs),
          'x-chunk-duration-ms': String(chunkMs),
          'x-chunk-sha256': createHash('sha256').update(bytes).digest('hex'),
        },
      },
    );
  }
}

const seal = (session, who) =>
  call('PUT', `/recording-sessions/${session.id}/finalization`, 200, {
    token: who.token,
    body: { expectedChunkCount: chunkCount, captureGaps: [], clockSamples: [] },
  });

// The creator is the project owner. Only a leader starts a meeting (FIX-05),
// so the owner adds the leader, who then runs the meeting and Finalize.
const owner = await account('seed-owner');
const leader = await account('seed-leader');
const member = await account('seed-member');
const project = await call('POST', '/projects', 201, {
  token: owner.token,
  body: { name: 'Seeded processing demo' },
});
for (const [who, roleKey] of [
  [leader, 'leader'],
  [member, 'member'],
]) {
  await call('POST', `/projects/${project.id}/members`, 201, {
    token: owner.token,
    body: { email: who.email, roleKey },
  });
}
const meeting = await call('POST', `/projects/${project.id}/meetings`, 201, {
  token: leader.token,
  body: { title: 'Synthetic tone meeting', startsAt: new Date().toISOString() },
});
const meetingPath = `/meetings/${meeting.id}`;
await call('PATCH', meetingPath, 200, {
  token: leader.token,
  body: { status: 'in_progress' },
});

const first = await record(meetingPath, leader);
const second = await record(meetingPath, member, {
  openSession: !leaveMissing,
});
// A chunk may not end after the server clock.
await new Promise((resolve) => setTimeout(resolve, chunkCount * chunkMs + 300));
await upload(first.session, leader);
if (second.session) await upload(second.session, member);
await seal(first.session, leader);
if (second.session && !leaveUnsealed) await seal(second.session, member);
await call('PATCH', meetingPath, 200, {
  token: leader.token,
  body: { status: 'ended' },
});

// Disposable development credentials: the tokens expire with the sessions.
console.log(
  JSON.stringify(
    {
      api: address,
      projectId: project.id,
      meetingId: meeting.id,
      leaderToken: leader.token,
      memberToken: member.token,
      sealed:
        leaveUnsealed || leaveMissing ? 'leader only' : 'both participants',
    },
    null,
    2,
  ),
);
