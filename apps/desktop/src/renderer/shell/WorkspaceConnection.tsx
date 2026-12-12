import type { Connection } from '../hooks/useBackendConnection';
import { Button, StatusIndicator } from '../ui';
import { WorkspaceMenu } from './WorkspaceMenu';

type Tone = 'success' | 'warning' | 'neutral';

export function connectionSummary(connection: Connection): {
  tone: Tone;
  label: string;
} {
  switch (connection.status) {
    case 'connected':
      return { tone: 'success', label: 'Server reachable' };
    case 'unavailable':
      return { tone: 'warning', label: 'Server unavailable' };
    case 'checking':
      return { tone: 'neutral', label: 'Checking server…' };
  }
}

/**
 * Server reachability only. A reachable server can still refuse a request,
 * which the affected page reports next to its action.
 */
export function WorkspaceConnection({
  connection,
  onRetry,
}: {
  connection: Connection;
  onRetry: () => void;
}) {
  const { tone, label } = connectionSummary(connection);

  return (
    <>
      {/* Announced outside the trigger: a live region inside a control is
          read inconsistently. Background checks only speak on a change. */}
      <p className="workspace-visually-hidden" role="status">
        {connection.status === 'checking' ? '' : label}
      </p>
      <WorkspaceMenu
        className="workspace-connection"
        label={<StatusIndicator tone={tone}>{label}</StatusIndicator>}
      >
        <p className="workspace-menu-text">
          {connection.status === 'connected'
            ? `The TraceMate server (version ${connection.version}) answered the last check.`
            : connection.status === 'unavailable'
              ? connection.message
              : 'Checking the configured TraceMate server.'}
        </p>
        {connection.status !== 'connected' && (
          <p className="workspace-menu-hint">
            Recordings already on this computer stay saved and upload when the
            server is reachable.
          </p>
        )}
        <Button
          icon="refresh"
          onClick={onRetry}
          loading={connection.status === 'checking'}
        >
          Check again
        </Button>
      </WorkspaceMenu>
    </>
  );
}
