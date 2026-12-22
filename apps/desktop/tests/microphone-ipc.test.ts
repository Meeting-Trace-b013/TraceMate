import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import type { DesktopBridge, DesktopResult } from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import {
  createMicrophoneHandlers,
  createPrivacyHolds,
  type MicrophoneControl,
  type PrivacyHoldOwner,
  type PrivacyHoldStorage,
} from '../src/main/recorder/microphone-ipc';
import { deferred } from './fakes/deferred';
import { meetingId, participantId } from './fakes/api';

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(async (...args: unknown[]): Promise<unknown> => args),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
  },
}));

const rendererUrl = 'file:///app/out/renderer/index.html';
const scope = { meetingId, participantId };
const granted: DesktopResult<null> = { ok: true, value: null };

const origin = 'https://api.example';
const accountId = '11111111-1111-4111-8111-111111111111';

/** The journal's privacy_holds table, as rows of origin, account, meeting. */
function fakeJournal() {
  const rows = new Set<string>();
  const row = (...key: string[]) => JSON.stringify(key);
  const journal: PrivacyHoldStorage & { rows: Set<string> } = {
    rows,
    setPrivacyHold: vi.fn((...key: string[]) => void rows.add(row(...key))),
    privacyHeld: vi.fn((...key: string[]) => rows.has(row(...key))),
    clearPrivacyHold: vi.fn(
      (...key: string[]) => void rows.delete(row(...key)),
    ),
  };
  return journal;
}

function setup({
  journal = fakeJournal(),
  who = { apiOrigin: origin, accountId } as PrivacyHoldOwner | null,
}: {
  journal?: ReturnType<typeof fakeJournal>;
  who?: PrivacyHoldOwner | null;
} = {}) {
  const control = {
    enable: vi.fn<MicrophoneControl['enable']>(async () => granted),
    disable: vi.fn<MicrophoneControl['disable']>(async () => undefined),
  };
  const account = { current: who };
  const holds = createPrivacyHolds({
    storage: async () => journal,
    owner: async () => account.current,
  });
  const handlers = createMicrophoneHandlers(control, holds);
  const call = (channel: string, ...args: unknown[]) =>
    handlers[channel]!(...args);
  return { control, holds, handlers, call, journal, account };
}

const held = {
  ok: false,
  error: { kind: 'conflict', code: bridgeModule.privacyHoldCode },
};

