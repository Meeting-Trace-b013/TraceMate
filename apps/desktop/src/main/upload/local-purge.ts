/**
 * Discards this computer's copy of a meeting the project Leader deleted
 * (FR-048, ADR 043): its recording journal rows, upload queue, Privacy stop
 * and audio files. It runs when the server answers 410 `meeting_deleted` to
 * any call about the meeting, and when a meetings signal names a meeting this
 * computer still holds and the server says it is gone. Nothing runs for an
 * archived project or a removed member: only a deletion discards audio. A
 * deleted project (FR-050) reaches it as a projects signal, which checks
 * every meeting held here.
 *
 * It logs counts and reason codes only: never a title, path or audio.
 */
import type { DesktopResult, LocalRemoval } from '../../bridge';
import type { RecorderService } from '../recorder/recorder-service';
import type { UploadJournal } from './upload-journal';

export interface LocalPurgeAccount {
  userId: string;
  isCurrent(): boolean;
}

export type LocalPurgeLogEvent =
  | { event: 'meeting_removed'; sessions: number; failedFolders: number }
  | { event: 'removal_failed' };

export interface LocalPurgeOptions {
  /** The pinned API origin. Null disables the purge. */
  apiOrigin: string | null;
  journal: () => Promise<UploadJournal>;
  account: () => Promise<LocalPurgeAccount | null>;
  /** Reads the meeting from the server. A deleted one fails as `gone`. */
  readMeeting: (meetingId: string) => Promise<DesktopResult<unknown>>;
  recorder: Pick<RecorderService, 'snapshot' | 'stop'>;
  /** A removal notice was added or dismissed. */
  onChanged?: () => void;
  log?: (event: LocalPurgeLogEvent) => void;
}

export interface LocalPurge {
  /**
   * The server said the meeting is gone. Removes it here. `quiet` leaves no
   * notice: the person deleted it themselves.
   */
  meetingDeleted(
    meetingId: string,
    options?: { quiet?: boolean },
  ): Promise<void>;
  /**
   * Asks the server about one held meeting, or about every one (null), and
   * removes each that is gone. A failed read changes nothing. `quiet` leaves
   * no notice: the person deleted the project themselves.
   */
  check(meetingId: string | null, options?: { quiet?: boolean }): Promise<void>;
  /**
   * This person is deleting the meeting now. Until the returned release, a
   * removal of it leaves no notice, even one a realtime signal starts first.
   */
  deletingHere(meetingId: string): () => void;
  /**
   * This person is deleting a whole project now (FR-050). Until the returned
   * release, no removal leaves a notice.
   */
  deletingProjectHere(): () => void;
  removals(): Promise<DesktopResult<LocalRemoval[]>>;
  dismiss(meetingId: string): Promise<DesktopResult<null>>;
}

const storageError = {
  ok: false,
  error: {
    kind: 'storage',
    message: 'Recordings on this computer are unavailable.',
  },
} as const;

export function createLocalPurge(options: LocalPurgeOptions): LocalPurge {
  const { apiOrigin, recorder } = options;
  const log = options.log ?? (() => {});
  const running = new Map<string, Promise<void>>();
  const deletingHere = new Map<string, number>();
  let deletingProjects = 0;
  let checking: Promise<void> | null = null;

  async function owner() {
    if (!apiOrigin) return null;
    const account = await options.account();
    if (!account?.isCurrent()) return null;
    return { account, journal: await options.journal() };
  }

  async function remove(meetingId: string, quiet: boolean): Promise<void> {
    const found = await owner();
    if (!found) return;
    const { account, journal } = found;
    // Capture on a deleted meeting stops before its rows go, so nothing
    // writes a chunk for a session that no longer exists.
    const { status, session } = recorder.snapshot();
    if (
      session &&
      status !== 'idle' &&
      journal.scopeOfSession(session.sessionId)?.meetingId === meetingId
    )
      await recorder.stop('authorization-lost', session.sessionId);
    const result = await journal.purgeMeeting(
      apiOrigin!,
      account.userId,
      meetingId,
      !quiet,
    );
    if (result.sessions === 0) return;
    log({ event: 'meeting_removed', ...result });
    if (!quiet) options.onChanged?.();
  }

  function meetingDeleted(
    id: string,
    { quiet = false }: { quiet?: boolean } = {},
  ): Promise<void> {
    const meetingId = id.toLowerCase();
    const current = running.get(meetingId);
    if (current) return current;
    const job = remove(
      meetingId,
      quiet || deletingHere.has(meetingId) || deletingProjects > 0,
    )
      .catch(() => log({ event: 'removal_failed' }))
      .finally(() => running.delete(meetingId));
    running.set(meetingId, job);
    return job;
  }

  async function checkHeld(only: string | null, quiet: boolean) {
    const found = await owner();
    if (!found) return;
    const held = found.journal.heldMeetings(apiOrigin!, found.account.userId);
    const wanted = only === null ? held : held.filter((id) => id === only);
    for (const meetingId of wanted) {
      const result = await options.readMeeting(meetingId);
      if (!result.ok && result.error.kind === 'gone')
        await meetingDeleted(meetingId, { quiet });
    }
  }

  return {
    meetingDeleted,

    deletingProjectHere() {
      deletingProjects += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        deletingProjects -= 1;
      };
    },

    deletingHere(id) {
      const meetingId = id.toLowerCase();
      deletingHere.set(meetingId, (deletingHere.get(meetingId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (deletingHere.get(meetingId) ?? 1) - 1;
        if (left > 0) deletingHere.set(meetingId, left);
        else deletingHere.delete(meetingId);
      };
    },

    async check(meetingId, { quiet = false } = {}) {
      const only = meetingId === null ? null : meetingId.toLowerCase();
      // One check at a time; a later one waits for it, then runs.
      const previous = checking ?? Promise.resolve();
      const next = previous
        .then(() => checkHeld(only, quiet))
        .catch(() => log({ event: 'removal_failed' }));
      checking = next;
      await next;
      if (checking === next) checking = null;
    },

    async removals() {
      try {
        const found = await owner();
        if (!found) return { ok: true, value: [] };
        return {
          ok: true,
          value: found.journal.localRemovals(apiOrigin!, found.account.userId),
        };
      } catch {
        return storageError;
      }
    },

    async dismiss(meetingId) {
      try {
        const found = await owner();
        if (found) {
          found.journal.dismissLocalRemoval(
            apiOrigin!,
            found.account.userId,
            meetingId.toLowerCase(),
          );
          options.onChanged?.();
        }
        return { ok: true, value: null };
      } catch {
        return storageError;
      }
    },
  };
}
