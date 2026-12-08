import { useEffect, useState } from 'react';
import type { InterruptedRecording } from '../../recorder';
import { RecordedTime } from './RecordedTime';
import { RecordingFolderButton } from './RecordingFolderButton';

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function InterruptedRecordings({
  meetingId,
  participantId,
}: {
  meetingId: string;
  participantId: string;
}) {
  const [recordings, setRecordings] = useState<InterruptedRecording[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void window.traceMate
      ?.getInterruptedRecordings({ meetingId, participantId })
      .then(
        (result) => {
          if (!current) return;
          if (result.ok) setRecordings(result.value);
          else setError(result.error.message);
        },
        () => {
          if (current)
            setError('TraceMate could not read interrupted recordings.');
        },
      );
    return () => {
      current = false;
    };
  }, [meetingId, participantId]);

  if (!recordings.length && !error) return null;
  return (
    <section className="panel" aria-labelledby="interrupted-recordings-heading">
      <h2 id="interrupted-recordings-heading">Interrupted recordings</h2>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {recordings.length > 0 && (
        <>
          <p className="detail">
            TraceMate kept the saved audio after an unexpected exit.
          </p>
          <ul className="interrupted-recordings">
            {recordings.map((item) => (
              <li key={item.sessionId}>
                <time dateTime={item.openedAt}>
                  {dateTime.format(new Date(item.openedAt))}
                </time>
                <RecordedTime elapsedMs={item.recordedMs} label="Saved audio" />
                {item.lastKnownElapsedMs !== null && (
                  <RecordedTime
                    elapsedMs={item.lastKnownElapsedMs}
                    label="Last saved elapsed time"
                  />
                )}
                <p className="detail">
                  {item.chunksSaved} saved{' '}
                  {item.chunksSaved === 1 ? 'chunk' : 'chunks'}
                  {item.unavailableChunks > 0 &&
                    `, ${item.unavailableChunks} unavailable`}
                </p>
                {item.chunksSaved > 0 && (
                  <RecordingFolderButton sessionId={item.sessionId} />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