describe('Privacy stop and Record again (FR-040)', () => {
  it('enables the microphone with no hold', async () => {
    const { control, call } = setup();
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toEqual(granted);
    expect(control.enable).toHaveBeenCalledWith(scope);
  });

  it('holds recording off for the meeting after Privacy stop, through any automatic start', async () => {
    const { control, holds, call } = setup();
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    expect(control.disable).toHaveBeenCalledWith(scope);
    await expect(holds.held(meetingId)).resolves.toBe(true);
    // The room reopening or a new group recording window asks again: refused
    // before any consent check, and the microphone stays closed.
    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(
        call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
      ).resolves.toMatchObject(held);
    expect(control.enable).not.toHaveBeenCalled();
    // The hold names the meeting, whatever the ID's case.
    await expect(
      call(
        bridgeModule.enableMicrophoneChannel,
        meetingId.toUpperCase(),
        participantId,
      ),
    ).resolves.toMatchObject(held);
  });

  it('holds only that meeting', async () => {
    const { control, call } = setup();
    const other = '77777777-7777-4777-8777-777777777777';
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    await expect(
      call(bridgeModule.enableMicrophoneChannel, other, participantId),
    ).resolves.toEqual(granted);
    expect(control.enable).toHaveBeenCalledWith({
      meetingId: other,
      participantId,
    });
  });

  it('lifts the hold only with Record again, then enables', async () => {
    const { control, holds, call } = setup();
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    // Leaving the room is not Record again.
    await call(bridgeModule.disableMicrophoneChannel, meetingId, participantId);
    await expect(holds.held(meetingId)).resolves.toBe(true);
    await expect(
      call(bridgeModule.recordAgainChannel, meetingId, participantId),
    ).resolves.toEqual(granted);
    await expect(holds.held(meetingId)).resolves.toBe(false);
    expect(control.enable).toHaveBeenCalledWith(scope);
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toEqual(granted);
  });

  it('closes a lease that a consent check granted after Privacy stop', async () => {
    const { control, call } = setup();
    const check = deferred<DesktopResult<null>>();
    control.enable.mockReturnValueOnce(check.promise);
    const enabling = call(
      bridgeModule.enableMicrophoneChannel,
      meetingId,
      participantId,
    );
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    expect(control.disable).toHaveBeenCalledTimes(1);
    check.resolve(granted);
    await expect(enabling).resolves.toMatchObject(held);
    // The late grant is closed again, so nothing records.
    expect(control.disable).toHaveBeenCalledTimes(2);
  });

  it('passes a refused consent check through unchanged', async () => {
    const { control, call } = setup();
    const refused: DesktopResult<null> = {
      ok: false,
      error: { kind: 'forbidden', message: 'Consent required.' },
    };
    control.enable.mockResolvedValueOnce(refused);
    await expect(
      call(bridgeModule.recordAgainChannel, meetingId, participantId),
    ).resolves.toEqual(refused);
  });

  it('keeps the hold in the journal through a restart', async () => {
    const first = setup();
    await first.call(bridgeModule.privacyStopChannel, meetingId, participantId);
    expect([...first.journal.rows]).toEqual([
      JSON.stringify([origin, accountId, meetingId]),
    ]);
    // A new run of the app reads the same journal.
    const restarted = setup({ journal: first.journal });
    await expect(
      restarted.call(
        bridgeModule.enableMicrophoneChannel,
        meetingId,
        participantId,
      ),
    ).resolves.toMatchObject(held);
    expect(restarted.control.enable).not.toHaveBeenCalled();
  });

  it('belongs to one account: another is not held, the same one is again after signing in', async () => {
    const { call, account } = setup();
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    account.current = {
      apiOrigin: origin,
      accountId: '22222222-2222-4222-8222-222222222222',
    };
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toEqual(granted);
    account.current = { apiOrigin: 'https://other.example', accountId };
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toEqual(granted);
    account.current = { apiOrigin: origin, accountId };
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toMatchObject(held);
  });

  it('keeps the microphone closed when the journal cannot be read', async () => {
    const journal = fakeJournal();
    vi.mocked(journal.privacyHeld).mockImplementation(() => {
      throw new Error('SQLITE_IOERR');
    });
    const { control, call } = setup({ journal });
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'storage' } });
    expect(control.enable).not.toHaveBeenCalled();
  });

  it('closes the microphone and holds for this run when the journal cannot be written', async () => {
    const journal = fakeJournal();
    vi.mocked(journal.setPrivacyHold).mockImplementation(() => {
      throw new Error('SQLITE_FULL');
    });
    const { control, call } = setup({ journal });
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    expect(control.disable).toHaveBeenCalledWith(scope);
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toMatchObject(held);
  });

  it('keeps the hold when Record again cannot clear it', async () => {
    const journal = fakeJournal();
    const { control, call } = setup({ journal });
    await call(bridgeModule.privacyStopChannel, meetingId, participantId);
    vi.mocked(journal.clearPrivacyHold).mockImplementation(() => {
      throw new Error('SQLITE_BUSY');
    });
    await expect(
      call(bridgeModule.recordAgainChannel, meetingId, participantId),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'storage' } });
    expect(control.enable).not.toHaveBeenCalled();
    await expect(
      call(bridgeModule.enableMicrophoneChannel, meetingId, participantId),
    ).resolves.toMatchObject(held);
  });

  it('holds from the first moment, before the account lookup finishes', async () => {
    const lookup = deferred<PrivacyHoldOwner | null>();
    const journal = fakeJournal();
    const holds = createPrivacyHolds({
      storage: async () => journal,
      owner: () => lookup.promise,
    });
    const holding = holds.hold(meetingId);
    const answer = holds.held(meetingId);
    lookup.resolve({ apiOrigin: origin, accountId });
    await holding;
    await expect(answer).resolves.toBe(true);
  });

  it.each([
    [null, participantId],
    [meetingId, 'not-an-id'],
    [{ meetingId }, participantId],
    [`${meetingId} `, participantId],
  ])(
    'refuses malformed scopes %j without touching the microphone or a hold',
    async (meeting, participant) => {
      const { control, holds, call } = setup();
      await expect(
        call(bridgeModule.enableMicrophoneChannel, meeting, participant),
      ).resolves.toMatchObject({ ok: false, error: { kind: 'invalid-input' } });
      await expect(
        call(bridgeModule.recordAgainChannel, meeting, participant),
      ).resolves.toMatchObject({ ok: false, error: { kind: 'invalid-input' } });
      await call(bridgeModule.privacyStopChannel, meeting, participant);
      await call(bridgeModule.disableMicrophoneChannel, meeting, participant);
      expect(control.enable).not.toHaveBeenCalled();
      expect(control.disable).not.toHaveBeenCalled();
      await expect(holds.held(meetingId)).resolves.toBe(false);
    },
  );
});

