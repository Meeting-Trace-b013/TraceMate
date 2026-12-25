import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { audioPurgeQueue } from '../../db/schema.js';
import type { AudioStorage } from './storage.js';

const batchSize = 100;

/**
 * Removes the audio files a deletion queued (ADR 043). The database rows are
 * already gone; each file is removed first and its queue row second, so a
 * crash between the two only repeats a removal. A file that is already gone
 * counts as removed. A failure keeps the row for the next pass. Nothing about
 * the file, its meeting or its owner is logged.
 */
export async function drainAudioPurge(
  database: ApiDatabase,
  storage: Pick<AudioStorage, 'discard'>,
  log?: Pick<FastifyBaseLogger, 'warn'>,
): Promise<{ removed: number; failed: number }> {
  let removed = 0;
  let failed = 0;
  for (;;) {
    const rows = await database
      .select({ storageKey: audioPurgeQueue.storageKey })
      .from(audioPurgeQueue)
      .orderBy(asc(audioPurgeQueue.attempts), asc(audioPurgeQueue.queuedAt))
      .limit(batchSize);
    let progressed = false;
    for (const { storageKey } of rows) {
      try {
        await storage.discard(storageKey);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          failed += 1;
          await database
            .update(audioPurgeQueue)
            .set({ attempts: sql`${audioPurgeQueue.attempts} + 1` })
            .where(eq(audioPurgeQueue.storageKey, storageKey));
          continue;
        }
      }
      await database
        .delete(audioPurgeQueue)
        .where(eq(audioPurgeQueue.storageKey, storageKey));
      removed += 1;
      progressed = true;
    }
    if (rows.length < batchSize || !progressed) break;
  }
  if (failed) log?.warn({ failed }, 'Some deleted audio could not be removed.');
  return { removed, failed };
}
