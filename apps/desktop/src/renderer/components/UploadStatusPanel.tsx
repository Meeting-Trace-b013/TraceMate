import { useMemo, useRef, useState } from 'react';
import {
  temporaryUploadReasons,
  type UploadReason,
  type UploadStatus,
} from '../../upload';
import { useUploadStatus } from '../hooks/useUploadStatus';
import { StatusIndicator } from '../ui';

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
      next: 'Nothing to do unless this lasts. If it does, tell the meeting Host or project Leader.',
    },
    server_busy: {
      text: 'The server is busy. TraceMate will try again shortly.',
      next: 'Nothing to do. TraceMate waits and tries again.',
    },
    timing_check: {
      text: 'The server has not accepted the recording time yet. TraceMate will try again shortly.',
      next: 'Nothing to do. TraceMate waits and tries again.',
    },
    signed_out: {
      text: 'Sign in again to continue uploading. Saved audio is kept.',
      next: 'Sign in with the same account. Uploads continue after that.',
    },
    consent_not_current: {
      text: 'Uploads are paused because the server no longer shows you in this meeting.',
      next: 'Go back to the meeting, then choose Retry now.',
    },
    consent_withdrawn: {
      text: 'You withdrew consent, so this audio will not be uploaded. It stays on this computer.',
      next: 'Nothing to do. Your choice is respected.',
    },
    consent_reference_missing: {
      text: 'TraceMate has no record of your consent for this recording. The audio is kept.',
      next: 'Ask the meeting Host or project Leader. Do not delete the recordings folder.',
    },
    outside_consent_window: {
      text: 'Part of this recording was captured while your recording consent was off, so the server did not take it. It stays on this computer.',
      next: 'Nothing to do. The rest of the recording keeps uploading.',
    },
    consent_not_covered: {
      text: 'The server has no recording consent from you that covers this audio, so it did not take it. It stays on this computer.',
      next: 'If you had agreed to be recorded at that time, choose Retry now. Otherwise there is nothing to do.',
    },
    not_permitted: {
      text: 'Your project role does not allow this upload. The audio is kept.',
      next: 'Ask your project Leader to check your role, then choose Retry now.',
    },
    project_archived: {
      text: 'The project is archived, so the server takes no recordings for it. The audio is kept.',
      next: 'Ask your project Leader to reopen the project, then choose Retry now.',
    },
    left_meeting: {
      text: 'You left this meeting before this recording was registered, so the server did not take it. The audio is kept.',
      next: 'If the meeting is still live, join it again, then choose Retry now. Otherwise tell the meeting Host or project Leader.',
    },
    refused: {
      text: 'The server did not take this recording. The audio is kept.',
      next: 'Choose Retry now. TraceMate checks the recording with the server and sends it if it can.',
    },
    window_closed: {
      text: 'The upload window for this meeting has closed. The audio stays on this computer.',
      next: 'Tell the meeting Host or project Leader that this recording did not arrive.',
    },
    meeting_not_live: {
      text: 'The meeting ended before this recording was registered, so it cannot upload. The audio is kept.',
      next: 'Tell the meeting Host or project Leader that this recording did not arrive.',
    },
    session_conflict: {
      text: 'The server already has an open recording for you in this meeting. The audio is kept.',
      next: 'Ask the meeting Host or project Leader. Do not delete the recordings folder.',
    },
    session_unknown: {
      text: 'The server no longer knows this recording. The audio is kept.',
      next: 'Ask the meeting Host or project Leader. Do not delete the recordings folder.',
    },
    timing_rejected: {
      text: 'The server rejected the recording time. The audio is kept.',
      next: 'Set this computer’s clock to update automatically, then tell the meeting Host or project Leader.',
    },
    recording_window_mismatch: {
      text: 'The start of this recording seems to be outside the time the Host was recording, so the server did not take it. The audio is kept.',
      next: 'Choose Retry now. TraceMate checks the recording time with the server and corrects it if it can.',
    },
    timing_unverified: {
      text: 'TraceMate could not confirm that this audio was recorded after you agreed and the Host started recording, so it was not uploaded. The audio is kept.',
      next: 'Tell the meeting Host or project Leader that this recording did not arrive.',
    },
    invalid_audio: {
      text: 'The server rejected some audio. The audio is kept.',
      next: 'Tell the meeting Host or project Leader. The rest of the recording keeps uploading.',
    },
    chunk_conflict: {
      text: 'The server holds different audio for part of this recording. The audio is kept.',
      next: 'Tell the meeting Host or project Leader. The rest of the recording keeps uploading.',
    },
    rejected: {
      text: 'The server rejected part of this recording. The audio is kept.',
      next: 'Tell the meeting Host or project Leader. The rest of the recording keeps uploading.',
    },
    file_missing: {
      text: 'Some saved audio files are missing from this computer, so they cannot upload.',
      next: 'Do not move or delete files in the recordings folder. Tell the meeting Host or project Leader.',
    },
    file_corrupt: {
      text: 'Some saved audio files failed their integrity check and were not uploaded. They are kept.',
      next: 'Do not edit files in the recordings folder. Tell the meeting Host or project Leader.',
    },
    outside_recording_manifest: {
      text: 'Some audio was saved after this recording was closed, so the server cannot accept it. It stays on this computer.',
      next: 'Tell the meeting Host or project Leader. The rest of the recording keeps uploading.',
    },
    manifest_conflict: {
      text: 'The server already has a different final list for this recording. The audio is kept.',
      next: 'Tell the meeting Host or project Leader. Do not delete the recordings folder.',
    },
  };

