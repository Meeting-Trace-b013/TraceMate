#!/usr/bin/env node
/* global AbortSignal, clearInterval, console, fetch, process, setInterval, setTimeout */

// DEVELOPMENT ONLY. A fake processing worker for tests and manual checks of the
// private worker API (docs/api/WORKER_API.md, ADR 030). It claims one job and
// walks it through the stages with dummy checkpoints. It does no transcription,
// extraction or summary, reads no audio, and is not part of any image or
// deployment. It talks only to the worker routes: never to PostgreSQL, Redis or
// the audio volume.
//
// The worker token comes from WORKER_API_TOKEN, never from an argument, so it
// stays out of the process list and the shell history. The token is never
// printed or logged.
//
//   $env:WORKER_API_TOKEN = '<the same token the API uses>'
//   node scripts/dev/fake-worker.mjs --url http://127.0.0.1:3001 --stage-delay-ms 1500
//
// Options
//   --url <url>            Worker API base URL (default http://127.0.0.1:3001).
//   --worker-id <id>       Name for the lease (default fake-<random>).
//   --stage-delay-ms <n>   Pause per progress step (default 400).
//   --steps <n>            Progress reports per stage (default 3).
//   --fail-at <stage>      Report a failure at this stage after its first step.
//   --fail-code <code>     Failure code to report (default fake_failure).
//   --die-at <stage>       Exit abruptly in this stage: no failure report, no
//                          more heartbeats. The lease expires on its own.
//   --heartbeat-ms <n>     Heartbeat period (default: the server's advice).
//   --wait-seconds <n>     Keep polling for a job for this long (default 0).
//   --call-log <path>      Append one JSON line per request (method, route,
//                          status, stage). No token, header or body is written.
//
// Exit codes: 0 finished or reported its own failure, 2 usage, 3 no job,
// 4 lease lost, 5 unexpected response, 137 died on purpose (--die-at).

import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const stages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
];

function readOptions(argv) {
  const options = {
    url: 'http://127.0.0.1:3001',
    workerId: `fake-${randomUUID().slice(0, 8)}`,
    stageDelayMs: 400,
    steps: 3,
    failAt: undefined,
    failCode: 'fake_failure',
    dieAt: undefined,
    heartbeatMs: undefined,
    waitSeconds: 0,
    callLog: undefined,
  };
  const numeric = new Set([
    'stage-delay-ms',
    'steps',
    'heartbeat-ms',
    'wait-seconds',
  ]);
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined)
      usage(`Bad option ${flag}.`);
    const name = flag.slice(2);
    const parsed = numeric.has(name) ? Number(value) : value;
    if (numeric.has(name) && !(Number.isInteger(parsed) && parsed >= 0))
      usage(`${flag} needs a whole number.`);
    switch (name) {
      case 'url':
        options.url = value.replace(/\/+$/, '');
        break;
      case 'worker-id':
        options.workerId = value;
        break;
      case 'stage-delay-ms':
        options.stageDelayMs = parsed;
        break;
      case 'steps':
        options.steps = Math.max(1, parsed);
        break;
      case 'fail-at':
        options.failAt = value;
        break;
      case 'fail-code':
        options.failCode = value;
        break;
      case 'die-at':
        options.dieAt = value;
        break;
      case 'heartbeat-ms':
        options.heartbeatMs = parsed;
        break;
      case 'wait-seconds':
        options.waitSeconds = parsed;
        break;
      case 'call-log':
        options.callLog = value;
        break;
      default:
        usage(`Unknown option ${flag}.`);
    }
  }
  for (const stage of [options.failAt, options.dieAt])
    if (stage !== undefined && !stages.includes(stage))
      usage(`Unknown stage ${stage}. Use one of: ${stages.join(', ')}.`);
  return options;
}

function usage(message) {
  console.error(`fake-worker: ${message}`);
  console.error(
    'See the header of scripts/dev/fake-worker.mjs for the options.',
  );
  process.exit(2);
}

const options = readOptions(process.argv.slice(2));
const token = process.env.WORKER_API_TOKEN;
if (!token) usage('Set WORKER_API_TOKEN to the API worker token.');

const prefix = '/internal/v1/processing';
let lease; // { jobId, fencingToken }

function log(message) {
  console.log(`[fake-worker ${options.workerId}] ${message}`);
}

function record(method, route, status, stage) {
  if (!options.callLog) return;
  appendFileSync(
    options.callLog,
    `${JSON.stringify({ method, route, status, ...(stage ? { stage } : {}) })}\n`,
  );
}

