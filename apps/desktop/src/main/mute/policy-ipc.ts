import {
  getRecordingPolicyChannel,
  recordingIntentChannel,
  recordingOverrideChannel,
  recordingPolicyChangedChannel,
  type DesktopResult,
} from '../../bridge';
import {
  manualIntents,
  overrideActions,
  type ManualIntent,
  type OverrideAction,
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

export function isOverrideAction(value: unknown): value is OverrideAction {
  return (
    typeof value === 'string' &&
    (overrideActions as readonly string[]).includes(value)
  );
}

/**
 * Renderer access to the policy: read the snapshot, send Pause, Resume or
 * Stop, and start or end the Strict unknown-state override (Task 2.14). The
 * renderer cannot set consent, mode or observations. Register these
 * with `registerTrustedHandlers`, which checks the sender first.
 */
export function createRecordingPolicyHandlers(
  snapshot: () => RecordingPolicySnapshot,
  applyIntent: (sessionId: string, intent: ManualIntent) => IntentResult | null,
  applyOverride: (
    sessionId: string,
    action: OverrideAction,
  ) => IntentResult | null,
): Record<string, IpcHandler> {
  return {
    // Only the participant's own renderer reaches this handler, because
    // `registerTrustedHandlers` checks the sender first. A detector, the
    // browser extension channel or a web page has no path to it. The session
    // ID must match the open session, so a replayed request for an earlier
    // session is refused.
    [recordingOverrideChannel]: async (
      sessionId,
      action,
    ): Promise<DesktopResult<RecordingPolicySnapshot>> => {
      if (!isRecordingSessionId(sessionId) || !isOverrideAction(action)) {
        return {
          ok: false,
          error: { kind: 'invalid-input', message: 'The request is invalid.' },
        };
      }
      const result = applyOverride(sessionId, action);
      return result?.accepted
        ? { ok: true, value: result.snapshot }
        : {
            ok: false,
            error: {
              kind: 'conflict',
              message: result
                ? 'The override cannot change right now.'
                : 'This recording session has ended.',
            },
          };
    },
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
