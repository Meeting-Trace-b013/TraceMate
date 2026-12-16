/* global AbortSignal, fetch, URL */
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const repo = fileURLToPath(new URL('../../', import.meta.url));

export async function loopbackPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

export function privateBinding(address) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return (
    address === '127.0.0.1' ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

export function createStack(directory, kind, bind = '127.0.0.1', port = 0) {
  if (
    !['acceptance', 'backup-test'].includes(kind) ||
    !privateBinding(bind) ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  ) {
    throw new Error(
      'Use a disposable project, a private IPv4 address and a valid port.',
    );
  }
  const config = {
    project: `tracemate-${kind}-${randomBytes(6).toString('hex')}`,
    bind,
    port,
    password: randomBytes(24).toString('hex'),
  };
  writeFileSync(join(directory, 'stack.json'), JSON.stringify(config), {
    flag: 'wx',
    mode: 0o600,
  });
  writeFileSync(join(directory, 'compose.env'), '', {
    flag: 'wx',
    mode: 0o600,
  });
  return loadStack(directory);
}

export function loadStack(directory) {
  const config = JSON.parse(
    readFileSync(join(directory, 'stack.json'), 'utf8'),
  );
  if (
    !/^tracemate-(acceptance|backup-test)-[a-f0-9]{12}$/.test(config.project) ||
    !privateBinding(config.bind) ||
    !Number.isInteger(config.port) ||
    config.port < 0 ||
    config.port > 65535 ||
    !/^[a-f0-9]{48}$/.test(config.password)
  ) {
    throw new Error('Invalid disposable stack configuration.');
  }
  const options = {
    cwd: repo,
    env: {
      ...process.env,
      COMPOSE_PROFILES: '',
      TRACEMATE_ACCEPTANCE_BIND: config.bind,
      TRACEMATE_ACCEPTANCE_PORT: String(config.port),
      API_LOG_LEVEL: 'info',
      POSTGRES_DB: 'tracemate_acceptance',
      POSTGRES_USER: 'tracemate_acceptance',
      POSTGRES_PASSWORD: config.password,
      TUNNEL_TOKEN: '',
    },
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 2_000_000,
    windowsHide: true,
  };
  const prefix = [
    'compose',
    '--env-file',
    join(directory, 'compose.env'),
    '-p',
    config.project,
    '-f',
    'infra/docker-compose.yml',
    '-f',
    'infra/docker-compose.acceptance.yml',
    '--profile',
    'server',
  ];
  function compose(args, stdio = 'inherit') {
    return execFileSync('docker', [...prefix, ...args], {
      ...options,
      stdio,
    })?.trim();
  }

  function port(service, internal) {
    const mapping = compose(['port', service, String(internal)], 'pipe');
    const host = service === 'api' ? config.bind : '127.0.0.1';
    const [address, exposed] = mapping.split(':');
    if (address !== host || !/^\d+$/u.test(exposed ?? '')) {
      throw new Error('Unexpected Docker port binding for disposable stack.');
    }
    return exposed;
  }

  return {
    project: config.project,
    /** The stack's Compose network, for a container that needs PostgreSQL. */
    network: `${config.project}_default`,
    compose,
    apiOrigin: () => `http://${config.bind}:${port('api', 3000)}`,
    databaseUrl: () =>
      `postgresql://tracemate_acceptance:${config.password}@127.0.0.1:${port('postgres', 5432)}/tracemate_acceptance`,
    /** The same database as seen from a container on the stack's network. */
    networkDatabaseUrl: () =>
      `postgresql://tracemate_acceptance:${config.password}@postgres:5432/tracemate_acceptance`,
    startDatabase: () =>
      compose([
        'up',
        '-d',
        '--wait',
        '--wait-timeout',
        '90',
        'postgres',
        'redis',
      ]),
    startApi: () =>
      compose([
        'up',
        '-d',
        '--build',
        '--wait',
        '--wait-timeout',
        '120',
        'api',
      ]),
    stop: () => compose(['down', '--volumes']),
  };
}

export async function withBackupStack(smoke) {
  const directory = mkdtempSync(join(tmpdir(), 'tracemate-acceptance-backup-'));
  try {
    // Backup stops and starts the API, so its host port must stay fixed.
    const stack = createStack(
      directory,
      'backup-test',
      '127.0.0.1',
      await loopbackPort(),
    );
    try {
      stack.startApi();
      return await smoke(stack.apiOrigin(), stack.project);
    } finally {
      stack.stop();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function requireHealth(origin) {
  const response = await fetch(`${origin}/api/v1/health`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200 || (await response.json()).status !== 'ok') {
    throw new Error('Disposable API health check failed.');
  }
}
