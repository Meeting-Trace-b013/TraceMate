import { useMemo, useRef, useState } from 'react';
import {
  temporaryUploadReasons,
  type UploadReason,
  type UploadStatus,
} from '../../upload';
import { useUploadStatus } from '../hooks/useUploadStatus';

/**
 * Plain-language reasons, each with what happened and the next step (ADR 027,
 * Task 3.8). The app has no localization layer yet, so the copy is English
 * only (ADR 021). No step contains a number, so the live region never speaks
 * a count or a time.
 */
export const reasonCopy: Record<UploadReason, { text: string; next: string }> =
  {
    offline: {
      text: 'The connection is down. Audio is saved on this computer and uploads when it returns.',
      next: 'Check your network connection. Uploads resume on their own.',
    },
    server_unavailable: {
      text: 'The server is not responding. TraceMate will try again shortly.',
      next: 'Nothing to do unless this lasts. If it does, tell your project leader.',
    },
    server_busy: {
      text: 'The server is busy. TraceMate will try again shortly.',
      next: 'Nothing to do. TraceMate waits and tries again.',
    },
    signed_out: {
      text: 'Sign in again to continue uploading. Saved audio is kept.',
      next: 'Sign in with the same account. Uploads continue after that.',
    },
    consent_change_pending: {
      text: 'Uploads are paused until your consent choice reaches the server.',
      next: 'Stay connected. Uploads continue once the server has your choice.',
    },
    consent_not_current: {
      text: 'Uploads are paused because recording consent is not current for this meeting.',
      next: 'Go back to the meeting and check your consent choice, then choose Retry now.',
    },
    consent_withdrawn: {
      text: 'You withdrew consent, so this audio will not be uploaded. It stays on this computer.',
      next: 'Nothing to do. Your choice is respected.',
    },
    consent_reference_missing: {
      text: 'TraceMate has no record of your consent for this recording. The audio is kept.',
      next: 'Ask your project leader. Do not delete the recordings folder.',
    },
    not_permitted: {
      text: 'Your project role does not allow this upload. The audio is kept.',
      next: 'Ask your project owner to check your role.',
    },
    window_closed: {
      text: 'The upload window for this meeting has closed. The audio stays on this computer.',
      next: 'Tell your project leader that this recording did not arrive.',
    },
    meeting_not_live: {
      text: 'The meeting ended before this recording was registered, so it cannot upload. The audio is kept.',
      next: 'Tell your project leader that this recording did not arrive.',
    },
    session_conflict: {
      text: 'The server already has an open recording for you in this meeting. The audio is kept.',
      next: 'Ask your project leader. Do not delete the recordings folder.',
    },
    session_unknown: {
      text: 'The server no longer knows this recording. The audio is kept.',
      next: 'Ask your project leader. Do not delete the recordings folder.',
    },
    timing_rejected: {
      text: 'The server rejected the recording time. The audio is kept.',
      next: 'Set this computer’s clock to update automatically, then tell your project leader.',
    },
    invalid_audio: {
      text: 'The server rejected some audio. The audio is kept.',
      next: 'Tell your project leader. The rest of the recording keeps uploading.',
    },
    chunk_conflict: {
      text: 'The server holds different audio for part of this recording. The audio is kept.',
      next: 'Tell your project leader. The rest of the recording keeps uploading.',
    },
    rejected: {
      text: 'The server rejected part of this recording. The audio is kept.',
      next: 'Tell your project leader. The rest of the recording keeps uploading.',
    },
    file_missing: {
      text: 'Some saved audio files are missing from this computer, so they cannot upload.',
      next: 'Do not move or delete files in the recordings folder. Tell your project leader.',
    },
    file_corrupt: {
      text: 'Some saved audio files failed their integrity check and were not uploaded. They are kept.',
      next: 'Do not edit files in the recordings folder. Tell your project leader.',
    },
  };

export interface UploadMessage {
  /** Short state word shown first, so meaning never depends on colour. */
  label: string;
  text: string;
  /** What the participant can do now, in plain words. */
  next: string | null;
  /** Needs the participant's attention, as opposed to waiting it out. */
  urgent: boolean;
  canRetry: boolean;
}

/** Everything saved for this meeting on this computer has a server receipt. */
export function isFullyUploaded(status: UploadStatus): boolean {
  return (
    status.saved > 0 &&
    status.uploaded === status.saved &&
    status.waiting === 0 &&
    status.failed === 0
  );
}

/**
 * The line for a status, or null when there is nothing to say. It holds no
 * counts, so the live region speaks only when the state or reason changes.
 */
