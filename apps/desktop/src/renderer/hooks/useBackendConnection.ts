import { useEffect, useState } from 'react';
import type { BackendHealth } from '../../bridge';
import { checkConnection } from '../services/backend';

export type Connection = BackendHealth | { status: 'checking' };

/** How long a monitored connection waits before checking again. */
export const connectionRecheckMs = 60_000;

/**
 * Checks server reachability once, or with `monitor`, again every minute and
 * when the network changes. A background check keeps the last result visible
 * until its answer arrives; only `retry` shows the checking state.
 */
export function useBackendConnection({ monitor = false } = {}) {
  const [connection, setConnection] = useState<Connection>({
    status: 'checking',
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void checkConnection().then((result) => {
      if (active) setConnection(result);
    });
    if (!monitor) {
      return () => {
        active = false;
      };
    }

    const recheck = () => setAttempt((previous) => previous + 1);
    const timer = window.setTimeout(recheck, connectionRecheckMs);
    window.addEventListener('online', recheck);
    window.addEventListener('offline', recheck);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('online', recheck);
      window.removeEventListener('offline', recheck);
    };
  }, [attempt, monitor]);

  function retry(): void {
    setConnection({ status: 'checking' });
    setAttempt((previous) => previous + 1);
  }

  return { connection, retry };
}
