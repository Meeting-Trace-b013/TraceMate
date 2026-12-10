import { createClient } from '@redis/client';
import type { ProcessingStage } from '@tracemate/contracts';
import { audioStorageIdentity } from '../../db/schema.js';
import type { ApiDatabase } from '../../db/connection.js';
import { isUuid } from '../projects/authorization.js';

export function createProcessingQueue(
  database: ApiDatabase,
  url: string,
  warn: () => void,
) {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 1_000 },
  });
  client.on('error', warn);

  let namespace: string | undefined;
  async function key(stage: ProcessingStage) {
    if (!namespace) {
      const [identity] = await database
        .select({ namespace: audioStorageIdentity.namespace })
        .from(audioStorageIdentity);
      if (!identity)
        throw new Error('Processing queue namespace is unavailable.');
      namespace = identity.namespace;
    }
    return `tracemate:processing:v1:${namespace}:${stage}`;
  }

  return {
    start() {
      void client.connect().catch(warn);
    },
    get ready() {
      return client.isReady;
    },
    async publish(
      stage: ProcessingStage,
      jobs: { id: string; queuedAt: Date }[],
    ) {
      const queueKey = await key(stage);
      await client.withAbortSignal(AbortSignal.timeout(1_000)).zAdd(
        queueKey,
        jobs.map(({ id, queuedAt }) => ({
          score: queuedAt.getTime(),
          value: id,
        })),
        { condition: 'NX' },
      );
    },
    async take(stage: ProcessingStage) {
      const queueKey = await key(stage);
      const job = await client
        .withAbortSignal(AbortSignal.timeout(1_000))
        .zPopMin(queueKey);
      return isUuid(job?.value) ? job.value : undefined;
    },
    close() {
      if (client.isOpen) client.destroy();
    },
  };
}
