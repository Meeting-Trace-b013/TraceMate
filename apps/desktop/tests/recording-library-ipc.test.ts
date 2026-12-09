import { describe, expect, it, vi } from 'vitest';
import {
  getInterruptedRecordingsChannel,
  openRecordingFolderChannel,
} from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import { createRecordingLibraryHandlers } from '../src/main/recorder/recording-library-ipc';
import { meetingId, participantId, userId } from './fakes/api';

const apiOrigin = 'https://recovery.example';
const rendererUrl = 'file:///app/out/renderer/index.html';
const id = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const scope = { meetingId, participantId };

function setup() {
  const account = {
    userId,
    isCurrent: vi.fn(() => true),
    isExpired: () => false,
  };
  const interrupted = vi.fn(async () => []);
  const folder = vi.fn(async (): Promise<string | null> => '/private/session');
  const openPath = vi.fn(async () => '');
  const getAccount = vi.fn(async () => account);
  const handlers = createRecordingLibraryHandlers(
    { interrupted, folder },
    apiOrigin,
    getAccount,
    openPath,
  );
  return { handlers, account, interrupted, folder, openPath, getAccount };
}

describe('recording library IPC', () => {
  it('opens only the scoped main-computed path and returns only a result', async () => {
    const { handlers, openPath, folder, interrupted } = setup();
    await expect(handlers[openRecordingFolderChannel]?.(id)).resolves.toEqual({
      ok: true,
      value: null,
    });
    expect(folder).toHaveBeenCalledWith({ accountId: userId, apiOrigin }, id);
    expect(openPath).toHaveBeenCalledWith('/private/session');
    await expect(
      handlers[getInterruptedRecordingsChannel]?.(scope),
    ).resolves.toEqual({
      ok: true,
      value: [],
    });
    expect(interrupted).toHaveBeenCalledWith({
      ...scope,
      accountId: userId,
      apiOrigin,
    });
  });

  it('rejects invalid paths and checks for a current account after async lookup', async () => {
    const { handlers, account, folder, interrupted, openPath, getAccount } =
      setup();
    await expect(
      handlers[openRecordingFolderChannel]?.('../escape'),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalid-input' },
    });
    await expect(
      handlers[getInterruptedRecordingsChannel]?.({
        ...scope,
        accountId: userId,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalid-input' },
    });
    expect(getAccount).not.toHaveBeenCalled();
    folder.mockImplementationOnce(async () => {
      account.isCurrent.mockReturnValue(false);
      return '/private/session';
    });
    await expect(
      handlers[openRecordingFolderChannel]?.(id),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(openPath).not.toHaveBeenCalled();
    await expect(
      handlers[getInterruptedRecordingsChannel]?.(scope),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(interrupted).not.toHaveBeenCalled();
  });

  it('rejects an untrusted frame before reading recovery or opening folders', () => {
    const { handlers, getAccount } = setup();
    type Frame = { url: string };
    type Event = { senderFrame: Frame; mainFrame: Frame };
    const listeners = new Map<
      string,
      (event: Event, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<Event>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      handlers,
      (event) => {
        if (
          !isTrustedIpcSender(
            event.senderFrame as never,
            event.mainFrame as never,
            rendererUrl,
          )
        ) {
          throw new Error('Untrusted frame.');
        }
      },
    );
    const frame = { url: rendererUrl };
    for (const [channel, value] of [
      [getInterruptedRecordingsChannel, scope],
      [openRecordingFolderChannel, id],
    ] as const) {
      expect(() =>
        listeners.get(channel)?.(
          { senderFrame: { ...frame }, mainFrame: frame },
          value,
        ),
      ).toThrow('Untrusted frame.');
    }
    expect(getAccount).not.toHaveBeenCalled();
  });
});
