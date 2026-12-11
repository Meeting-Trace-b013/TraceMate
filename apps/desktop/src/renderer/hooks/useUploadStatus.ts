import { useCallback, useEffect, useState } from 'react';
import { idleUploadStatus, type UploadStatus } from '../../upload';

/**
 * Reads the upload queue's counts for one participant and follows changes.
 * The browser's online event is only a hint: main retries sooner, and the
 * request outcome stays the source of truth.
 */
export function useUploadStatus(meetingId: string, participantId: string) {
  const [state, setState] = useState<{
    status: UploadStatus;
    receivedAt: number;
  }>(() => ({
    status: idleUploadStatus({ meetingId, participantId }),
    receivedAt: Date.now(),
  }));
  // Keeps the arrival time with each status, for the "next try" time.
  const setStatus = useCallback(
    (status: UploadStatus) => setState({ status, receivedAt: Date.now() }),
    [],
  );

  useEffect(() => {
    const bridge = window.traceMate;
    if (!bridge) return undefined;
    let current = true;
    const scope = { meetingId, participantId };
    setStatus(idleUploadStatus(scope));
    void bridge.getUploadStatus(scope).then(
      (result) => {
        if (current && result.ok) setStatus(result.value);
      },
      () => undefined,
    );
    const unsubscribe = bridge.onUploadStatusChanged((next) => {
      if (
        current &&
        next.meetingId === meetingId &&
        next.participantId === participantId
      )
        setStatus(next);
    });
    const online = () => void bridge.reportNetworkOnline().catch(() => null);
    window.addEventListener('online', online);
    return () => {
      current = false;
      unsubscribe();
      window.removeEventListener('online', online);
    };
  }, [meetingId, participantId, setStatus]);

  const retry = useCallback(async () => {
    const result = await window.traceMate
      ?.retryUploads({ meetingId, participantId })
      .catch(() => null);
    if (result?.ok) setStatus(result.value);
  }, [meetingId, participantId, setStatus]);

  return { status: state.status, receivedAt: state.receivedAt, retry };
}
