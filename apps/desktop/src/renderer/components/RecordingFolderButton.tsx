import { useState } from 'react';
import { Button } from '../ui';

export function RecordingFolderButton({ sessionId }: { sessionId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function open() {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await window.traceMate
      ?.openRecordingFolder(sessionId)
      .catch(() => null);
    setPending(false);
    if (!result?.ok)
      setError(
        result?.error.message ??
          'TraceMate could not open the recording folder.',
      );
  }

  return (
    <>
      <Button
        variant="ghost"
        icon="folder"
        className="recording-folder"
        aria-disabled={pending || undefined}
        onClick={() => void open()}
      >
        Open folder
      </Button>
      {error && (
        <p className="recorder-problem" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
