import {
  getInterruptedRecordingsChannel,
  openRecordingFolderChannel,
  type DesktopResult,
  type RecordingScope,
} from '../../bridge';
import type { InterruptedRecording } from '../../recorder';
import { isEntityId, type IpcHandler } from '../account-ipc';
import type { RecordingAccount } from '../account-service';
import { isRecordingSessionId } from './recorder-ipc';
import type { createRecordingStore } from './recording-store';

function readScope(value: unknown): RecordingScope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { meetingId, participantId } = value as Partial<RecordingScope>;
  return Object.keys(value).length === 2 &&
    isEntityId(meetingId) &&
    isEntityId(participantId)
    ? {
        meetingId: meetingId.toLowerCase(),
        participantId: participantId.toLowerCase(),
      }
    : null;
}

const invalid = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
} as const;
const signedOut = {
  ok: false,
  error: { kind: 'signed-out', message: 'Sign in to view your recordings.' },
} as const;

export function createRecordingLibraryHandlers(
  store: Pick<
    ReturnType<typeof createRecordingStore>,
    'interrupted' | 'folder'
  >,
  apiOrigin: string | null,
  getAccount: () => Promise<RecordingAccount | null>,
  openPath: (folder: string) => Promise<string>,
): Record<string, IpcHandler> {
  return {
    [getInterruptedRecordingsChannel]: async (
      input,
    ): Promise<DesktopResult<InterruptedRecording[]>> => {
      const scope = readScope(input);
      if (!scope) return invalid;
      const account = await getAccount();
      if (!account?.isCurrent() || !apiOrigin) return signedOut;
      try {
        const value = await store.interrupted({
          ...scope,
          apiOrigin,
          accountId: account.userId,
        });
        return account.isCurrent() ? { ok: true, value } : signedOut;
      } catch {
        return {
          ok: false,
          error: {
            kind: 'storage',
            message: 'TraceMate could not read interrupted recordings.',
          },
        };
      }
    },
    [openRecordingFolderChannel]: async (id): Promise<DesktopResult<null>> => {
      if (!isRecordingSessionId(id)) return invalid;
      const account = await getAccount();
      if (!account?.isCurrent() || !apiOrigin) return signedOut;
      try {
        const folder = await store.folder(
          { apiOrigin, accountId: account.userId },
          id,
        );
        if (!account.isCurrent()) return signedOut;
        if (folder && !(await openPath(folder)))
          return { ok: true, value: null };
      } catch {
        // Do not expose filesystem paths from OS errors.
      }
      return {
        ok: false,
        error: {
          kind: 'storage',
          message: 'TraceMate could not open the recording folder.',
        },
      };
    },
  };
}
