import {
  unwatchLiveStatusChannel,
  watchLiveStatusChannel,
  type DesktopResult,
} from '../../bridge';
import { isEntityId, type IpcHandler } from '../account-ipc';
import type { LiveStatusPoller } from './live-status-poller';

const invalid = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
} as const;

/**
 * Renderer access to the leader live status poller (Task 3.8). The renderer
 * names a meeting ID and nothing else. Main reads the API with the token it
 * holds and pushes rows back. Register with `registerTrustedHandlers`, so an
 * untrusted sender is refused before these run.
 */
export function createLiveStatusHandlers(
  poller: Pick<LiveStatusPoller, 'watch' | 'unwatch'>,
): Record<string, IpcHandler> {
  return {
    [watchLiveStatusChannel]: async (
      ...args: unknown[]
    ): Promise<DesktopResult<null>> => {
      const [meetingId] = args;
      if (args.length !== 1 || !isEntityId(meetingId)) return invalid;
      poller.watch(meetingId);
      return { ok: true, value: null };
    },
    [unwatchLiveStatusChannel]: async (
      ...args: unknown[]
    ): Promise<DesktopResult<null>> => {
      if (args.length > 0) return invalid;
      poller.unwatch();
      return { ok: true, value: null };
    },
  };
}
