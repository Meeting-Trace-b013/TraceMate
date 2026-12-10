import { aborted } from 'node:util';
import type { ProcessingStage } from '@tracemate/contracts';
import type { ApiDatabase } from '../../db/connection.js';
import type { AudioStorage } from '../recordings/storage.js';
import { createProcessingQueue } from './queue.js';
import {
  assertLease,
  claimJob,
  dueJobs,
  failAttempt,
  finishStage,
  loadCheckpoints,
  loadInputs,
  renewLease,
  reportCheckpoint,
  stages,
  type CheckpointPayload,
  type WorkerFailureCode,
} from './store.js';

type FrozenInput = Awaited<ReturnType<typeof loadInputs>>[number];
export type WorkerInput = {
  chunk: Omit<FrozenInput['chunk'], 'storageKey'>;
  session: FrozenInput['session'];
  readAudio: () => Promise<Buffer>;
};

interface StageContext {
  jobId: string;
  speechSettings: Lease['speechSettings'];
  signal: AbortSignal;
  inputs: WorkerInput[];
  checkpoints: Awaited<ReturnType<typeof loadCheckpoints>>;
  report: (
    progress: number,
    checkpoint?: { key: string; payload: CheckpointPayload },
  ) => Promise<void>;
}

export type StageHandler = (context: StageContext) => Promise<void>;
export type StageHandlers = Partial<Record<ProcessingStage, StageHandler>>;

export class StageError extends Error {
  constructor(
    readonly code: WorkerFailureCode,
    readonly retryable: boolean,
  ) {
    super(code);
  }
}

type Lease = NonNullable<Awaited<ReturnType<typeof claimJob>>>;
type ReadAudio = (input: FrozenInput, lease: Lease) => Promise<Buffer>;

export const prepareInputs: StageHandler = async ({
  inputs,
  report,
  signal,
  checkpoints,
}) => {
  const verified = new Set(
    checkpoints
      .filter(({ stage }) => stage === 'preparing')
      .map(({ key }) => key),
  );
  for (const [index, input] of inputs.entries()) {
    signal.throwIfAborted();
    const key = `${input.chunk.sessionId}/${input.chunk.sequence}`;
    if (verified.has(key)) continue;
    await input.readAudio();
    await report((index + 1) / inputs.length, { key, payload: true });
  }
};

export function readWorkerAudio(
  database: ApiDatabase,
  getStorage: () => AudioStorage | undefined,
): ReadAudio {
  return async ({ chunk }, lease) => {
    try {
      return await database.transaction(async (tx) => {
        await assertLease(tx, lease);
        const storage = getStorage();
        if (!storage) throw new Error('Audio storage is unavailable.');
        await storage.assertOwned(tx);
        const bytes = await storage.readVerified(
          chunk.storageKey,
          chunk.byteLength,
          chunk.sha256,
        );
        await assertLease(tx, lease);
        return bytes;
      });
    } catch {
      throw new StageError('audio_unavailable', true);
    }
  };
}

export interface CoordinatorOptions {
  pollMs?: number;
  leaseMs?: number;
  retryBaseMs?: number;
  stageTimeoutMs?: number;
}

export function createCoordinator(
  database: ApiDatabase,
  queue: ReturnType<typeof createProcessingQueue>,
  handlers: StageHandlers,
  readAudio: ReadAudio,
  warn: () => void,
  {
    pollMs = 500,
    leaseMs = 30_000,
    retryBaseMs = 2_000,
    stageTimeoutMs = 15 * 60_000,
  }: CoordinatorOptions = {},
) {
  const stopSignal = new AbortController();
  const supported = stages.filter((stage) => handlers[stage]);
  let nextStage = 0;
  let timer: NodeJS.Timeout | undefined;
  let iteration: Promise<void> | undefined;

  async function runStage(lease: Lease) {
    const ownership = new AbortController();
    const signal = AbortSignal.any([
      stopSignal.signal,
      ownership.signal,
      AbortSignal.timeout(stageTimeoutMs),
    ]);
    let renewal: Promise<void> | undefined;
    const heartbeat = setInterval(() => {
      if (renewal || signal.aborted) return;
      renewal = renewLease(database, lease, leaseMs)
        .then((renewed) => {
          if (!renewed) ownership.abort();
        })
        .catch(() => {
          ownership.abort();
          warn();
        })
        .finally(() => {
          renewal = undefined;
        });
    }, leaseMs / 3);
    heartbeat.unref();

    try {
      const inputs = await loadInputs(database, lease);
      if (inputs.length === 0) throw new StageError('audio_unavailable', false);
      const checkpoints = await loadCheckpoints(database, lease);
      signal.throwIfAborted();
      const work = handlers[lease.stage]!({
        jobId: lease.jobId,
        speechSettings: lease.speechSettings,
        signal,
        checkpoints,
        inputs: inputs.map(({ chunk: { storageKey, ...chunk }, session }) => ({
          chunk,
          session,
          readAudio: async () => {
            signal.throwIfAborted();
            return readAudio(
              { chunk: { ...chunk, storageKey }, session },
              lease,
            );
          },
        })),
        report: async (progress, checkpoint) => {
          signal.throwIfAborted();
          if (
            checkpoint &&
            (checkpoint.key.length === 0 || checkpoint.key.length > 200)
          )
            throw new RangeError('Invalid processing checkpoint key.');
          if (
            !(await reportCheckpoint(database, lease, progress, checkpoint))
          ) {
            ownership.abort();
            signal.throwIfAborted();
          }
        },
      });
      await Promise.race([work, aborted(signal, ownership)]);
      signal.throwIfAborted();
      await finishStage(database, lease);
    } catch (error) {
      if (stopSignal.signal.aborted || ownership.signal.aborted) return;
      const failure =
        error instanceof StageError
          ? error
          : new StageError('worker_failed', true);
      await failAttempt(
        database,
        lease,
        failure.code,
        failure.retryable,
        retryBaseMs,
      );
    } finally {
      ownership.abort();
      clearInterval(heartbeat);
      await renewal;
    }
  }

  async function tick() {
    if (!queue.ready || !supported.length || stopSignal.signal.aborted) return;
    const due = await dueJobs(database, supported);
    for (const stage of supported) {
      const jobs = due.filter((job) => job.stage === stage);
      if (jobs.length) await queue.publish(stage, jobs);
    }
    for (let count = 0; count < supported.length; count++) {
      const stage = supported[nextStage]!;
      nextStage = (nextStage + 1) % supported.length;
      if (stopSignal.signal.aborted) return;
      const id = await queue.take(stage);
      if (!id || stopSignal.signal.aborted) continue;
      const lease = await claimJob(database, id, [stage], leaseMs);
      if (lease) return runStage(lease);
    }
  }

  function schedule() {
    if (stopSignal.signal.aborted) return;
    timer = setTimeout(() => {
      iteration = tick().catch(warn).finally(schedule);
    }, pollMs);
    timer.unref();
  }

  return {
    start() {
      queue.start();
      schedule();
    },
    async close() {
      stopSignal.abort();
      clearTimeout(timer);
      queue.close();
      // Worker handlers receive AbortSignal and normally stop immediately.
      // Stop renewing any outstanding lease even if a handler ignores it.
      if (iteration) {
        const timeout = AbortSignal.timeout(2_000);
        await Promise.race([
          iteration,
          new Promise<void>((resolve) =>
            timeout.addEventListener('abort', () => resolve(), { once: true }),
          ),
        ]);
      }
    },
  };
}
