import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DesktopError,
  DesktopResult,
  RecordingConsentView,
} from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';
import { newRequestId } from '../services/request-id';

export type ConsentLoad =
  | { status: 'loading' }
  | { status: 'ready'; view: RecordingConsentView }
  | { status: 'error'; error: DesktopError };

export type ConsentWrite = 'granted' | 'withdrawn';

/**
 * The account's recording consent (ADR 037, FEAT-03). A change made in
 * Settings, in a meeting room or on another device shows at once: the server
 * sends a `consent` signal to every device of the account, and this computer
 * sends one when a withdrawal kept offline reaches the server. A retry of the
 * same change reuses its Idempotency-Key.
 */
export function useRecordingConsent(controller: AuthController) {
  const [load, setLoad] = useState<ConsentLoad>({ status: 'loading' });
  const [writing, setWriting] = useState<ConsentWrite | null>(null);
  const active = useRef(true);
  const reading = useRef(false);
  const readAgain = useRef(false);
  const writeLock = useRef(false);
  /** A write counts up, so a read that began before it is discarded. */
  const revision = useRef(0);
  const lastChange = useRef<{ key: string; requestId: string } | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (reading.current) {
      readAgain.current = true;
      return;
    }
    reading.current = true;
    const began = revision.current;
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.getRecordingConsent(),
    );
    reading.current = false;
    if (!active.current) return;
    if (began === revision.current) {
      if (result.ok) setLoad({ status: 'ready', view: result.value });
      // A failed quiet read keeps what is shown.
      else
        setLoad((now) =>
          now.status === 'ready'
            ? now
            : { status: 'error', error: result.error },
        );
    }
    if (readAgain.current) {
      readAgain.current = false;
      void refresh();
    }
  }, [controller]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);

  useRealtime(['consent'], {}, () => {
    void refresh();
  });

  const change = useCallback(
    async (
      decision: ConsentWrite,
      noticeVersion: string,
    ): Promise<DesktopResult<RecordingConsentView> | null> => {
      if (writeLock.current) return null;
      const key = `${decision}:${noticeVersion}`;
      const requestId =
        lastChange.current?.key === key
          ? lastChange.current.requestId
          : newRequestId();
      lastChange.current = { key, requestId };
      writeLock.current = true;
      revision.current += 1;
      setWriting(decision);
      const result = await runProjectRequest(controller, (bridge) =>
        bridge.changeRecordingConsent(
          decision === 'granted'
            ? { decision, noticeVersion, requestId }
            : { decision, requestId },
        ),
      );
      revision.current += 1;
      writeLock.current = false;
      if (!active.current) return null;
      setWriting(null);
      if (result.ok) {
        lastChange.current = null;
        if (result.value.status)
          setLoad({ status: 'ready', view: result.value });
        else
          setLoad((now) => ({
            status: 'ready',
            view: {
              status: now.status === 'ready' ? now.view.status : null,
              withdrawalPending: result.value.withdrawalPending,
            },
          }));
      } else if (result.error.code === 'policy_version_stale') {
        // A new notice was published. Show it before asking again.
        void refresh();
      }
      return result;
    },
    [controller, refresh],
  );

  const view = load.status === 'ready' ? load.view : null;
  return {
    load,
    view,
    /** This account lets a device record now. */
    consented: view?.status?.state === 'consented' && !view.withdrawalPending,
    writing,
    refresh,
    change,
  };
}

export type RecordingConsentController = ReturnType<typeof useRecordingConsent>;
