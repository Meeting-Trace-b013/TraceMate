/* global AbortSignal, console, fetch */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createStack, loadStack, repo, requireHealth } from './stack.mjs';

export async function seedMeeting(origin, { projectName } = {}) {
  const suffix = randomBytes(5).toString('hex');
  const accounts = ['mac', 'windows'].map((device) => ({
    device,
    email: `acceptance-${device}-${suffix}@example.test`,
    password: randomBytes(24).toString('base64url'),
  }));
  async function request(method, path, expected, { body, token } = {}) {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body && {
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(
      response.status,
      expected,
      `${method}: acceptance fixture API status`,
    );
    return response.json();
  }
  async function agreements() {
    const policies = await request('GET', '/policies/current', 200);
    return {
      termsVersion: policies.terms.version,
      privacyVersion: policies.privacy.version,
      recordingVersion: policies.recording.version,
    };
  }
  async function register(account, displayName) {
    const user = await request('POST', '/auth/accounts', 201, {
      body: {
        email: account.email,
        password: account.password,
        displayName,
        agreements: await agreements(),
      },
    });
    const { accessToken } = await request('POST', '/auth/sessions', 201, {
      body: { email: account.email, password: account.password },
    });
    assert.ok(
      user.id && accessToken,
      'Registration and sign-in return an account and session.',
    );
    return { ...account, userId: user.id, accessToken };
  }
  const signedIn = [];
  for (const account of accounts) {
    signedIn.push(await register(account, `Acceptance ${account.device}`));
  }
  const [owner, member] = signedIn;
  // The third account exercises Co-Leader controls without joining.
  const leader = await register(
    {
      email: `acceptance-leader-${suffix}@example.test`,
      password: randomBytes(24).toString('base64url'),
    },
    'Acceptance leader',
  );
  const auth = { token: owner.accessToken };
  const project = await request('POST', '/projects', 201, {
    ...auth,
    body: { name: projectName ?? `Two-laptop acceptance ${suffix}` },
  });
  await request('GET', `/projects/${project.id}`, 404, {
    token: member.accessToken,
  });
  await request('POST', `/projects/${project.id}/members`, 201, {
    ...auth,
    body: { email: member.email, roleKey: 'member' },
  });
  await request('GET', `/projects/${project.id}`, 200, {
    token: member.accessToken,
  });
  await request('POST', `/projects/${project.id}/members`, 201, {
    ...auth,
    body: { email: leader.email },
  });
  await request(
    'PUT',
    `/projects/${project.id}/members/${leader.userId}`,
    200,
    {
      ...auth,
      body: { roleKey: 'co_leader' },
    },
  );
  const meeting = await request(
    'POST',
    `/projects/${project.id}/meetings`,
    201,
    {
      ...auth,
      body: {
        title: `Two-laptop run ${suffix}`,
        startsAt: new Date().toISOString(),
      },
    },
  );
  const path = `/meetings/${meeting.id}`;
  await request('PATCH', path, 403, {
    token: member.accessToken,
    body: { status: 'in_progress' },
  });
  await request('PATCH', path, 403, {
    token: leader.accessToken,
    body: { status: 'in_progress' },
  });
  const live = await request('PATCH', path, 200, {
    ...auth,
    body: { status: 'in_progress' },
  });
  assert.equal(live.status, 'in_progress');
  const attendance = await request('GET', `${path}/participants/me`, 200, {
    token: member.accessToken,
  });
  assert.equal(
    attendance.participant,
    null,
    'Fixture leaves attendance and consent untouched.',
  );
  return {
    origin,
    createdAt: new Date().toISOString(),
    revision: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim(),
    project: { id: project.id, name: project.name },
    meeting: { id: live.id, title: live.title },
    accounts: signedIn.map(({ device, email, password, userId }) => ({
      device,
      email,
      password,
      userId,
    })),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      options: { bind: { type: 'string' }, port: { type: 'string' } },
      allowPositionals: true,
    });
    const [action, folder] = positionals;
    if (
      !folder ||
      positionals.length !== 2 ||
      !['start', 'stop'].includes(action) ||
      (action === 'stop' && (values.bind || values.port))
    ) {
      throw new Error(
        'Usage: node scripts/acceptance/server.mjs start|stop <private-directory> [--bind <private-IPv4>] [--port <port>]',
      );
    }
    const directory = resolve(folder);
    if (action === 'stop') {
      loadStack(directory).stop();
    } else {
      // Require a new private directory so existing environments cannot be reused accidentally.
      mkdirSync(directory, { mode: 0o700 });
      const stack = createStack(
        directory,
        'acceptance',
        values.bind,
        Number(values.port ?? 0),
      );
      try {
        stack.startApi();
        const origin = stack.apiOrigin();
        await requireHealth(origin);
        const fixture = await seedMeeting(origin);
        if (values.bind && values.bind !== '127.0.0.1') {
          fixture.desktopOrigin = 'http://127.0.0.1:14323';
        }
        writeFileSync(
          join(directory, 'fixture.json'),
          JSON.stringify(fixture, null, 2),
          { flag: 'wx', mode: 0o600 },
        );
        console.log(
          `Disposable server ready at ${origin}. Private fixture: ${join(directory, 'fixture.json')}`,
        );
      } catch (error) {
        stack.stop();
        throw error;
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
