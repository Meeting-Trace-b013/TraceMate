import { useRef, useState } from 'react';
import {
  temporaryUploadReasons,
  type UploadReason,
  type UploadStatus,
} from '../../upload';
import { useUploadStatus } from '../hooks/useUploadStatus';

/** Plain-language reasons with the next step. The app has no localization
 * layer yet, so the copy is English only (ADR 027, ADR 021). */
const reasonText: Record<UploadReason, string> = {
  offline:
    'The connection is down. Audio is saved on this computer and uploads when it returns.',
  server_unavailable:
    'The server is not responding. TraceMate will try again shortly.',
  server_busy: 'The server is busy. TraceMate will try again shortly.',
  signed_out: 'Sign in again to continue uploading. Saved audio is kept.',
  consent_change_pending:
    'Uploads are paused until your consent choice reaches the server.',
  consent_not_current:
    'Uploads are paused because recording consent is not current for this meeting.',
  consent_withdrawn:
    'You withdrew consent, so this audio will not be uploaded. It stays on this computer.',
  consent_reference_missing:
    'TraceMate has no record of your consent for this recording. Ask your project leader. The audio is kept.',
  not_permitted:
    'Your project role does not allow this upload. Ask your project leader. The audio is kept.',
  window_closed:
    'The upload window for this meeting has closed. The audio stays on this computer.',
  meeting_not_live:
    'The meeting ended before this recording was registered, so it cannot upload. The audio is kept.',
  session_conflict:
    'The server already has an open recording for you in this meeting. Ask your project leader. The audio is kept.',
  session_unknown:
    'The server no longer knows this recording. Ask your project leader. The audio is kept.',
  timing_rejected:
    'The server rejected the recording time. Check this computer’s clock. The audio is kept.',
  invalid_audio:
    'The server rejected some audio. Ask your project leader. The audio is kept.',
  chunk_conflict:
    'The server holds different audio for part of this recording. The audio is kept.',
  rejected:
    'The server rejected part of this recording. Ask your project leader. The audio is kept.',
  file_missing:
    'Some saved audio files are missing from this computer, so they cannot upload.',
  file_corrupt:
    'Some saved audio files failed their integrity check and were not uploaded. They are kept.',
};

export interface UploadMessage {
  /** Short state word shown first, so meaning never depends on colour. */
  label: string;
  text: string;
  /** Needs the participant's attention, as opposed to waiting it out. */
  urgent: boolean;
  canRetry: boolean;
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
      return null;
    case 'uploading':
      return {
        label: 'Uploading',
        text: 'Sending saved audio to the server.',
        urgent: false,
        canRetry: false,
      };
    case 'waiting':
      return {
        label: 'Waiting',
        text: 'Saved audio is waiting to upload.',
        urgent: false,
        canRetry: true,
      };
    case 'offline':
    case 'retrying':
      return {
        label: status.phase === 'offline' ? 'Offline' : 'Retrying',
        text: status.stalled
          ? 'Uploads are not getting through. Audio is safe on this computer and TraceMate keeps trying.'
          : reasonText[reason ?? 'offline'],
        urgent: false,
        canRetry: true,
      };
    case 'blocked':
      return {
        label: temporary ? 'Paused' : 'Not uploaded',
        text: reasonText[reason ?? 'consent_not_current'],
        urgent: !temporary,
        canRetry: reason === 'consent_not_current',
      };
    case 'failed':
      return {
        label: 'Not uploaded',
        text: reasonText[reason ?? 'rejected'],
        urgent: true,
        canRetry: false,
      };
  }
}

/** The presentational part, driven by a status so it can be tested directly. */
export function UploadStatusView({
  status,
  onRetry,
}: {
  status: UploadStatus;
  onRetry(): Promise<void> | void;
}) {
  const message = uploadMessage(status);
  const messageRef = useRef<HTMLDivElement>(null);
  const [retrying, setRetrying] = useState(false);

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
        {status.failed > 0 && (
          <div>
            <dt>Not uploaded</dt>
            <dd>{status.failed}</dd>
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
            </p>
          )}
        </div>
        <div role="alert" aria-atomic="true">
          {urgent && (
            <p dir="auto">
              <strong>{urgent.label}.</strong> {urgent.text}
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
  const { status, retry } = useUploadStatus(meetingId, participantId);
  return <UploadStatusView status={status} onRetry={retry} />;
}
