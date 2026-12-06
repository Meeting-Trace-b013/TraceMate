import { useEffect, useState } from 'react';
import type { BackendHealth } from '../../bridge';
import { checkConnection } from '../services/backend';

export type Connection = BackendHealth | { status: 'checking' };

export function useBackendConnection() {
  const [connection, setConnection] = useState<Connection>({
    status: 'checking',
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void checkConnection().then((result) => {
      if (active) setConnection(result);
    });
    return () => {
      active = false;
    };
  }, [attempt]);

  function retry(): void {
    setConnection({ status: 'checking' });
    setAttempt((previous) => previous + 1);
  }

  return { connection, retry };
}