/** Sends one request. The route is logged with the job ID left out. */
async function call(method, route, body, stage) {
  const headers = { authorization: `Bearer ${token}` };
  if (lease) {
    headers['x-worker-id'] = options.workerId;
    headers['x-fencing-token'] = String(lease.fencingToken);
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const path =
    lease && route.startsWith('/jobs/')
      ? `${prefix}/jobs/${lease.jobId}${route.slice(5)}`
      : `${prefix}${route}`;
  let response;
  try {
    response = await fetch(options.url + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    record(method, route, 0, stage);
    log(`${method} ${route} failed: no response`);
    throw new Error('network');
  }
  record(method, route, response.status, stage);
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : undefined;
  if (response.status === 409 && parsed?.code === 'lease_lost') {
    log('The lease was lost. Stopping work on this job.');
    process.exit(4);
  }
  return { status: response.status, body: parsed };
}

function expect(result, what) {
  if (result.status !== 200) {
    log(`${what} answered ${result.status} ${result.body?.code ?? ''}`);
    process.exit(5);
  }
  return result.body;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function claim() {
  const deadline = Date.now() + options.waitSeconds * 1000;
  for (;;) {
    const result = await call('POST', '/claims', {
      workerId: options.workerId,
    }).catch(() => {
      log(`Cannot reach ${options.url}. Is the worker listener running?`);
      return process.exit(5);
    });
    if (result.status === 200) return result.body;
    if (result.status !== 204) {
      log(`claim answered ${result.status} ${result.body?.code ?? ''}`);
      process.exit(5);
    }
    if (Date.now() >= deadline) {
      log('No job is waiting.');
      process.exit(3);
    }
    await sleep(1000);
  }
}

const claimed = await claim();
lease = { jobId: claimed.jobId, fencingToken: claimed.fencingToken };
log(
  `Claimed a job (attempt ${claimed.attempt}). Next stage: ${claimed.nextStage}.`,
);

const heartbeat = setInterval(
  () => {
    call('POST', '/jobs/heartbeat').catch(() => {});
  },
  options.heartbeatMs ?? claimed.heartbeatSeconds * 1000,
);

try {
  const checkpoints = expect(
    await call('GET', '/jobs/checkpoints'),
    'checkpoints',
  );
  const manifest = expect(await call('GET', '/jobs/manifest'), 'manifest');
  log(
    `Read ${manifest.chunks.length} chunk entries in ${manifest.sessions.length} sessions and ${Object.keys(checkpoints.stages).length} checkpoints.`,
  );

  const first = stages.indexOf(claimed.nextStage);
  for (const stage of stages.slice(first < 0 ? stages.length : first)) {
    expect(
      await call('POST', `/jobs/stages/${stage}/start`, undefined, stage),
      `start ${stage}`,
    );
    log(`Started ${stage}.`);
    for (let step = 1; step <= options.steps; step++) {
      await sleep(options.stageDelayMs);
      expect(
        await call(
          'POST',
          `/jobs/stages/${stage}/progress`,
          { fraction: step / options.steps },
          stage,
        ),
        `progress ${stage}`,
      );
      expect(
        await call(
          'PUT',
          `/jobs/stages/${stage}/checkpoint`,
          { data: { fake: true, stage, step } },
          stage,
        ),
        `checkpoint ${stage}`,
      );
      if (step === 1 && options.dieAt === stage) {
        log(`Dying in ${stage} without telling the server.`);
        process.exit(137);
      }
      if (step === 1 && options.failAt === stage) {
        expect(
          await call('POST', '/jobs/fail', {
            stage,
            code: options.failCode,
            message: `The fake worker failed on purpose in ${stage}.`,
          }),
          'fail',
        );
        log(`Reported a failure in ${stage}.`);
        clearInterval(heartbeat);
        process.exit(0);
      }
    }
    expect(
      await call(
        'POST',
        `/jobs/stages/${stage}/complete`,
        { checkpoint: { fake: true, stage, done: true } },
        stage,
      ),
      `complete ${stage}`,
    );
    log(`Completed ${stage}.`);
  }
  expect(await call('POST', '/jobs/complete'), 'complete');
  log('Completed the job.');
} catch (error) {
  if (error instanceof Error && error.message === 'network') {
    log('The connection to the API failed. Stopping.');
    process.exit(5);
  }
  throw error;
} finally {
  clearInterval(heartbeat);
}
