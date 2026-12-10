import { useCallback, useEffect, useState } from 'react';
import { idleUploadStatus, type UploadStatus } from '../../upload';

/**
 * Reads the upload queue's counts for one participant and follows changes.
 * The browser's online event is only a hint: main retries sooner, and the
 * request outcome stays the source of truth.
 */
export function useUploadStatus(meetingId: string, participantId: string) {
  const [status, setStatus] = useState<UploadStatus>(() =>
    idleUploadStatus({ meetingId, participantId }),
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
  }, [meetingId, participantId]);

  const retry = useCallback(async () => {
    const result = await window.traceMate
      ?.retryUploads({ meetingId, participantId })
      .catch(() => null);
    if (result?.ok) setStatus(result.value);
  }, [meetingId, participantId]);

  return { status, retry };
}
