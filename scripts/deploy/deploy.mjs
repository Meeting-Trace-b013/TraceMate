/* global AbortSignal, console, fetch, setTimeout, URL */

// Small cross-platform helper for the leader-hosted server (Task 2.6, ADR 019).
// It wraps Docker Compose. Backup and restore verification use backup.mjs.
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
const serverFile = fileURLToPath(
  new URL('../../infra/docker-compose.server.yml', import.meta.url),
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
const allProfiles = ['--profile', 'server', '--profile', 'stable'];
const quickProject = 'tracemate-quick-dev';
const quickFile = fileURLToPath(
  new URL('../../infra/docker-compose.quick.yml', import.meta.url),
);
const quickEnvFile = fileURLToPath(
  new URL('../../infra/.env.quick', import.meta.url),
);
const quickPort = '3227';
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
  // An absent token only leaves the private worker API off. A set but weak one
  // would silently do the same, so it is reported here.
  if (
    values.WORKER_API_TOKEN &&
    !/^[A-Za-z0-9_-]{32,}$/.test(values.WORKER_API_TOKEN)
  ) {
    problems.push(
      'WORKER_API_TOKEN must be at least 32 characters of letters, digits, "_" or "-". Delete the line and run npm run deploy:up to generate one.',
    );
  }
  if (stable) {
    if (!values.TUNNEL_TOKEN)
      problems.push('TUNNEL_TOKEN is required for the stable tunnel.');
    if (
      !/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(
        values.TUNNEL_HOSTNAME ?? '',
      ) ||
      values.TUNNEL_HOSTNAME.endsWith('.trycloudflare.com')
    ) {
      problems.push(
        'TUNNEL_HOSTNAME must be the Access-protected hostname on your domain.',
      );
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.TUNNEL_ACCESS_TEAM ?? '')) {
      problems.push(
        'TUNNEL_ACCESS_TEAM must be your Cloudflare Zero Trust organization name.',
      );
    }
  }
  return problems;
}

/** A worker token: 32 random bytes as 43 URL-safe characters. */
export function generateWorkerToken() {
  return randomBytes(32).toString('base64url');
}

/**
 * Adds WORKER_API_TOKEN only when the text has none (a missing line or an
 * empty value). A token that is already set, and every other line, stay exactly
 * as they are, so rerunning the script never rotates a secret.
 */
export function ensureWorkerToken(text, generate = generateWorkerToken) {
  const line = /^WORKER_API_TOKEN=(.*)$/m;
  const found = line.exec(text);
  if (found && found[1].trim() !== '') return { text, generated: false };
  const entry = `WORKER_API_TOKEN=${generate()}`;
  if (found) return { text: text.replace(line, () => entry), generated: true };
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  return { text: `${text}${separator}${entry}\n`, generated: true };
}

/** Adds a worker token to an existing env file if it lacks one. Never prints it. */
export function ensureWorkerTokenInFile(file) {
  if (!existsSync(file)) return;
  const { text, generated } = ensureWorkerToken(readFileSync(file, 'utf8'));
  if (!generated) return;
  writeFileSync(file, text);
  console.log(`Generated WORKER_API_TOKEN in ${file.split(/[\\/]/).at(-1)}.`);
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

export async function verifyAccessGate(hostname, team, fetchImpl = fetch) {
  // Run from a host without an enrolled Cloudflare One Client session.
  const response = await fetchImpl(`https://${hostname}${healthPath}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { accept: 'application/json' },
  });
  const redirect = URL.parse(response.headers.get('location') ?? '');
  return (
    [401, 403].includes(response.status) ||
    (response.status === 302 &&
      redirect?.origin === `https://${team}.cloudflareaccess.com` &&
      redirect.pathname.startsWith('/cdn-cgi/access/login/'))
  );
}

function docker(
  args,
  { capture = false, allowFailure = false, env = process.env } = {},
) {
  const result = spawnSync('docker', args, {
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    env,
  });
  if (result.error) {
    throw new Error('Docker was not found. Install and start Docker Desktop.');
  }
  if (result.status !== 0 && !allowFailure)
    throw new Error('Docker command failed.');
  return result.stdout ?? '';
}

function compose(args, options) {
  const base = ['compose', '-p', projectName];
  if (existsSync(envFile)) base.push('--env-file', envFile);
  return docker(
    [...base, '-f', composeFile, '-f', serverFile, ...args],
    options,
  );
}

