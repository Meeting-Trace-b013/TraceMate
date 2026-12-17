import { createHash, timingSafeEqual } from 'node:crypto';
import type { ProcessingStage } from '@tracemate/contracts';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import { isUuid, sendError } from '../projects/authorization.js';
import type { AudioStorage } from '../recordings/storage.js';
import {
  createReadAdmission,
  readChunkForJob,
  type AudioReadHooks,
} from './audio-read.js';
import { publishItems, readItems } from './extraction-publish.js';
import { publishSummary, readSummary } from './summary-publish.js';
import { isRetryableLockError, isStatementTimeout } from './store.js';
import {
  publishTranscript,
  readLines,
  transcriptLimits,
} from './transcript-publish.js';
import { isProcessingStage } from './state.js';
import {
  claimJob,
  completeJob,
  completeStage,
  failJob,
  heartbeat,
  maxCheckpointBytes,
  readCheckpoints,
  readManifest,
  readTranscript,
  reportProgress,
  saveCheckpoint,
  startStage,
  sweepExpiredLeaseJobs,
  type Clock,
  type Lease,
  type WorkerResult,
  type WorkerSettings,
} from './worker-store.js';

/** Where every worker route lives. Nothing under this prefix exists on the public port. */
export const workerPrefix = '/internal/v1/processing';

const workerIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const failureCodePattern = /^[a-z][a-z0-9_]{0,63}$/;
const sequencePattern = /^(?:0|[1-9]\d{0,15})$/;

export interface WorkerApiOptions {
  token: string;
  settings: WorkerSettings;
  clock: Clock;
  /** The sweep period. Zero turns the timer off, and tests call the sweep. */
  sweepIntervalMs: number;
  /** Audio reads in flight at once. Uploads have their own slots. */
  readSlots: number;
  /** The audio storage of this process, once ready. The worker never opens its own. */
  audio: () => AudioStorage | undefined;
  /** Test seams in the audio read. Never set in production. */
  audioHooks?: AudioReadHooks;
  /** Tells the signed-in desktops that a job moved on (ADR 038). */
  events?: EventPublisher;
}

export interface WorkerApi {
  app: FastifyInstance;
  /** Expires leases once. The timer calls it, and tests call it directly. */
  sweep(): Promise<number>;
  /** Stops the timer, then closes the listener. */
  close(): Promise<void>;
}

/** Compares in constant time. Hashing first makes both inputs the same length. */
export function tokensMatch(expected: string, supplied: string): boolean {
  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(left, right);
}

function readBearer(header: unknown): string | undefined {
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  return match?.[1];
}

function readLease(request: FastifyRequest): Lease | undefined {
  const workerId = request.headers['x-worker-id'];
  const token = request.headers['x-fencing-token'];
  if (
    typeof workerId !== 'string' ||
    !workerIdPattern.test(workerId) ||
    typeof token !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(token)
  )
    return undefined;
  return { workerId, fencingToken: Number(token) };
}

