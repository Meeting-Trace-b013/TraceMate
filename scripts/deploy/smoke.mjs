/* global console, fetch, AbortSignal */

// Live deployment check with isolated test accounts. It never touches real data.
//   node scripts/deploy/smoke.mjs seed   <origin> <state-file>
//   node scripts/deploy/smoke.mjs verify <origin> <state-file>
// "seed" creates two disposable users and a project. "verify" runs after a restart and
// proves that the database and the JWT signing key survived.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const json = { 'content-type': 'application/json' };

function check(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`ok   ${message}`);
}

async function call(origin, method, path, { token, body, key } = {}) {
  const headers = { ...(body ? json : {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const response = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  return {
    status: response.status,
    body: await response.json().catch(() => undefined),
  };
}

async function signIn(origin, user) {
  const result = await call(origin, 'POST', '/api/v1/auth/sessions', {
    body: { email: user.email, password: user.password },
  });
  check(result.status === 201, `sign-in for ${user.name} returns 201`);
  return result.body.accessToken;
}

export async function seed(origin, stateFile) {
  const health = await call(origin, 'GET', '/api/v1/health');
  check(
    health.status === 200 && health.body?.status === 'ok',
    'health endpoint is ok',
  );

  const run = randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('base64url');
  const users = ['owner', 'outsider'].map((name) => ({
    name,
    email: `smoke-${name}-${run}@example.test`,
    password,
  }));
  const policies = (await call(origin, 'GET', '/api/v1/policies/current')).body;
  check(
    Boolean(policies?.terms?.version),
    'the current agreement texts are public',
  );
  const agreements = {
    termsVersion: policies.terms.version,
    privacyVersion: policies.privacy.version,
    recordingVersion: policies.recording.version,
  };
  for (const user of users) {
    const created = await call(origin, 'POST', '/api/v1/auth/accounts', {
      body: {
        email: user.email,
        displayName: `Smoke ${user.name}`,
        password,
        agreements,
      },
    });
    check(created.status === 201, `registered disposable ${user.name}`);
  }

  const [owner, outsider] = users;
  const ownerToken = await signIn(origin, owner);
  const outsiderToken = await signIn(origin, outsider);
  check(
    (await call(origin, 'GET', '/api/v1/users/me')).status === 401,
    'protected route rejects no token',
  );
  check(
    (await call(origin, 'GET', '/api/v1/users/me', { token: ownerToken }))
      .status === 200,
    'protected route accepts the token',
  );

  const project = await call(origin, 'POST', '/api/v1/projects', {
    token: ownerToken,
    key: `smoke-${run}`,
    body: { name: `Smoke ${run}` },
  });
  check(project.status === 201, 'owner creates a project');
  const path = `/api/v1/projects/${project.body.id}`;
  check(
    (await call(origin, 'GET', path, { token: ownerToken })).status === 200,
    'owner reads the project',
  );
  check(
    (await call(origin, 'GET', path, { token: outsiderToken })).status === 404,
    'outsider receives 404',
  );

  writeFileSync(stateFile, JSON.stringify({ owner, ownerToken, path }), {
    mode: 0o600,
  });
}

export async function verify(origin, stateFile) {
  const { owner, ownerToken, path } = JSON.parse(
    readFileSync(stateFile, 'utf8'),
  );
  const old = await call(origin, 'GET', path, { token: ownerToken });
  check(
    old.status === 200,
    'token from before the restart still works (database and JWT key kept)',
  );
  await signIn(origin, owner);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, origin, stateFile] = process.argv.slice(2);
  const run = { seed, verify }[mode];
  if (!run || !origin || !stateFile) {
    console.error('Usage: smoke.mjs <seed|verify> <origin> <state-file>');
    process.exit(2);
  }
  try {
    await run(origin.replace(/\/$/, ''), stateFile);
    console.log(`${mode} passed`);
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Smoke check failed.',
    );
    process.exit(1);
  }
}
