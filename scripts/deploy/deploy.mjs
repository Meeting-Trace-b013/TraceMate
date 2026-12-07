/* global AbortSignal, console, fetch, setTimeout, URL */

// Small cross-platform helper for the leader-hosted server (Task 2.6, ADR 019).
// It wraps Docker Compose. The backup, restore and one-command launcher stay with Task 4.17.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { seed, verify } from './smoke.mjs';

const composeFile = fileURLToPath(
  new URL('../../infra/docker-compose.yml', import.meta.url),
);
// The server stack has its own Compose project and env file, so it never changes the
// development database that `npm run infra:up` starts (default project and password).
const envTemplate = fileURLToPath(
  new URL('../../infra/.env.example', import.meta.url),
);
const envFile = fileURLToPath(
  new URL('../../infra/.env.server', import.meta.url),
);
const projectName = 'tracemate-server';
const allProfiles = [
  '--profile',
  'server',
  '--profile',
  'quick',
  '--profile',
  'stable',
];
const healthPath = '/api/v1/health';
const defaultPassword = 'tracemate_local';

export function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

/** Returns a list of problems. An empty list means the configuration can start the server. */
export function validateDeployEnv(values, { stable = false } = {}) {
  const problems = [];
  const password = values.POSTGRES_PASSWORD ?? '';
  if (!password || password === defaultPassword) {
    problems.push(
      'POSTGRES_PASSWORD must be set to a private value. Run npm run deploy:init.',
    );
  } else if (!/^[A-Za-z0-9_-]{16,}$/.test(password)) {
    problems.push(
      'POSTGRES_PASSWORD must be at least 16 characters of letters, digits, "_" or "-".',
    );
  }
  if (stable && !values.TUNNEL_TOKEN) {
    problems.push('TUNNEL_TOKEN is required for the stable tunnel.');
  }
  return problems;
}

export function buildEnvFile(template, password) {
  return template.replace(
    /^POSTGRES_PASSWORD=.*$/m,
    `POSTGRES_PASSWORD=${password}`,
  );
}

/** Returns how many of the secrets appear in the text. */
export function countLeaks(text, secrets) {
  return secrets.filter((value) => value && text.includes(value)).length;
}

/** Finds the newest quick-tunnel address in cloudflared logs. */
export function parseTunnelUrl(logText) {
  const matches = logText.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g);
  return matches?.at(-1);
}

export function normalizeServerUrl(value) {
  const url = URL.parse(value ?? '');
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Server address must be an HTTPS origin such as https://name.example.com',
    );
  }
  return url.origin;
}

export async function checkHealth(origin, fetchImpl = fetch) {
  const response = await fetchImpl(`${origin}${healthPath}`, {
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json().catch(() => undefined);
  if (!response.ok || body?.status !== 'ok') {
    throw new Error(`Health check failed with HTTP ${response.status}.`);
  }
  return body;
}

function compose(args, options = {}) {
  const base = ['compose', '-p', projectName];
  if (existsSync(envFile)) base.push('--env-file', envFile);
  const result = spawnSync('docker', [...base, '-f', composeFile, ...args], {
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
  });
  if (result.error) {
    throw new Error('Docker was not found. Install and start Docker Desktop.');
  }
  if (result.status !== 0 && !options.allowFailure)
    process.exit(result.status ?? 1);
  return result.stdout ?? '';
}

function readConfig() {
  return existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
}

function requireValid(options) {
  if (!existsSync(envFile)) {
    throw new Error(
      'infra/.env.server is missing. Run npm run deploy:init first.',
    );
  }
  const problems = validateDeployEnv(readConfig(), options);
  if (problems.length) throw new Error(problems.join('\n'));
}

function localOrigin() {
  return `http://127.0.0.1:${readConfig().API_PORT || '3000'}`;
}

async function waitForHealth(origin, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try {
      await checkHealth(origin);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  compose([...allProfiles, 'ps', '-a'], { allowFailure: true });
  compose(
    [
      '--profile',
      'server',
      'logs',
      '--no-color',
      '--tail',
      '40',
      'migrate',
      'api',
    ],
    {
      allowFailure: true,
    },
  );
  throw new Error(`The API did not become healthy within ${seconds} seconds.`);
}

function tunnelUrl(service = 'tunnel-quick') {
  const logs = compose(['--profile', 'quick', 'logs', '--no-color', service], {
    capture: true,
    allowFailure: true,
  });
  return parseTunnelUrl(logs);
}

const commands = {
  init() {
    if (existsSync(envFile)) {
      console.log('infra/.env.server already exists. Nothing changed.');
      return;
    }
    const template = readFileSync(envTemplate, 'utf8');
    writeFileSync(
      envFile,
      buildEnvFile(template, randomBytes(24).toString('base64url')),
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
    console.log('Created infra/.env.server with a random database password.');
  },
  async up() {
    requireValid();
    compose(['--profile', 'server', 'up', '-d', '--build']);
    await waitForHealth(localOrigin(), 180);
    console.log(`API is healthy at ${localOrigin()} (this computer only).`);
  },
  tunnel(mode = 'quick') {
    if (!['quick', 'stable'].includes(mode))
      throw new Error('Use: deploy:tunnel -- quick|stable');
    requireValid({ stable: mode === 'stable' });
    compose([
      '--profile',
      'server',
      '--profile',
      mode,
      'up',
      '-d',
      `tunnel-${mode}`,
    ]);
    if (mode === 'quick')
      console.log(
        'Run npm run deploy:url in a few seconds to read the address.',
      );
  },
  url() {
    const url = tunnelUrl();
    if (!url)
      throw new Error('No tunnel address yet. Wait a few seconds and retry.');
    console.log(url);
  },
  async check(address) {
    const origin = normalizeServerUrl(address ?? tunnelUrl());
    const body = await checkHealth(origin);
    console.log(`OK ${origin} version ${body.version}`);
  },
  async smoke(address) {
    const origin = (address ?? localOrigin()).replace(/\/$/, '');
    const stateFile = join(tmpdir(), `tracemate-smoke-${process.pid}.json`);
    try {
      await seed(origin, stateFile);
      await verify(origin, stateFile);
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      const logs = compose(['--profile', 'server', 'logs', '--no-color'], {
        capture: true,
        allowFailure: true,
      });
      const secrets = [
        state.owner.password,
        state.ownerToken,
        readConfig().POSTGRES_PASSWORD,
      ];
      if (countLeaks(logs, secrets) > 0) {
        throw new Error('FAILED: a secret appeared in the service logs.');
      }
      console.log('ok   no password or token appears in the service logs');
      console.log('Smoke check passed.');
    } finally {
      rmSync(stateFile, { force: true });
    }
  },
  status() {
    compose([...allProfiles, 'ps', '-a']);
  },
  compose(...args) {
    compose([...allProfiles, ...args]);
  },
  down() {
    compose([...allProfiles, 'down']);
    console.log(
      'Stopped. Data volumes were kept. To erase everything: npm run deploy:compose -- down -v',
    );
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, ...args] = process.argv.slice(2);
  const command = commands[name];
  if (!command) {
    console.error(
      `Usage: node scripts/deploy/deploy.mjs <${Object.keys(commands).join('|')}>`,
    );
    process.exit(2);
  }
  try {
    await command(...args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Command failed.');
    process.exit(1);
  }
}
