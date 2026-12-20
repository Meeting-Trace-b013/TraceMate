import type { Meeting } from '@tracemate/contracts';
import { useEffect } from 'react';
import type { ProjectSummary } from '../../bridge';
import {
  summarizeLiveStatus,
  type LiveStatusRow,
  type LiveStatusSnapshot,
  type LiveStatusSummary,
  type RecorderStatusKey,
} from '../../live-status';
import type { AuthController } from '../auth/auth-controller';
import { RecorderStatus } from '../components/RecorderStatus';
import { useLiveStatus, useNow } from '../hooks/useLiveStatus';
import {
  attendanceText,
  canSeeLiveStatus,
  conferenceAppLabel,
  consentLabels,
  formatClockTime,
  liveRowTone,
  muteModeLabels,
  pausedReasonsText,
  pauseReasonText,
  recorderStatusNotes,
  reportAgeLabel,
  waitingUploadsNote,
} from '../meetings/live-status-labels';
import '../meetings/live-status.css';
import { PageHeader } from '../ui';

/** What to say when polling has stopped or not started. */
function stateMessage(
  snapshot: LiveStatusSnapshot,
  failed: boolean,
): { tone: 'info' | 'warning' | 'stopped'; text: string } | null {
  if (failed)
    return {
      tone: 'stopped',
      text: 'Live status could not start. Go back and open it again.',
    };
  switch (snapshot.state) {
    case 'loading':
      return { tone: 'info', text: 'Loading participants…' };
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
        text: 'This meeting has ended. Live status has stopped updating.',
      };
    case 'forbidden':
      return {
        tone: 'stopped',
        text: 'Live status is not available for your role in this project. Leaders and Co-Leaders can see it.',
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

function countsText(row: LiveStatusRow): string {
  if (!row.counts) return '—';
  return `${row.counts.saved} / ${row.counts.uploaded} / ${row.counts.waiting}`;
}

const countItems: {
  key: RecorderStatusKey;
  label: string;
  count: (summary: LiveStatusSummary) => number;
}[] = [
  { key: 'recording', label: 'Recording', count: (s) => s.recording },
  { key: 'paused', label: 'Paused', count: (s) => s.paused },
  { key: 'idle', label: 'Idle', count: (s) => s.idle },
  { key: 'no_signal', label: 'No signal', count: (s) => s.noSignal },
  {
    key: 'not_reported',
    label: 'Not reported yet',
    count: (s) => s.notReported,
  },
];

/** The table and summary, driven by a snapshot so it can be tested directly. */
export function LiveStatusView({
  snapshot,
  failed = false,
  nowMs,
}: {
  snapshot: LiveStatusSnapshot;
  failed?: boolean;
  nowMs: number;
}) {
  const message = stateMessage(snapshot, failed);
  const summary = summarizeLiveStatus(snapshot.rows);
  const reasons = pausedReasonsText(summary);
  const showRows =
    snapshot.rows.length > 0 &&
    snapshot.state !== 'forbidden' &&
    snapshot.state !== 'not_found';
  const stale = snapshot.state === 'stale';

  return (
    <>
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
          <div className="live-status-summary">
            <div className="live-status-overview">
              <p className="live-status-attendance">
                {attendanceText(snapshot.rows)}
              </p>
              {snapshot.lastUpdatedAt !== null && (
                <p
                  className="live-status-updated"
                  data-stale={stale || undefined}
                >
                  {snapshot.state === 'live' ? 'Updated' : 'Last updated'}{' '}
                  <time
                    dateTime={new Date(snapshot.lastUpdatedAt).toISOString()}
                  >
                    {formatClockTime(snapshot.lastUpdatedAt)}
                  </time>
                  {stale && ' (stale)'}
                </p>
              )}
            </div>
            <dl className="live-status-counts">
              {countItems.map((item) => (
                <div
                  key={item.key}
                  className="live-status-count"
                  data-recorder={item.key}
                >
                  <dt>{item.label}</dt>
                  <dd>{item.count(summary)}</dd>
                </div>
              ))}
            </dl>
            {reasons && (
              <p className="live-status-reasons">
                <strong>Paused:</strong> {reasons}.
              </p>
            )}
            <p className="live-status-uploads">
              Waiting uploads across reporting laptops:{' '}
              <strong className="numeric">{summary.waitingUploads}</strong>.{' '}
              <span className="live-status-sub-inline">
                {waitingUploadsNote}
              </span>
            </p>
          </div>
          <div
            className="live-status-table"
            role="region"
            aria-labelledby="live-status-caption"
            tabIndex={0}
            data-stale={stale || undefined}
          >
            <table>
              <caption id="live-status-caption">
                Participants ({snapshot.rows.length})
              </caption>
              <thead>
                <tr>
                  <th scope="col">Participant</th>
                  <th scope="col">Recorder</th>
                  <th scope="col">Consent</th>
                  <th scope="col">
                    <abbr title="Saved, uploaded and waiting chunks">
                      Saved / uploaded / waiting
                    </abbr>
                  </th>
                  <th scope="col">Last report</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.rows.map((row) => (
                  <tr
                    key={row.participantId}
                    data-recorder={row.recorder}
                    data-tone={liveRowTone(row)}
                  >
                    <th scope="row">
                      <bdi dir="auto">{row.displayName}</bdi>
                      <span className="live-status-sub">
                        {conferenceAppLabel(row.conferenceApp)}
                      </span>
                    </th>
                    <td className="recorder-cell">
                      <RecorderStatus
                        status={row.recorder}
                        pauseReason={row.pauseReason}
                      />
                      {row.muteMode && (
                        <span className="live-status-sub">
                          {muteModeLabels[row.muteMode]} mode
                        </span>
                      )}
                    </td>
                    <td data-consent={row.consentState}>
                      {consentLabels[row.consentState]}
                      {liveRowTone(row) === 'unavailable' && (
                        <span className="live-status-sub">Not recorded</span>
                      )}
                    </td>
                    <td className="numeric">
                      {countsText(row)}
                      {row.countsStale && (
                        <span className="live-status-sub">Last known</span>
                      )}
                    </td>
                    <td className="numeric">
                      {reportAgeLabel(row.recorder, row.lastHeartbeatAt, nowMs)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
              <dt>Not recorded</dt>
              <dd>
                Their account does not agree to recording, or they withdrew it,
                so TraceMate does not record them.
              </dd>
            </div>
          </dl>
        </>
      )}
      {snapshot.state === 'live' && snapshot.rows.length === 0 && (
        <p className="live-status-empty">
          Nobody has joined this meeting yet. Participants appear here when they
          join.
        </p>
      )}
    </>
  );
}

export function LiveStatusPage({
  controller,
  summary,
  meeting,
  onAccessLost,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  meeting: Meeting;
  /** The server refused the view, so the caller's role is read again. */
  onAccessLost?: () => void;
}) {
  const allowed = canSeeLiveStatus(summary.role);
  return (
    <>
      <PageHeader
        id="live-status-title"
        title="Live status"
        description={<bdi dir="auto">{meeting.title}</bdi>}
      />
      <section className="live-status" aria-labelledby="live-status-title">
        {allowed ? (
          <LiveStatusBody
            controller={controller}
            meetingId={meeting.id}
            onAccessLost={onAccessLost}
          />
        ) : (
          <p className="live-status-state" data-tone="stopped" role="status">
            Live status is not available for your role in this project. Leaders
            and Co-Leaders can see it.
          </p>
        )}
      </section>
    </>
  );
}

function LiveStatusBody({
  controller,
  meetingId,
  onAccessLost,
}: {
  controller: AuthController;
  meetingId: string;
  onAccessLost?: () => void;
}) {
  const { snapshot, failed } = useLiveStatus(meetingId);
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

  return <LiveStatusView snapshot={snapshot} failed={failed} nowMs={nowMs} />;
}
