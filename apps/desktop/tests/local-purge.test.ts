import { describe, expect, it, vi } from 'vitest';
import type { DesktopResult } from '../src/bridge';
import { createLocalPurge } from '../src/main/upload/local-purge';
import type { UploadJournal } from '../src/main/upload/upload-journal';
import { meetingId, participantId, sessionId, userId } from './fakes/api';

const origin = 'https://api.example';
const otherMeeting = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const gone: DesktopResult<unknown> = {
  ok: false,
  error: {
    kind: 'gone',
    message: 'The project Leader deleted this meeting.',
    code: 'meeting_deleted',
  },
};

function setup({
  held = [meetingId, otherMeeting],
  capturing = false,
}: { held?: string[]; capturing?: boolean } = {}) {
  const removed: { meetingId: string; notify: boolean }[] = [];
  const notices: { meetingId: string; removedAt: string }[] = [];
  const journal = {
    heldMeetings: vi.fn(() =>
      held.filter((id) => !removed.some((row) => row.meetingId === id)),
    ),
    scopeOfSession: vi.fn((id: string) =>
      id === sessionId
        ? { apiOrigin: origin, accountId: userId, meetingId, participantId }
        : null,
    ),
    purgeMeeting: vi.fn(
      async (_origin: string, _account: string, id: string, notify = true) => {
        if (!held.includes(id) || removed.some((row) => row.meetingId === id))
          return { sessions: 0, failedFolders: 0 };
        removed.push({ meetingId: id, notify });
        if (notify) notices.push({ meetingId: id, removedAt: 'now' });
        return { sessions: 1, failedFolders: 0 };
      },
    ),
    localRemovals: vi.fn(() => [...notices]),
    dismissLocalRemoval: vi.fn((_o: string, _a: string, id: string) => {
      const index = notices.findIndex((row) => row.meetingId === id);
      if (index >= 0) notices.splice(index, 1);
    }),
  };
  const recorder = {
    snapshot: vi.fn(() => ({
      status: capturing ? ('recording' as const) : ('idle' as const),
      session: capturing
        ? {
            sessionId,
            participantId,
            startedAt: null,
            clockUncertaintyMs: null,
            chunkDurationMs: 10_000,
          }
        : null,
    })),
    stop: vi.fn(async () => ({}) as never),
  };
  const readMeeting = vi.fn(
    async (id: string): Promise<DesktopResult<unknown>> =>
      id === meetingId ? gone : { ok: true, value: { id } },
  );
  const onChanged = vi.fn();
  const log = vi.fn();
  const purge = createLocalPurge({
    apiOrigin: origin,
    journal: async () => journal as unknown as UploadJournal,
    account: async () => ({ userId, isCurrent: () => true }),
    readMeeting,
    recorder: recorder as never,
    onChanged,
    log,
  });
  return { purge, journal, recorder, readMeeting, onChanged, log, removed };
}

describe('local removal of a deleted meeting (FR-048, ADR 043)', () => {
  it('removes only the meetings the server says are gone, and tells the renderer', async () => {
    const t = setup();
    await t.purge.check(null);
    expect(t.readMeeting).toHaveBeenCalledTimes(2);
    expect(t.removed).toEqual([{ meetingId, notify: true }]);
    expect(t.onChanged).toHaveBeenCalledTimes(1);
    expect(t.log).toHaveBeenCalledWith({
      event: 'meeting_removed',
      sessions: 1,
      failedFolders: 0,
    });
    await expect(t.purge.removals()).resolves.toEqual({
      ok: true,
      value: [{ meetingId, removedAt: 'now' }],
    });
    await expect(t.purge.dismiss(meetingId.toUpperCase())).resolves.toEqual({
      ok: true,
      value: null,
    });
    await expect(t.purge.removals()).resolves.toEqual({ ok: true, value: [] });
  });

  it('asks only about the named meeting, and only when this computer holds it', async () => {
    const t = setup({ held: [otherMeeting] });
    await t.purge.check(meetingId);
    expect(t.readMeeting).not.toHaveBeenCalled();
    await t.purge.check(otherMeeting.toUpperCase());
    expect(t.readMeeting).toHaveBeenCalledWith(otherMeeting);
    expect(t.removed).toEqual([]);
  });

  it('keeps everything when the server cannot be read', async () => {
    const t = setup();
    t.readMeeting.mockImplementation(async () => ({
      ok: false,
      error: { kind: 'network', message: 'offline' },
    }));
    await t.purge.check(null);
    expect(t.journal.purgeMeeting).not.toHaveBeenCalled();
  });

  it('stops capture on the deleted meeting before its rows go', async () => {
    const t = setup({ capturing: true });
    await t.purge.meetingDeleted(meetingId);
    expect(t.recorder.stop).toHaveBeenCalledWith(
      'authorization-lost',
      sessionId,
    );
    expect(t.recorder.stop.mock.invocationCallOrder[0]).toBeLessThan(
      t.journal.purgeMeeting.mock.invocationCallOrder[0]!,
    );
  });

  it('leaves capture on another meeting alone', async () => {
    const t = setup({ capturing: true });
    await t.purge.meetingDeleted(otherMeeting);
    expect(t.recorder.stop).not.toHaveBeenCalled();
    expect(t.removed).toEqual([{ meetingId: otherMeeting, notify: true }]);
  });

  it('gives no notice to the person deleting it, even when a signal comes first', async () => {
    const t = setup();
    const release = t.purge.deletingHere(meetingId);
    await t.purge.check(meetingId);
    release();
    expect(t.removed).toEqual([{ meetingId, notify: false }]);
    expect(t.onChanged).not.toHaveBeenCalled();
    await t.purge.meetingDeleted(meetingId, { quiet: true });
    expect(t.journal.purgeMeeting).toHaveBeenCalledTimes(2);
    expect(t.onChanged).not.toHaveBeenCalled();
  });

  it('removes every gone meeting quietly for the person deleting the project (FR-050)', async () => {
    const t = setup();
    t.readMeeting.mockImplementation(async () => gone);
    await t.purge.check(null, { quiet: true });
    expect(t.removed).toEqual([
      { meetingId, notify: false },
      { meetingId: otherMeeting, notify: false },
    ]);
    expect(t.onChanged).not.toHaveBeenCalled();
  });

  it('keeps a project deletion quiet while it runs, even when a signal checks first', async () => {
    const t = setup();
    const release = t.purge.deletingProjectHere();
    await t.purge.check(null);
    release();
    release();
    expect(t.removed).toEqual([{ meetingId, notify: false }]);
    expect(t.onChanged).not.toHaveBeenCalled();
    // Once released, another deletion is told as usual.
    t.readMeeting.mockImplementation(async () => gone);
    await t.purge.check(otherMeeting);
    expect(t.removed).toContainEqual({ meetingId: otherMeeting, notify: true });
  });

  it('does nothing without a signed-in account', async () => {
    const t = setup();
    const purge = createLocalPurge({
      apiOrigin: origin,
      journal: async () => t.journal as unknown as UploadJournal,
      account: async () => null,
      readMeeting: t.readMeeting,
      recorder: t.recorder as never,
    });
    await purge.check(null);
    await purge.meetingDeleted(meetingId);
    expect(t.journal.purgeMeeting).not.toHaveBeenCalled();
    await expect(purge.removals()).resolves.toEqual({ ok: true, value: [] });
  });
});
