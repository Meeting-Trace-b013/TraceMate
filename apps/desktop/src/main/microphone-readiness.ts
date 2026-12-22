/**
 * Microphone readiness for the meeting panel (FR-039). The meeting room tells
 * main whether this computer has an input device; main adds the OS
 * permission and reports one word for the person's own attendance. Nothing
 * here opens the microphone, and no device name leaves the renderer.
 */
import type { MicrophoneReadiness } from '@tracemate/contracts';
import {
  reportMicrophoneReadinessChannel,
  type DesktopResult,
  type MicrophoneAccessStatus,
} from '../bridge';
import { isEntityId, type IpcHandler } from './account-ipc';
import type { UploadAccount } from './account-service';
import type { ApiTransport } from './api-client';

export const microphoneReportTimeoutMs = 3_000;

/**
 * A permission the OS refuses, restricts or has not yet given reads as
 * no_permission, because capture could not start without the person. An OS
 * that does not gate the microphone (`unknown`) counts as allowed.
 */
export function microphoneReadiness(
  permission: MicrophoneAccessStatus,
  deviceAvailable: boolean,
): MicrophoneReadiness {
  if (
    permission === 'denied' ||
    permission === 'restricted' ||
    permission === 'not-determined'
  )
    return 'no_permission';
  return deviceAvailable ? 'ready' : 'no_device';
}

export interface MicrophoneReadinessOptions {
  transport: ApiTransport;
  account: () => Promise<UploadAccount | null>;
  permission: () => MicrophoneAccessStatus;
}

const invalid: DesktopResult<null> = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
};

export function createMicrophoneReadinessHandlers({
  transport,
  account,
  permission,
}: MicrophoneReadinessOptions): Record<string, IpcHandler> {
  return {
    [reportMicrophoneReadinessChannel]: async (
      ...args: unknown[]
    ): Promise<DesktopResult<null>> => {
      const [meetingId, deviceAvailable] = args;
      if (
        args.length !== 2 ||
        !isEntityId(meetingId) ||
        typeof deviceAvailable !== 'boolean'
      )
        return invalid;
      const current = await account();
      if (!current?.isCurrent())
        return {
          ok: false,
          error: { kind: 'signed-out', message: 'Sign in again.' },
        };
      const response = await transport({
        method: 'PUT',
        path: `/api/v1/meetings/${encodeURIComponent(meetingId)}/participants/me/microphone`,
        token: current.accessToken,
        body: {
          microphone: microphoneReadiness(permission(), deviceAvailable),
        },
        timeoutMs: microphoneReportTimeoutMs,
      });
      if (response.kind === 'ok') return { ok: true, value: null };
      if (response.kind === 'error' && response.status === 401) {
        await current.reject();
        return {
          ok: false,
          error: { kind: 'signed-out', message: 'Sign in again.' },
        };
      }
      // The panel reads a missing report as unknown, so a failure only
      // waits for the next one. Nothing about it reaches a log.
      return {
        ok: false,
        error: {
          kind: response.kind === 'error' ? 'server-unavailable' : 'network',
          message: 'TraceMate could not report the microphone.',
        },
      };
    },
  };
}
