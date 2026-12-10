import {
  getUploadStatusChannel,
  networkOnlineChannel,
  retryUploadsChannel,
  type DesktopResult,
} from '../../bridge';
import type { UploadScopeInput, UploadStatus } from '../../upload';
import { isEntityId, type IpcHandler } from '../account-ipc';
import type { UploadManager } from './upload-manager';

/** Exactly the two IDs, nothing more. Lowercased so scopes compare equal. */
export function readUploadScope(value: unknown): UploadScopeInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== 2 ||
    !keys.includes('meetingId') ||
    !keys.includes('participantId') ||
    !isEntityId(record.meetingId) ||
    !isEntityId(record.participantId)
  )
    return null;
  return {
    meetingId: record.meetingId.toLowerCase(),
    participantId: record.participantId.toLowerCase(),
  };
}

const invalid = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
} as const;

/**
 * Renderer access to the upload queue: read the counts, ask for a retry, and
 * report that the network may be back. The queue only ever answers for the
 * signed-in account. Register with `registerTrustedHandlers`.
 */
export function createUploadHandlers(
  uploads: Pick<UploadManager, 'status' | 'retryNow' | 'hintNetworkOnline'>,
): Record<string, IpcHandler> {
  return {
    [getUploadStatusChannel]: async (
      value,
    ): Promise<DesktopResult<UploadStatus>> => {
      const scope = readUploadScope(value);
      return scope ? { ok: true, value: await uploads.status(scope) } : invalid;
    },
    [retryUploadsChannel]: async (
      value,
    ): Promise<DesktopResult<UploadStatus>> => {
      const scope = readUploadScope(value);
      return scope
        ? { ok: true, value: await uploads.retryNow(scope) }
        : invalid;
    },
    [networkOnlineChannel]: async (...args): Promise<DesktopResult<null>> => {
      if (args.length > 0) return invalid;
      uploads.hintNetworkOnline();
      return { ok: true, value: null };
    },
  };
}
