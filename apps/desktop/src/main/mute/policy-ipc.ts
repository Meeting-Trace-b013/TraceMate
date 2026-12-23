import {
  getRecordingPolicyChannel,
  recordingPolicyChangedChannel,
} from '../../bridge';
import type { RecordingPolicySnapshot } from '../../recording-policy';
import type { IpcHandler } from '../account-ipc';
import { isTrustedRendererUrl } from '../permissions';

/**
 * Renderer access to the policy: read the snapshot. There is no manual Pause
 * or Resume (FR-040) and no override (ADR 042); Privacy stop goes through the
 * recorder bridge. The renderer cannot set consent or observations. Register
 * these with `registerTrustedHandlers`, which checks the sender first.
 */
export function createRecordingPolicyHandlers(
  snapshot: () => RecordingPolicySnapshot,
): Record<string, IpcHandler> {
  return {
    [getRecordingPolicyChannel]: async () => snapshot(),
  };
}

export interface PolicyTarget {
  isDestroyed(): boolean;
  getURL(): string;
  send(channel: string, snapshot: RecordingPolicySnapshot): void;
}

/**
 * Sends each snapshot only to windows showing the app's own renderer, so a
 * window that navigated elsewhere never receives control text.
 */
export function createPolicyBroadcaster(
  targets: () => readonly PolicyTarget[],
  rendererUrl: string,
): (snapshot: RecordingPolicySnapshot) => void {
  return (snapshot) => {
    for (const target of targets()) {
      if (
        !target.isDestroyed() &&
        isTrustedRendererUrl(target.getURL(), rendererUrl)
      ) {
        target.send(recordingPolicyChangedChannel, snapshot);
      }
    }
  };
}
