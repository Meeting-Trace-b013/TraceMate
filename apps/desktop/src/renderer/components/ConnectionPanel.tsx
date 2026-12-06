import type { Connection } from '../hooks/useBackendConnection';

const labels = {
  checking: 'Checking connection',
  connected: 'Backend connected',
  unavailable: 'Backend unavailable',
};

export function ConnectionPanel({
  connection,
  retry,
}: {
  connection: Connection;
  retry: () => void;
}) {
  return (
    <section className="connection" aria-labelledby="connection-title">
      <h2 id="connection-title">Backend connection</h2>
      <div className="connection-result" role="status" aria-atomic="true">
        <p className="status" data-status={connection.status}>
          <span className="status-dot" aria-hidden="true" />
          {labels[connection.status]}
        </p>
        {connection.status === 'connected' && (
          <p className="detail">API version {connection.version}</p>
        )}
        {connection.status === 'unavailable' && (
          <p className="detail">{connection.message}</p>
        )}
      </div>
      <button
        type="button"
        onClick={retry}
        disabled={connection.status === 'checking'}
      >
        Retry Connection
      </button>
    </section>
  );
}
