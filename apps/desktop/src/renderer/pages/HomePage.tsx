import { ConnectionPanel } from '../components/ConnectionPanel';
import { MicrophonePanel } from '../components/MicrophonePanel';
import { useBackendConnection } from '../hooks/useBackendConnection';
import { useRecordingTimer } from '../hooks/useRecordingTimer';

export function HomePage() {
  const { connection, retry } = useBackendConnection();
  const timer = useRecordingTimer();

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <h1>TraceMate</h1>
        </div>
        {import.meta.env.DEV && (
          <span className="environment">Development</span>
        )}
      </header>
      <ConnectionPanel connection={connection} retry={retry} />
      <MicrophonePanel recordedMs={timer.elapsedMs} />
    </main>
  );
}