export interface SealMessage {
  label: string;
  tone: 'neutral' | 'success' | 'danger';
  text: string;
  next: string | null;
  urgent: boolean;
}

/** Why the queue itself is stopped, so "it closes later" would be untrue. */
const sealHeldBy: readonly UploadReason[] = [
  'signed_out',
  'consent_not_current',
  'consent_withdrawn',
  'consent_reference_missing',
];

/**
 * Closing a recording: the server needs the final list of it before the
 * meeting can be processed. Null when there is nothing to say.
 */
/** Closing was refused for a reason that can end, so Retry now can help. */
const sealRetryable = (status: UploadStatus) =>
  status.seal === 'blocked' &&
  status.recovery !== 'none' &&
  (status.sealReason === 'not_permitted' ||
    status.sealReason === 'project_archived' ||
    status.sealReason === 'refused');

export function sealMessage(status: UploadStatus): SealMessage | null {
  switch (status.seal) {
    case 'none':
      return null;
    case 'waiting':
      if (status.reason && sealHeldBy.includes(status.reason)) return null;
      return {
        label: 'Waiting to close',
        tone: 'neutral',
        text: 'TraceMate closes this recording after the meeting ends, so it can be processed.',
        next: 'Stay signed in. If you quit, open TraceMate again after the meeting while online.',
        urgent: false,
      };
    case 'sealed':
      return {
        label: 'Recording closed',
        tone: 'success',
        text: 'The server has the final list of this recording.',
        next: null,
        urgent: false,
      };
    case 'blocked': {
      const reason = status.sealReason;
      return {
        label: 'Could not close',
        tone: 'danger',
        text:
          reason === null || reason === 'rejected'
            ? 'The server refused to close this recording. The audio is kept.'
            : reasonCopy[reason].text,
        next:
          reason && sealRetryable(status)
            ? refusedNext(status, reasonCopy[reason].next)
            : 'Tell the meeting Host or project Leader.',
        urgent: true,
      };
    }
  }
}

/** The next step once Retry now can check, or has checked, refused audio. */
const recoveryNext: Partial<Record<UploadStatus['recovery'], string>> = {
  unreachable:
    'TraceMate could not reach the server to check this recording. It tries again when the connection returns, or choose Retry now.',
  recording:
    'TraceMate can check this audio after this recording stops. Choose Retry now then.',
  refused:
    'TraceMate checked with the server, which still refuses this recording. Tell the meeting Host or project Leader.',
};

function refusedNext(status: UploadStatus, next: string): string {
  // The clock advice is for a refusal that no check can help.
  if (status.recovery === 'available' && status.reason === 'timing_rejected')
    return 'Choose Retry now. TraceMate checks the recording time with the server and corrects it if it can.';
  return recoveryNext[status.recovery] ?? next;
}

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
          ? 'Check your network connection, then choose Retry now. If it still fails, tell the meeting Host or project Leader.'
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
        next: refusedNext(status, copy.next),
        urgent: !temporary,
        canRetry:
          reason === 'consent_not_current' || status.recovery !== 'none',
      };
    }
    case 'failed': {
      const copy = reasonCopy[reason ?? 'rejected'];
      return {
        label: 'Not uploaded',
        text: copy.text,
        next: refusedNext(status, copy.next),
        urgent: true,
        canRetry: status.recovery !== 'none',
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
  const seal = sealMessage(status);
  const sealLine = seal && (
    <p dir="auto">
      <StatusIndicator tone={seal.tone}>{seal.label}</StatusIndicator>{' '}
      {seal.text}
      {seal.next && (
        <span className="upload-next"> Next step: {seal.next}</span>
      )}
    </p>
  );
  const retryButton = (
    <button
      type="button"
      aria-disabled={retrying || undefined}
      onClick={() => {
        if (!retrying) void retry();
      }}
    >
      Retry now
    </button>
  );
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
        {message?.canRetry && retryButton}
      </div>
      <div className="upload-seal">
        <div role="status" aria-live="polite" aria-atomic="true">
          {!seal?.urgent && sealLine}
        </div>
        <div role="alert" aria-atomic="true">
          {seal?.urgent && sealLine}
        </div>
        {!message?.canRetry && sealRetryable(status) && retryButton}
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
