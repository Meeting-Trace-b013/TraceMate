import { useEffect, useState } from 'react';
import type { LiveStatusSnapshot } from '../../live-status';

const loading = (meetingId: string): LiveStatusSnapshot => ({
  meetingId: meetingId.toLowerCase(),
  state: 'loading',
  rows: [],
  lastUpdatedAt: null,
});

/**
 * Asks main to poll one meeting while the view is mounted and follows the
 * rows it pushes. Unmounting tells main to stop. The renderer never holds
 * the token or calls the API itself.
 */
export function useLiveStatus(meetingId: string): {
  snapshot: LiveStatusSnapshot;
  failed: boolean;
} {
  const [snapshot, setSnapshot] = useState(() => loading(meetingId));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const bridge = window.traceMate;
    if (!bridge) {
      setFailed(true);
      return undefined;
    }
    let current = true;
    const id = meetingId.toLowerCase();
    setSnapshot(loading(meetingId));
    setFailed(false);
    const unsubscribe = bridge.onLiveStatusChanged((next) => {
      if (current && next.meetingId === id) setSnapshot(next);
    });
    void bridge.watchLiveStatus(meetingId).then(
      (result) => {
        if (current && !result.ok) setFailed(true);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
      unsubscribe();
      void bridge.unwatchLiveStatus().catch(() => null);
    };
  }, [meetingId]);

  return { snapshot, failed };
}

/** A clock for "time since last report" text. Ticks once a second. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