function send<T>(reply: FastifyReply, result: WorkerResult<T>) {
  if (result.ok) return reply.code(result.status).send(result.body);
  return sendError(reply, result.status, result.code, result.message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The private worker listener (ADR 030, D3): a second Fastify instance in the
 * same Node process. It shares the database pool and holds only worker routes.
 * It has no JWT, no CORS and no public route, and the caller must send the
 * worker token on every request.
 */
export function buildWorkerApi(
  database: ApiDatabase,
  options: WorkerApiOptions,
  logger: FastifyBaseLogger,
): WorkerApi {
  const { settings, clock } = options;
  const app = Fastify({ loggerInstance: logger, bodyLimit: 4 * 1024 });

  app.setNotFoundHandler((_request, reply) =>
    sendError(reply, 404, 'not_found', 'Route not found.'),
  );
  app.setErrorHandler(
    (error: Error & { statusCode?: number }, request, reply) => {
      if (error.statusCode === 413)
        return sendError(
          reply,
          413,
          'payload_too_large',
          'The request body is too large.',
        );
      if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500)
        return sendError(
          reply,
          error.statusCode,
          'invalid_input',
          'The worker request is invalid.',
        );
      request.log.error('Worker request failed.');
      // A lock wait or a statement that ran out of time (the audio read sets
      // both limits) is worth retrying, so the worker is told when.
      if (isRetryableLockError(error) || isStatementTimeout(error))
        reply.header('retry-after', '2');
      return sendError(
        reply,
        503,
        'processing_unavailable',
        'Processing is unavailable. Retry shortly.',
      );
    },
  );
  // An empty body with a JSON content type is the same as no body.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_request, body, next) => {
      if (body === '') return next(null, undefined);
      try {
        next(null, JSON.parse(body as string));
      } catch {
        const error = new Error('Invalid JSON.') as Error & {
          statusCode: number;
        };
        error.statusCode = 400;
        next(error, undefined);
      }
    },
  );

  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const supplied = readBearer(request.headers.authorization);
    if (!supplied || !tokensMatch(options.token, supplied)) {
      reply.header('www-authenticate', 'Bearer');
      return sendError(
        reply,
        401,
        'worker_unauthorized',
        'A valid worker token is required.',
      );
    }
  });

  const events = options.events ?? noEvents;
  // Every worker call that changes a job announces it once it has answered
  // successfully. Reads and lease heartbeats change nothing a user can see.
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || reply.statusCode >= 300) return;
    const route = request.routeOptions.url ?? '';
    if (route.endsWith('/heartbeat')) return;
    const { jobId } = (request.params ?? {}) as { jobId?: unknown };
    if (isUuid(jobId)) events.job(jobId.toLowerCase());
  });

  /** Reads the job ID and lease from the request, or answers 400. */
  function leased(
    request: FastifyRequest,
    reply: FastifyReply,
  ): { jobId: string; lease: Lease } | undefined {
    const { jobId } = request.params as { jobId?: unknown };
    const lease = readLease(request);
    if (!isUuid(jobId) || !lease) {
      sendError(
        reply,
        400,
        'invalid_input',
        'Send a job ID, an X-Worker-Id header and an X-Fencing-Token header.',
      );
      return undefined;
    }
    return { jobId: jobId.toLowerCase(), lease };
  }

  function stageOf(
    request: FastifyRequest,
    reply: FastifyReply,
  ): ProcessingStage | undefined {
    const { stage } = request.params as { stage?: unknown };
    if (!isProcessingStage(stage)) {
      sendError(reply, 400, 'invalid_input', 'The stage name is unknown.');
      return undefined;
    }
    return stage;
  }

  const invalid = (reply: FastifyReply, message: string) =>
    sendError(reply, 400, 'invalid_input', message);

  app.post(`${workerPrefix}/claims`, async (request, reply) => {
    const body = request.body;
    const workerId = isObject(body) ? body.workerId : undefined;
    if (typeof workerId !== 'string' || !workerIdPattern.test(workerId))
      return invalid(
        reply,
        'Send a workerId of 1 to 64 letters, digits, dots, colons, hyphens or underscores.',
      );
    const claim = await claimJob(database, settings, clock(), workerId);
    if (!claim) return reply.code(204).send();
    events.job(claim.claimed.jobId);
    return { ...claim.claimed, rerunMode: claim.rerunMode, workerId };
  });

  app.post(`${workerPrefix}/jobs/:jobId/heartbeat`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    return send(
      reply,
      await heartbeat(database, settings, target.jobId, target.lease, clock()),
    );
  });

  app.get(`${workerPrefix}/jobs/:jobId/manifest`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    return send(
      reply,
      await readManifest(database, target.jobId, target.lease, clock()),
    );
  });

  // The checked audio read (ADR 030). One frozen chunk per request, never a
  // path, a range or a listing, and no HEAD route that would read the file.
  const readAdmission = createReadAdmission(options.readSlots);
  app.get(
    `${workerPrefix}/jobs/:jobId/audio/:sessionId/:sequence`,
    { exposeHeadRoute: false },
    async (request, reply) => {
      const target = leased(request, reply);
      if (!target) return;
      const params = request.params as {
        sessionId?: unknown;
        sequence?: unknown;
      };
      const sequence =
        typeof params.sequence === 'string' &&
        sequencePattern.test(params.sequence)
          ? Number(params.sequence)
          : undefined;
      if (
        !isUuid(params.sessionId) ||
        sequence === undefined ||
        !Number.isSafeInteger(sequence)
      )
        return invalid(reply, 'Send a session ID and a chunk sequence number.');
      const sessionId = params.sessionId.toLowerCase();
      const logRead = (outcome: string) =>
        request.log.info(
          { jobId: target.jobId, sessionId, sequence, outcome },
          'Audio read.',
        );

      const release = readAdmission.tryAcquire();
      if (!release) {
        logRead('busy');
        reply.header('retry-after', '1');
        return sendError(
          reply,
          429,
          'audio_read_busy',
          'Audio read capacity is busy. Retry shortly.',
        );
      }
      let handedOff = false;
      try {
        const result = await readChunkForJob(
          database,
          options.audio(),
          { jobId: target.jobId, lease: target.lease, sessionId, sequence },
          clock,
          options.audioHooks,
        );
        if (result.kind === 'rejected') {
          logRead(result.outcome);
          return sendError(reply, result.status, result.code, result.message);
        }
        logRead('served');
        // The slot is held until the response is flushed or the client leaves.
        if (reply.raw.destroyed) release();
        else reply.raw.once('close', release);
        handedOff = true;
        return reply
          .header('content-type', 'audio/flac')
          .header('content-length', result.bytes.length)
          .header('x-chunk-sha256', result.sha256)
          .header('x-chunk-duration-ms', result.durationMs)
          .header('x-chunk-start-offset-ms', result.startOffsetMs)
          .header('accept-ranges', 'none')
          .header('x-content-type-options', 'nosniff')
          .send(result.bytes);
      } catch (error) {
        logRead('error');
        throw error;
      } finally {
        if (!handedOff) release();
      }
    },
  );

  app.get(`${workerPrefix}/jobs/:jobId/checkpoints`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    return send(
      reply,
      await readCheckpoints(database, target.jobId, target.lease, clock()),
    );
  });

  // The sealed transcript for the analysis stages (ADR 035, E1).
  app.get(`${workerPrefix}/jobs/:jobId/transcript`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    return send(
      reply,
      await readTranscript(database, target.jobId, target.lease, clock()),
    );
  });

  // The lines of the synchronizing stage (ADR 033, Task 3.11). A retry
  // replaces the job's staging lines whole, until the stage completes and
  // seals them.
  app.put(
    `${workerPrefix}/jobs/:jobId/stages/synchronizing/lines`,
    { bodyLimit: transcriptLimits.bodyBytes },
    async (request, reply) => {
      const target = leased(request, reply);
      if (!target) return;
      const read = readLines(request.body);
      if (!read.ok) return invalid(reply, read.message);
      return send(
        reply,
        await publishTranscript(
          database,
          target.jobId,
          target.lease,
          clock(),
          read.lines,
        ),
      );
    },
  );

  // The items of the extracting stage (ADR 035, E2 to E4). A retry replaces
  // the job's staging items whole, until the stage completes and seals them.
  app.put(
    `${workerPrefix}/jobs/:jobId/stages/extracting/items`,
    { bodyLimit: 512 * 1024 },
    async (request, reply) => {
      const target = leased(request, reply);
      if (!target) return;
      const read = readItems(request.body);
      if (!read.ok) return invalid(reply, read.message);
      return send(
        reply,
        await publishItems(
          database,
          target.jobId,
          target.lease,
          clock(),
          read.items,
        ),
      );
    },
  );

  // The summary of the summarizing stage (ADR 033). A retry replaces the
  // job's staging summary whole, until the stage completes and seals it.
  app.put(
    `${workerPrefix}/jobs/:jobId/stages/summarizing/summary`,
    { bodyLimit: 512 * 1024 },
    async (request, reply) => {
      const target = leased(request, reply);
      if (!target) return;
      const read = readSummary(request.body);
      if (!read.ok) return invalid(reply, read.message);
      return send(
        reply,
        await publishSummary(
          database,
          target.jobId,
          target.lease,
          clock(),
          read.summary,
        ),
      );
    },
  );

  app.post(
    `${workerPrefix}/jobs/:jobId/stages/:stage/start`,
    async (request, reply) => {
      const target = leased(request, reply);
      const stage = stageOf(request, reply);
      if (!target || !stage) return;
      return send(
        reply,
        await startStage(
          database,
          settings,
          target.jobId,
          target.lease,
          clock(),
          stage,
        ),
      );
    },
  );

  app.post(
    `${workerPrefix}/jobs/:jobId/stages/:stage/progress`,
    async (request, reply) => {
      const target = leased(request, reply);
      const stage = stageOf(request, reply);
      if (!target || !stage) return;
      const body = request.body;
      const fraction = isObject(body) ? body.fraction : undefined;
      // A stage with no measure sends no fraction. Anything else must be 0 to 1.
      if (
        fraction !== undefined &&
        (typeof fraction !== 'number' ||
          !Number.isFinite(fraction) ||
          fraction < 0 ||
          fraction > 1)
      )
        return invalid(reply, 'fraction must be a number from 0 to 1.');
      return send(
        reply,
        await reportProgress(
          database,
          settings,
          target.jobId,
          target.lease,
          clock(),
          stage,
          fraction ?? 0,
        ),
      );
    },
  );

  const checkpointLimit = maxCheckpointBytes + 4 * 1024;

  app.put(
    `${workerPrefix}/jobs/:jobId/stages/:stage/checkpoint`,
    { bodyLimit: checkpointLimit },
    async (request, reply) => {
      const target = leased(request, reply);
      const stage = stageOf(request, reply);
      if (!target || !stage) return;
      const body = request.body;
      if (!isObject(body) || !('data' in body))
        return invalid(reply, 'Send {"data": <any JSON value>}.');
      if (Buffer.byteLength(JSON.stringify(body.data)) > maxCheckpointBytes)
        return sendError(
          reply,
          413,
          'checkpoint_too_large',
          `A checkpoint holds at most ${maxCheckpointBytes} bytes of JSON.`,
        );
      return send(
        reply,
        await saveCheckpoint(
          database,
          settings,
          target.jobId,
          target.lease,
          clock(),
          stage,
          body.data,
        ),
      );
    },
  );

  app.post(
    `${workerPrefix}/jobs/:jobId/stages/:stage/complete`,
    { bodyLimit: checkpointLimit },
    async (request, reply) => {
      const target = leased(request, reply);
      const stage = stageOf(request, reply);
      if (!target || !stage) return;
      const body = request.body;
      if (body !== undefined && !isObject(body))
        return invalid(reply, 'The body must be an object or empty.');
      const checkpoint =
        isObject(body) && 'checkpoint' in body
          ? { data: body.checkpoint }
          : undefined;
      if (
        checkpoint &&
        Buffer.byteLength(JSON.stringify(checkpoint.data)) > maxCheckpointBytes
      )
        return sendError(
          reply,
          413,
          'checkpoint_too_large',
          `A checkpoint holds at most ${maxCheckpointBytes} bytes of JSON.`,
        );
      return send(
        reply,
        await completeStage(
          database,
          settings,
          target.jobId,
          target.lease,
          clock(),
          stage,
          checkpoint,
        ),
      );
    },
  );

  app.post(`${workerPrefix}/jobs/:jobId/fail`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    const body = request.body;
    const message = isObject(body) ? body.message : undefined;
    if (
      !isObject(body) ||
      !isProcessingStage(body.stage) ||
      typeof body.code !== 'string' ||
      !failureCodePattern.test(body.code) ||
      typeof message !== 'string' ||
      message.trim().length < 1 ||
      message.length > 500
    )
      return invalid(
        reply,
        'Send a stage, a lower-case code of up to 64 characters and a message of 1 to 500 characters.',
      );
    return send(
      reply,
      await failJob(database, settings, target.jobId, target.lease, clock(), {
        stage: body.stage,
        code: body.code,
        message: message.trim(),
      }),
    );
  });

  app.post(`${workerPrefix}/jobs/:jobId/complete`, async (request, reply) => {
    const target = leased(request, reply);
    if (!target) return;
    return send(
      reply,
      await completeJob(
        database,
        settings,
        target.jobId,
        target.lease,
        clock(),
      ),
    );
  });

  const sweep = async () => {
    const moved = await sweepExpiredLeaseJobs(database, settings, clock());
    for (const jobId of moved) events.job(jobId);
    return moved.length;
  };
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  if (options.sweepIntervalMs > 0)
    app.addHook('onReady', async () => {
      timer = setInterval(() => {
        // One sweep at a time per instance. Other API instances skip locked rows.
        if (running) return;
        running = sweep()
          .then(() => undefined)
          .catch(() => {
            app.log.error('The lease sweep failed.');
          })
          .finally(() => {
            running = undefined;
          });
      }, options.sweepIntervalMs);
      timer.unref();
    });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    // Let a sweep that is already running finish before the pool closes.
    await running;
  });

  return { app, sweep, close: () => app.close() };
}