describe('microphone channel sender validation', () => {
  type Frame = { url: string };
  type FakeEvent = { senderFrame: Frame; sender: { mainFrame: Frame } };

  it('refuses subframes and other origins before any channel acts', async () => {
    const { control, holds, handlers } = setup();
    const listeners = new Map<
      string,
      (event: FakeEvent, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<FakeEvent>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      handlers,
      (event, action) => {
        if (
          !isTrustedIpcSender(
            event.senderFrame as never,
            event.sender.mainFrame as never,
            rendererUrl,
          )
        )
          throw new Error(`This renderer cannot ${action}.`);
      },
    );
    const app = { url: rendererUrl };
    const evil = { url: 'https://evil.example/' };
    const channels = [
      bridgeModule.enableMicrophoneChannel,
      bridgeModule.disableMicrophoneChannel,
      bridgeModule.privacyStopChannel,
      bridgeModule.recordAgainChannel,
    ];
    expect([...listeners.keys()].sort()).toEqual([...channels].sort());
    await call(bridgeModule.privacyStopChannel, app);
    for (const channel of channels) {
      const listener = listeners.get(channel)!;
      expect(() =>
        listener(
          { senderFrame: { url: rendererUrl }, sender: { mainFrame: evil } },
          meetingId,
          participantId,
        ),
      ).toThrow(new RegExp(`cannot use ${channel}`, 'u'));
      expect(() =>
        listener(
          { senderFrame: evil, sender: { mainFrame: evil } },
          meetingId,
          participantId,
        ),
      ).toThrow();
    }
    // Only the trusted Privacy stop above acted.
    expect(control.enable).not.toHaveBeenCalled();
    expect(control.disable).toHaveBeenCalledTimes(1);
    await expect(holds.held(meetingId)).resolves.toBe(true);

    async function call(channel: string, frame: Frame) {
      await listeners.get(channel)!(
        { senderFrame: frame, sender: { mainFrame: frame } },
        meetingId,
        participantId,
      );
    }
  });
});

describe('microphone preload methods', () => {
  let bridge: DesktopBridge;

  beforeEach(async () => {
    for (const mock of Object.values(electron)) mock.mockClear();
    vi.resetModules();
    await import('../src/preload/index');
    bridge = electron.exposeInMainWorld.mock.calls[0]?.[1] as DesktopBridge;
  });

  it('sends only the meeting and participant IDs', async () => {
    await bridge.privacyStop(scope);
    await bridge.recordAgain(scope);
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.privacyStopChannel, meetingId, participantId],
      [bridgeModule.recordAgainChannel, meetingId, participantId],
    ]);
  });
});
