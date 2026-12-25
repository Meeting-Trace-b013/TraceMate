import { useEffect, useId } from 'react';
import {
  summarizeLiveStatus,
  type LiveStatusRow,
  type LiveStatusSnapshot,
} from '../../live-status';
import type { AuthController } from '../auth/auth-controller';
import { RecorderStatus } from '../components/RecorderStatus';
import { useLiveStatus, useNow } from '../hooks/useLiveStatus';
import { Badge } from '../ui';
import { roleLabels } from './labels';
import {
  absenceText,
  attendanceText,
  conferenceAppLabel,
  consentLabels,
  formatClockTime,
  leaveReasonNotes,
  liveRowTone,
  microphoneLabels,
  microphoneNotes,
  pausedReasonsText,
  pauseReasonText,
  recorderStatusNotes,
  reportAgeLabel,
  stayTimelineText,
  waitingUploadsNote,
} from './live-status-labels';
import './live-status.css';
import './meeting-panel.css';

/** What to say when the panel is not showing current rows. */
function stateMessage(
  snapshot: LiveStatusSnapshot,
  failed: boolean,
): { tone: 'info' | 'warning' | 'stopped'; text: string } | null {
  if (failed)
    return {
      tone: 'stopped',
      text: 'The member list could not start. Leave the meeting room and open it again.',
    };
  switch (snapshot.state) {
    case 'loading':
      return { tone: 'info', text: 'Loading members…' };
    case 'live':
      return null;
    case 'stale':
      return snapshot.lastUpdatedAt === null
        ? {
            tone: 'warning',
            text: 'Cannot reach the server yet. TraceMate keeps trying every 5 seconds.',
          }
        : {
            tone: 'warning',
            text: `Cannot reach the server. Showing what was known at ${formatClockTime(snapshot.lastUpdatedAt)}. TraceMate keeps trying.`,
          };
    case 'ended':
      return {
        tone: 'stopped',
        text: 'This meeting has ended. The member list has stopped updating.',
      };
    case 'forbidden':
      return {
        tone: 'stopped',
        text: 'Only the current Meeting Host, the project Leader and its Co-Leaders can see the member list.',
      };
    case 'not_found':
      return {
        tone: 'stopped',
        text: 'This meeting is no longer available to you.',
      };
    case 'signed_out':
      return {
        tone: 'stopped',
        text: 'Your session has ended. Sign in again.',
      };
  }
}

export const appClosedNote =
  'Their TraceMate is closed, signed out, or has not reached the server for over 45 seconds.';

export const connectionLostNote =
  'Their TraceMate stopped reaching the server a few seconds ago. If it was recording, it goes on for a short time and uploads later.';

/** The current Host as the panel last read them (FEAT-08). */
export interface PanelHost {
  displayName: string;
  /** Whether their TraceMate is running and signed in. */
  online: boolean;
}

/**
 * The current Host from a current read only: null while loading, stale or
 * stopped, so nothing is offered on old rows.
 */
export function panelHost(snapshot: LiveStatusSnapshot): PanelHost | null {
  if (snapshot.state !== 'live') return null;
  const host = snapshot.rows.find((row) => row.isHost);
  return host ? { displayName: host.displayName, online: host.online } : null;
}

function countsText(row: LiveStatusRow): string | null {
  if (!row.counts) return null;
  return `Saved ${row.counts.saved} · uploaded ${row.counts.uploaded} · waiting ${row.counts.waiting}`;
}

/**
 * The member list, driven by a snapshot so it can be tested directly
 * (FR-039). Every current project member is one row: attendance, consent,
 * microphone and recorder state, each in words. Colour only repeats them.
 */
