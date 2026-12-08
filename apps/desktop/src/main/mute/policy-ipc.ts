import {
  getRecordingPolicyChannel,
  recordingIntentChannel,
  recordingPolicyChangedChannel,
  type DesktopResult,
} from '../../bridge';
import {
  manualIntents,
  type ManualIntent,
  type RecordingPolicySnapshot,
} from '../../recording-policy';
import type { IpcHandler } from '../account-ipc';
import { isTrustedRendererUrl } from '../permissions';
import { isRecordingSessionId } from '../recorder/recorder-ipc';
import type { IntentResult } from './policy-controller';

export function isManualIntent(value: unknown): value is ManualIntent {
  return (
    typeof value === 'string' &&
    (manualIntents as readonly string[]).includes(value)
  );
}

/**
 * Renderer access to the policy: read the snapshot and send Pause, Resume or
 * Stop. The renderer cannot set consent, mode or observations. Register these
 * with `registerTrustedHandlers`, which checks the sender first.
 */
export function createRecordingPolicyHandlers(
  snapshot: () => RecordingPolicySnapshot,
  applyIntent: (sessionId: string, intent: ManualIntent) => IntentResult | null,
): Record<string, IpcHandler> {
  return {
    [getRecordingPolicyChannel]: async () => snapshot(),
    [recordingIntentChannel]: async (
      sessionId,
      intent,
    ): Promise<DesktopResult<RecordingPolicySnapshot>> => {
      if (!isRecordingSessionId(sessionId) || !isManualIntent(intent)) {
        return {
          ok: false,
          error: { kind: 'invalid-input', message: 'The request is invalid.' },
        };
      }
      const result = applyIntent(sessionId, intent);
      return result?.accepted
        ? { ok: true, value: result.snapshot }
        : {
            ok: false,
            error: {
              kind: 'conflict',
              message:
                !result || result.snapshot.manual === 'stopped'
                  ? 'This recording session has ended.'
                  : 'Recording is already in that state.',
            },
          };
    },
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
