/**
 * Restores audio that was recorded while the server could not be reached and
 * was still waiting for confirmation when the recording ended: the app
 * crashed or quit, or the offline limit passed (ADR 024). The server is asked
 * where recording stopped. Audio from after that is deleted. The rest becomes
 * ordinary saved chunks, which the upload queue sends.
 */
import type { OwnAttendance } from '@tracemate/contracts';
import { samplesPerMillisecond } from '../../recorder';
import { resolution, type ReadAttendance } from './meeting-end';
import type {
  HeldSession,
  RecordingStore,
  RestoredChunk,
} from './recording-store';

export interface HeldRecoveryReport {
  /** `kept`: nothing is written out. It still waits, or the purge removes it. */
  outcome: 'restored' | 'kept' | 'failed';
  chunks: number;
  trimmed: number;
  dropped: number;
}

interface HeldRecoveryOptions {
  store: Pick<
    RecordingStore,
    'heldSessions' | 'heldChunks' | 'restoreChunk' | 'discardHeld'
  >;
  owner: () => Promise<{ apiOrigin: string; accountId: string } | null>;
  readAttendance: ReadAttendance;
  encode: (samples: Int16Array) => Uint8Array;
  onRestored: (sessionId: string) => void;
  log?: (report: HeldRecoveryReport) => void;
}

const readTimeoutMs = 5_000;

/** The last offset verifiably before the end, as in the recorder's own cut. */
function cutOf(held: HeldSession, attendance: OwnAttendance | null) {
  const end = attendance && resolution(held.windowStartedAt, attendance);
  if (end?.kind !== 'ended') return null;
  return Math.max(
    0,
    Math.floor(
      Date.parse(end.endedAt) -
        Date.parse(held.startedAt) -
        held.clockUncertaintyMs,
    ),
  );
}

export function createHeldRecovery({
  store,
  owner,
  readAttendance,
  encode,
  onRestored,
  log,
}: HeldRecoveryOptions) {
  let queue: Promise<void> = Promise.resolve();

  async function restore(held: HeldSession, cutMs: number | null) {
    const report = { chunks: 0, trimmed: 0, dropped: 0 };
    for (const chunk of store.heldChunks(held.sessionId)) {
      const keepMs =
        cutMs === null
          ? chunk.durationMs
          : Math.min(chunk.durationMs, cutMs - chunk.startOffsetMs);
      if (keepMs <= 0) {
        report.dropped += 1;
        continue;
      }
      let next: RestoredChunk = chunk;
      if (keepMs < chunk.durationMs) {
        const samples = chunk.samples.slice(0, keepMs * samplesPerMillisecond);
        next = { ...chunk, durationMs: keepMs, samples };
        report.trimmed += 1;
      }
      await store.restoreChunk(held, next, encode(next.samples));
      report.chunks += 1;
    }
    store.discardHeld(held.sessionId, cutMs);
    return report;
  }

  async function run(participantId?: string): Promise<void> {
    const account = await owner();
    if (!account) return;
    const sessions = await store.heldSessions({ ...account, participantId });
    for (const held of sessions) {
      const nothing = { chunks: 0, trimmed: 0, dropped: 0 };
      try {
        const read = await readAttendance(
          held.meetingId,
          readTimeoutMs,
          new AbortController().signal,
        );
        const current = await owner();
        if (current?.accountId !== account.accountId) return;
        // The Leader deleted the meeting (ADR 043). The local purge removes
        // this audio, so none of it is written out first.
        if (!read.ok && read.error.kind === 'gone') {
          log?.({ outcome: 'kept', ...nothing });
          continue;
        }
        // Another answer that will not change keeps the audio on this
        // computer. The API decides what it still accepts.
        const final =
          read.ok ||
          read.error.kind === 'forbidden' ||
          read.error.kind === 'not-found';
        // A new recording is about to open for this participant. Its chunks
        // upload after these, so these cannot wait any longer.
        if (!final && participantId === undefined) {
          log?.({ outcome: 'kept', ...nothing });
          continue;
        }
        const report = await restore(
          held,
          cutOf(held, read.ok ? read.value : null),
        );
        log?.({ outcome: 'restored', ...report });
        onRestored(held.sessionId);
      } catch {
        // The rows stay. The next reconnect or launch tries again.
        log?.({ outcome: 'failed', ...nothing });
      }
    }
  }

  return {
    /**
     * One run at a time. With a participant, every waiting chunk of theirs is
     * settled before this resolves, unless the disk refuses. Never throws.
     */
    recover(participantId?: string): Promise<void> {
      queue = queue.then(() => run(participantId)).catch(() => undefined);
      return queue;
    },
  };
}