export function uploadMessage(status: UploadStatus): UploadMessage | null {
  const reason = status.reason;
  const temporary = reason !== null && temporaryUploadReasons.includes(reason);
  switch (status.phase) {
    case 'idle':
      return isFullyUploaded(status)
        ? {
            label: 'All uploaded',
            text: 'Everything recorded on this computer for this meeting is uploaded.',
            next: null,
            urgent: false,
            canRetry: false,
          }
        : null;
    case 'uploading':
      return {
        label: 'Uploading',
        text: 'Sending saved audio to the server.',
        next: null,
        urgent: false,
        canRetry: false,
      };
    case 'waiting':
      return {
        label: 'Waiting',
        text: 'Saved audio is waiting to upload.',
        next: null,
        urgent: false,
        canRetry: true,
      };
    case 'offline':
    case 'retrying': {
      const copy = reasonCopy[reason ?? 'offline'];
      return {
        label: status.phase === 'offline' ? 'Offline' : 'Retrying',
        text: status.stalled
          ? 'Uploads are not getting through. Audio is safe on this computer and TraceMate keeps trying.'
          : copy.text,
        next: status.stalled
          ? 'Check your network connection, then choose Retry now. If it still fails, tell your project leader.'
          : copy.next,
        urgent: false,
        canRetry: true,
      };
    }
    case 'blocked': {
      const copy = reasonCopy[reason ?? 'consent_not_current'];
      return {
        label: temporary ? 'Paused' : 'Not uploaded',
        text: copy.text,
        next: copy.next,
        urgent: !temporary,
        canRetry: reason === 'consent_not_current',
      };
    }
    case 'failed': {
      const copy = reasonCopy[reason ?? 'rejected'];
      return {
        label: 'Not uploaded',
        text: copy.text,
        next: copy.next,
        urgent: true,
        canRetry: false,
      };
    }
  }
}

function clockTime(epochMs: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(
    new Date(epochMs),
  );
}

/** The presentational part, driven by a status so it can be tested directly. */
export function UploadStatusView({
  status,
  onRetry,
  receivedAt,
}: {
  status: UploadStatus;
  onRetry(): Promise<void> | void;
  /** This laptop's time when the status arrived, for the next-try time. */
  receivedAt?: number;
}) {
  const message = uploadMessage(status);
  const messageRef = useRef<HTMLDivElement>(null);
  const [retrying, setRetrying] = useState(false);
  // Fixed when the status arrives, so the shown time does not drift.
  const nextTryAt = useMemo(
    () =>
      status.retryInMs === null || status.waiting === 0
        ? null
        : (receivedAt ?? Date.now()) + status.retryInMs,
    [status, receivedAt],
  );
  const lastUploaded =
    status.lastUploadedAt === null ? null : Date.parse(status.lastUploadedAt);

  if (status.saved === 0 && !message) return null;

  async function retry() {
    setRetrying(true);
    await onRetry();
    setRetrying(false);
    // The button can disappear once the retry succeeds. Keep focus nearby.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body)
        messageRef.current?.focus();
    });
  }

  const polite = message && !message.urgent ? message : null;
  const urgent = message?.urgent ? message : null;
  return (
    <section className="upload-status" aria-labelledby="upload-status-heading">
      <h3 id="upload-status-heading">Upload</h3>
      <dl className="upload-counts">
        <div>
          <dt>Saved</dt>
          <dd>{status.saved}</dd>
        </div>
        <div>
          <dt>Uploaded</dt>
          <dd>{status.uploaded}</dd>
        </div>
        <div>
          <dt>Waiting</dt>
          <dd>{status.waiting}</dd>
        </div>
        <div>
          <dt>Not uploaded</dt>
          <dd>{status.failed}</dd>
        </div>
      </dl>
      <dl className="upload-times">
        <div>
          <dt>Last upload</dt>
          <dd>
            {lastUploaded === null || Number.isNaN(lastUploaded) ? (
              'None yet'
            ) : (
              <time dateTime={status.lastUploadedAt ?? undefined}>
                {clockTime(lastUploaded)}
              </time>
            )}
          </dd>
        </div>
        {nextTryAt !== null && (
          <div>
            <dt>Next try</dt>
            <dd>
              <time dateTime={new Date(nextTryAt).toISOString()}>
                {clockTime(nextTryAt)}
              </time>
            </dd>
          </div>
        )}
      </dl>
      <div
        ref={messageRef}
        tabIndex={-1}
        className="upload-message"
        data-phase={status.phase}
        data-urgent={message?.urgent ? 'true' : undefined}
      >
        <div role="status" aria-live="polite" aria-atomic="true">
          {polite && (
            <p dir="auto">
              <strong>{polite.label}.</strong> {polite.text}
              {polite.next && (
                <span className="upload-next"> Next step: {polite.next}</span>
              )}
            </p>
          )}
        </div>
        <div role="alert" aria-atomic="true">
          {urgent && (
            <p dir="auto">
              <strong>{urgent.label}.</strong> {urgent.text}
              {urgent.next && (
                <span className="upload-next"> Next step: {urgent.next}</span>
              )}
            </p>
          )}
        </div>
        {message?.canRetry && (
          <button
            type="button"
            aria-disabled={retrying || undefined}
            onClick={() => {
              if (!retrying) void retry();
            }}
          >
            Retry now
          </button>
        )}
      </div>
    </section>
  );
}

export function UploadStatusPanel({
  meetingId,
  participantId,
}: {
  meetingId: string;
  participantId: string;
}) {
  const { status, retry, receivedAt } = useUploadStatus(
    meetingId,
    participantId,
  );
  return (
    <UploadStatusView status={status} onRetry={retry} receivedAt={receivedAt} />
  );
}
