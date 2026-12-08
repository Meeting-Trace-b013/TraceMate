import { useState } from 'react';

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
      <button
        type="button"
        aria-disabled={pending || undefined}
        onClick={() => void open()}
      >
        Open folder
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