export function MeetingPanelView({
  snapshot,
  failed = false,
  nowMs,
}: {
  snapshot: LiveStatusSnapshot;
  failed?: boolean;
  nowMs: number;
}) {
  const headingId = useId();
  const message = stateMessage(snapshot, failed);
  const summary = summarizeLiveStatus(snapshot.rows);
  const reasons = pausedReasonsText(summary);
  const showRows =
    snapshot.rows.length > 0 &&
    snapshot.state !== 'forbidden' &&
    snapshot.state !== 'not_found';
  const stale = snapshot.state === 'stale';
  const counts = [
    { key: 'recording', label: 'Recording', value: summary.recording },
    { key: 'paused', label: 'Paused', value: summary.paused },
    {
      key: 'microphone',
      label: 'Microphones ready',
      value: summary.microphoneReady,
    },
    { key: 'no_signal', label: 'No signal', value: summary.noSignal },
  ];

  return (
    <aside
      className="meeting-panel live-status"
      aria-labelledby={headingId}
      data-stale={stale || undefined}
    >
      <div className="meeting-panel-head">
        <h2 id={headingId}>
          Members{showRows ? ` (${snapshot.rows.length})` : ''}
        </h2>
        {showRows && snapshot.lastUpdatedAt !== null && (
          <p className="live-status-updated" data-stale={stale || undefined}>
            {snapshot.state === 'live' ? 'Updated' : 'Last updated'}{' '}
            <time dateTime={new Date(snapshot.lastUpdatedAt).toISOString()}>
              {formatClockTime(snapshot.lastUpdatedAt)}
            </time>
            {stale && ' (stale)'}
          </p>
        )}
      </div>
      <div
        className="live-status-state"
        data-tone={message?.tone}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message && <p>{message.text}</p>}
      </div>
      {showRows && (
        <>
          <p className="live-status-attendance">
            {attendanceText(snapshot.rows)}
          </p>
          <dl className="live-status-counts meeting-panel-counts">
            {counts.map((item) => (
              <div
                key={item.key}
                className="live-status-count"
                data-recorder={item.key}
              >
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
          {reasons && (
            <p className="live-status-reasons">
              <strong>Paused:</strong> {reasons}.
            </p>
          )}
          {summary.reportingLaptops > 0 && (
            <p className="live-status-uploads">
              Waiting uploads across reporting laptops:{' '}
              <strong>{summary.waitingUploads}</strong>.{' '}
              <span className="live-status-sub-inline">
                {waitingUploadsNote}
              </span>
            </p>
          )}
          <ul className="meeting-panel-list" aria-labelledby={headingId}>
            {snapshot.rows.map((row) => (
              <MemberRow key={row.userId} row={row} nowMs={nowMs} />
            ))}
          </ul>
          <details className="meeting-panel-key">
            <summary>What these mean</summary>
            <dl className="live-status-legend">
              {summary.pausedByReason.map(({ reason }) => {
                const text = pauseReasonText(reason);
                return (
                  <div key={reason}>
                    <dt>Paused · {text.label}</dt>
                    <dd>{text.hint}</dd>
                  </div>
                );
              })}
              <div>
                <dt>Idle</dt>
                <dd>{recorderStatusNotes.idle}</dd>
              </div>
              <div>
                <dt>No signal</dt>
                <dd>{recorderStatusNotes.no_signal}</dd>
              </div>
              <div>
                <dt>Not reported yet</dt>
                <dd>{recorderStatusNotes.not_reported}</dd>
              </div>
              <div>
                <dt>No permission</dt>
                <dd>{microphoneNotes.no_permission}</dd>
              </div>
              <div>
                <dt>No microphone</dt>
                <dd>{microphoneNotes.no_device}</dd>
              </div>
              <div>
                <dt>Unknown microphone</dt>
                <dd>{microphoneNotes.unknown}</dd>
              </div>
              <div>
                <dt>Connection lost</dt>
                <dd>{connectionLostNote}</dd>
              </div>
              <div>
                <dt>TraceMate closed</dt>
                <dd>{appClosedNote}</dd>
              </div>
              <div>
                <dt>Left</dt>
                <dd>{leaveReasonNotes.left}</dd>
              </div>
              <div>
                <dt>Disconnected</dt>
                <dd>{leaveReasonNotes.disconnected}</dd>
              </div>
              <div>
                <dt>Not recorded</dt>
                <dd>
                  Their account does not agree to recording, or they withdrew
                  it, so TraceMate does not record them.
                </dd>
              </div>
            </dl>
          </details>
        </>
      )}
    </aside>
  );
}

function MemberRow({ row, nowMs }: { row: LiveStatusRow; nowMs: number }) {
  const tone = liveRowTone(row);
  const counts = countsText(row);
  return (
    <li
      className="meeting-panel-member"
      data-tone={tone}
      data-recorder={row.joined ? row.recorder : undefined}
    >
      <p className="meeting-panel-name">
        <bdi dir="auto">{row.displayName}</bdi>
        {row.isHost && <Badge>Host</Badge>}
      </p>
      <p className="live-status-sub">
        {roleLabels[row.projectRole]} ·{' '}
        {row.joined
          ? `${(!row.present && absenceText(row.intervals)) || 'Joined'} · ${conferenceAppLabel(row.conferenceApp)}`
          : 'Not joined'}
        {(!row.online || row.connectionLost) && (
          <>
            {' · '}
            <span className="meeting-panel-offline">
              {row.online ? 'Connection lost' : 'TraceMate closed'}
            </span>
          </>
        )}
      </p>
      <dl className="meeting-panel-facts">
        <div>
          <dt>Consent</dt>
          <dd data-consent={row.consent}>
            {consentLabels[row.consent]}
            {row.joined && tone === 'unavailable' && ' · not recorded'}
          </dd>
        </div>
        {row.joined && (
          <>
            <div>
              <dt>Microphone</dt>
              <dd
                data-microphone={row.microphone}
                title={microphoneNotes[row.microphone]}
              >
                {microphoneLabels[row.microphone]}
              </dd>
            </div>
            <div>
              <dt>Recording</dt>
              <dd>
                <RecorderStatus
                  status={row.recorder}
                  pauseReason={row.pauseReason}
                />
                {(counts || row.lastHeartbeatAt) && (
                  <span className="live-status-sub">
                    {[
                      counts &&
                        `${counts}${row.countsStale ? ' (last known)' : ''}`,
                      row.lastHeartbeatAt &&
                        `Reported ${reportAgeLabel(row.recorder, row.lastHeartbeatAt, nowMs).toLowerCase()}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </dd>
            </div>
          </>
        )}
      </dl>
      {(row.intervals.length > 1 ||
        (row.joined && !row.present && row.intervals.length > 0)) && (
        <details className="meeting-panel-stays">
          <summary>Attendance</summary>
          <p>{stayTimelineText(row.intervals)}</p>
        </details>
      )}
    </li>
  );
}

/**
 * The meeting panel beside the live meeting room (FR-039), for the current
 * Meeting Host, the project Leader and its Co-Leaders (FEAT-08). Main reads
 * the roster while it is mounted and stops when it unmounts.
 */
export function MeetingPanel({
  controller,
  meetingId,
  onAccessLost,
  onHost,
}: {
  controller: AuthController;
  meetingId: string;
  /** The server refused the list, so the caller's role is read again. */
  onAccessLost?: () => void;
  /** The current Host from a current read, or null when not known. */
  onHost?: (host: PanelHost | null) => void;
}) {
  const { snapshot, failed } = useLiveStatus(meetingId);
  const host = panelHost(snapshot);
  const hostName = host?.displayName ?? null;
  const hostIsOnline = host?.online ?? null;

  useEffect(() => {
    onHost?.(
      hostName === null || hostIsOnline === null
        ? null
        : { displayName: hostName, online: hostIsOnline },
    );
  }, [hostName, hostIsOnline, onHost]);
  // Unmounting leaves nothing known behind.
  useEffect(() => () => onHost?.(null), [onHost]);
  const nowMs = useNow();
  const signedOut = snapshot.state === 'signed_out';
  const refused =
    snapshot.state === 'forbidden' || snapshot.state === 'not_found';

  // A role change or removal reaches the rest of the workspace too (FIX-06).
  useEffect(() => {
    if (refused) onAccessLost?.();
  }, [refused, onAccessLost]);

  useEffect(() => {
    // Main already ended the sign-in. This read fails locally with
    // `signed-out`, which returns the app to sign-in with the usual notice.
    if (signedOut)
      void controller.run((bridge) =>
        bridge.getSession().then((session) =>
          session.status === 'signed-in'
            ? { ok: true, value: null }
            : {
                ok: false,
                error: {
                  kind: 'signed-out',
                  message: 'Your session has ended. Sign in again.',
                },
              },
        ),
      );
  }, [controller, signedOut]);

  return <MeetingPanelView snapshot={snapshot} failed={failed} nowMs={nowMs} />;
}