function retireLegacyQuick() {
  const running = docker(
    [
      'ps',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${projectName}`,
      '--filter',
      'label=com.docker.compose.service=tunnel-quick',
    ],
    { capture: true },
  ).trim();
  if (running) docker(['stop', ...running.split(/\s+/)]);
}

function quickConfig() {
  return existsSync(quickEnvFile)
    ? parseEnv(readFileSync(quickEnvFile, 'utf8'))
    : {};
}

function quickCompose(args, options) {
  const config = quickConfig();
  const base = ['compose', '-p', quickProject];
  if (existsSync(quickEnvFile)) base.push('--env-file', quickEnvFile);
  return docker(
    [
      ...base,
      '-f',
      composeFile,
      '-f',
      quickFile,
      '--profile',
      'server',
      '--profile',
      'quick',
      ...args,
    ],
    {
      ...options,
      env: {
        ...process.env,
        COMPOSE_PROFILES: '',
        POSTGRES_DB: 'tracemate_quick',
        POSTGRES_USER: 'tracemate_quick',
        POSTGRES_PASSWORD: config.POSTGRES_PASSWORD ?? '',
        API_PORT: config.API_PORT ?? quickPort,
        TUNNEL_TOKEN: '',
      },
    },
  );
}

function requireQuickConfig() {
  const config = quickConfig();
  if (!existsSync(quickEnvFile) || validateDeployEnv(config).length) {
    throw new Error(
      'Set a private development database password in infra/.env.quick.',
    );
  }
  const port = config.API_PORT ?? quickPort;
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error(
      'Set API_PORT in infra/.env.quick to an available port from 1024 through 65535.',
    );
  }
  return `http://127.0.0.1:${port}`;
}

function quickUrl() {
  const connector = quickCompose(
    ['ps', '-q', '--status', 'running', 'tunnel-quick'],
    { capture: true },
  ).trim();
  const url =
    connector &&
    parseTunnelUrl(
      quickCompose(['logs', '--no-color', 'tunnel-quick'], { capture: true }),
    );
  if (!url)
    throw new Error(
      'No active development tunnel URL yet. Start the tunnel and retry.',
    );
  return url;
}

async function quick(action) {
  switch (action) {
    case 'up': {
      if (!existsSync(quickEnvFile)) {
        writeFileSync(
          quickEnvFile,
          `POSTGRES_PASSWORD=${randomBytes(24).toString('base64url')}\nWORKER_API_TOKEN=${generateWorkerToken()}\nAPI_PORT=${quickPort}\n`,
          {
            flag: 'wx',
            mode: 0o600,
          },
        );
      }
      // A file from an earlier release gets a token. Nothing else in it changes.
      ensureWorkerTokenInFile(quickEnvFile);
      const origin = requireQuickConfig();
      quickCompose(['up', '-d', '--build', '--wait', 'api', 'worker']);
      await checkHealth(origin);
      console.log(`Development API is healthy at ${origin}.`);
      return;
    }
    case 'tunnel':
      await checkHealth(requireQuickConfig());
      quickCompose(['up', '-d', 'tunnel-quick']);
      console.log(
        'Development tunnel started. Run npm run deploy:quick -- url in a few seconds.',
      );
      return;
    case 'url':
      console.log(quickUrl());
      return;
    case 'status':
      quickCompose(['ps', '-a']);
      return;
    case 'down':
      quickCompose(['down']);
      console.log(
        'Development stopped. Its disposable data volumes were kept.',
      );
      return;
    default:
      throw new Error('Use: npm run deploy:quick -- up|tunnel|url|status|down');
  }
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

const commands = {
  quick,
  init() {
    if (existsSync(envFile)) {
      console.log('infra/.env.server already exists. Nothing changed.');
      return;
    }
    const template = readFileSync(envTemplate, 'utf8');
    writeFileSync(
      envFile,
      ensureWorkerToken(
        buildEnvFile(template, randomBytes(24).toString('base64url')),
      ).text,
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
    console.log(
      'Created infra/.env.server with a random database password and worker token.',
    );
  },
  async up() {
    // A file from an earlier release gets a token. Nothing else in it changes.
    ensureWorkerTokenInFile(envFile);
    requireValid();
    retireLegacyQuick();
    compose(['--profile', 'server', 'up', '-d', '--build']);
    await waitForHealth(localOrigin(), 180);
    console.log(`API is healthy at ${localOrigin()} (this computer only).`);
  },
  async tunnel(mode = 'stable') {
    if (mode !== 'stable') {
      throw new Error(
        'Staging uses only the protected named tunnel. For disposable development use npm run deploy:quick -- tunnel.',
      );
    }
    retireLegacyQuick();
    const config = readConfig();
    requireValid({ stable: true });
    if (
      !(await verifyAccessGate(
        config.TUNNEL_HOSTNAME,
        config.TUNNEL_ACCESS_TEAM,
      ).catch(() => false))
    ) {
      throw new Error(
        'Configure Cloudflare Access and verify anonymous denial before connecting the origin.',
      );
    }
    let protectedRoute = false;
    try {
      compose([
        '--profile',
        'server',
        '--profile',
        'stable',
        'up',
        '-d',
        '--no-deps',
        'tunnel-stable',
      ]);
      if (
        !(await verifyAccessGate(
          config.TUNNEL_HOSTNAME,
          config.TUNNEL_ACCESS_TEAM,
        ))
      ) {
        throw new Error(
          'Anonymous access denial could not be confirmed after connecting the origin.',
        );
      }
      const connector = compose(
        [...allProfiles, 'ps', '-q', '--status', 'running', 'tunnel-stable'],
        { capture: true },
      ).trim();
      if (!connector)
        throw new Error('The named tunnel connector is not running.');
      protectedRoute = true;
      console.log(
        `Access denies anonymous health requests at https://${config.TUNNEL_HOSTNAME}.`,
      );
      console.log(
        'Confirm authorized and unauthorized team access using the deployment guide.',
      );
    } finally {
      if (!protectedRoute) compose([...allProfiles, 'stop', 'tunnel-stable']);
    }
  },
  url() {
    const hostname = readConfig().TUNNEL_HOSTNAME;
    if (!hostname)
      throw new Error('Configure TUNNEL_HOSTNAME for secure staging.');
    console.log(normalizeServerUrl(`https://${hostname}`));
  },
  async check(address) {
    const hostname = readConfig().TUNNEL_HOSTNAME;
    const origin = normalizeServerUrl(
      address ?? (hostname && `https://${hostname}`),
    );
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
        readConfig().WORKER_API_TOKEN,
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
    retireLegacyQuick();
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
