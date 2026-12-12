import type { Meeting } from '@tracemate/contracts';
import { useEffect } from 'react';
import type { ProjectSummary } from '../../bridge';
import {
  summarizeLiveStatus,
  type LiveStatusRow,
  type LiveStatusSnapshot,
} from '../../live-status';
import type { AuthController } from '../auth/auth-controller';
import { RecorderStatus } from '../components/RecorderStatus';
import { useLiveStatus, useNow } from '../hooks/useLiveStatus';
import {
  canSeeLiveStatus,
  conferenceAppLabel,
  consentLabels,
  formatClockTime,
  muteModeLabels,
  pauseReasonText,
  recorderStatusNotes,
  reportAgeLabel,
  summaryCountsText,
  waitingUploadsNote,
} from '../meetings/live-status-labels';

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
        text: 'Live status is not available for your role in this project. Owners and leaders can see it.',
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
  const showRows =
    snapshot.rows.length > 0 &&
    snapshot.state !== 'forbidden' &&
    snapshot.state !== 'not_found';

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
      {snapshot.lastUpdatedAt !== null && showRows && (
        <p className="detail live-status-updated">
          {snapshot.state === 'live' ? 'Updated' : 'Last updated'}{' '}
          <time dateTime={new Date(snapshot.lastUpdatedAt).toISOString()}>
            {formatClockTime(snapshot.lastUpdatedAt)}
          </time>
          {snapshot.state === 'stale' && ' (stale)'}
        </p>
      )}
      {showRows && (
        <>
          <div className="live-status-summary">
            <p>
              <strong>{summaryCountsText(summary)}.</strong>
            </p>
            <p>
              Waiting uploads across reporting laptops:{' '}
              <strong className="numeric">{summary.waitingUploads}</strong>
              <span className="detail"> {waitingUploadsNote}</span>
            </p>
          </div>
          <div
            className="live-status-table"
            role="region"
            aria-labelledby="live-status-caption"
            tabIndex={0}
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
                  <th scope="col">Meeting app</th>
                  <th scope="col">Mute mode</th>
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
                  <tr key={row.participantId} data-recorder={row.recorder}>
                    <th scope="row">
                      <bdi dir="auto">{row.displayName}</bdi>
                    </th>
                    <td className="recorder-cell">
                      <RecorderStatus
                        status={row.recorder}
                        pauseReason={row.pauseReason}
                      />
                    </td>
                    <td data-consent={row.consentState}>
                      {consentLabels[row.consentState]}
                    </td>
                    <td>{conferenceAppLabel(row.conferenceApp)}</td>
                    <td>{row.muteMode ? muteModeLabels[row.muteMode] : '—'}</td>
                    <td className="numeric">
                      {countsText(row)}
                      {row.countsStale && (
                        <span className="detail"> (last known)</span>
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
          <dl className="live-status-legend detail">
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
              <dt>No signal</dt>
              <dd>{recorderStatusNotes.no_signal}</dd>
            </div>
            <div>
              <dt>Not reported yet</dt>
              <dd>{recorderStatusNotes.not_reported}</dd>
            </div>
          </dl>
        </>
      )}
      {snapshot.state === 'live' && snapshot.rows.length === 0 && (
        <p className="empty">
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
  onBack,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  meeting: Meeting;
  onBack: () => void;
}) {
  const allowed = canSeeLiveStatus(summary.role);
  return (
    <section className="panel live-status" aria-labelledby="live-status-title">
      <button type="button" className="link back" onClick={onBack}>
        ← <bdi dir="auto">{summary.project.name}</bdi>
      </button>
      <div className="panel-heading">
        <div>
          <h2 id="live-status-title">Live status</h2>
          <p className="detail">
            <bdi dir="auto">{meeting.title}</bdi>
          </p>
        </div>
      </div>
      {allowed ? (
        <LiveStatusBody controller={controller} meetingId={meeting.id} />
      ) : (
        <p className="live-status-state" data-tone="stopped" role="status">
          Live status is not available for your role in this project. Owners and
          leaders can see it.
        </p>
      )}
    </section>
  );
}

function LiveStatusBody({
  controller,
  meetingId,
}: {
  controller: AuthController;
  meetingId: string;
}) {
  const { snapshot, failed } = useLiveStatus(meetingId);
  const nowMs = useNow();
  const signedOut = snapshot.state === 'signed_out';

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
