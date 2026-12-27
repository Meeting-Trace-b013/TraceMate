import { useEffect, useId, useState } from 'react';
import type { LiveStatusRow, LiveStatusSnapshot } from '../../live-status';
import type { AuthController } from '../auth/auth-controller';
import { useLiveStatus } from '../hooks/useLiveStatus';
import { Badge, EmptyState, Icon, Input } from '../ui';
import { formatClockTime } from './live-status-labels';
import {
  initialsOf,
  matchesSearch,
  participantGroup,
  participantGroups,
  participantNote,
  type ParticipantGroupKey,
} from './participant-groups';
import './meeting-panel.css';

/** What to say when the panel is not showing current rows. */
function stateMessage(
  snapshot: LiveStatusSnapshot,
  failed: boolean,
): { tone: 'info' | 'warning' | 'stopped'; text: string } | null {
  if (failed)
    return {
      tone: 'stopped',
      text: 'The participant list could not start. Leave the meeting room and open it again.',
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
        text: 'This meeting has ended. The participant list has stopped updating.',
      };
    case 'forbidden':
      return {
        tone: 'stopped',
        text: 'Only the current Meeting Host, the project Leader and its Co-Leaders can see the participant list.',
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

const noGroups: ReadonlySet<ParticipantGroupKey> = new Set();

function toggled(
  groups: ReadonlySet<ParticipantGroupKey>,
  key: ParticipantGroupKey,
): ReadonlySet<ParticipantGroupKey> {
  const next = new Set(groups);
  if (!next.delete(key)) next.add(key);
  return next;
}

/**
 * Who is in the meeting now, grouped by recording status (FR-039). Driven by
 * a snapshot so it can be tested directly. Every status is a heading in
 * words. Colour only repeats it.
 */
export function MeetingPanelView({
  snapshot,
  failed = false,
  recordingStartedAt,
}: {
  snapshot: LiveStatusSnapshot;
  failed?: boolean;
  /** When the Host started the current recording, or null while it is off. */
  recordingStartedAt: string | null;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState(noGroups);
  // A search opens every group, so no match is hidden. What was collapsed
  // before comes back when the search is cleared.
  const [collapsedInSearch, setCollapsedInSearch] = useState(noGroups);
  const searching = query.trim() !== '';
  const closed = searching ? collapsedInSearch : collapsed;

  const joined =
    snapshot.state === 'forbidden' || snapshot.state === 'not_found'
      ? []
      : snapshot.rows.flatMap((row) => {
          const group = participantGroup(row, recordingStartedAt);
          return group ? [{ row, group }] : [];
        });
  const shown = searching
    ? joined.filter(({ row }) => matchesSearch(row.displayName, query))
    : joined;
  const nobodyJoined =
    joined.length === 0 &&
    snapshot.lastUpdatedAt !== null &&
    (snapshot.state === 'live' || snapshot.state === 'stale');
  const message = stateMessage(snapshot, failed);
  const noMatch = joined.length > 0 && shown.length === 0;

  return (
    <aside className="meeting-panel" aria-labelledby={`${id}-title`}>
      <div className="meeting-panel-head">
        <h2 id={`${id}-title`}>In this meeting</h2>
        {(joined.length > 0 || nobodyJoined) && (
          <p className="meeting-panel-total">{joined.length} joined</p>
        )}
      </div>
      {joined.length > 0 && (
        <Input
          type="search"
          className="meeting-panel-search"
          aria-label="Search participants"
          placeholder="Search participants"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCollapsedInSearch(noGroups);
          }}
        />
      )}
      <div
        className="meeting-panel-state"
        data-tone={message?.tone}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message && <p>{message.text}</p>}
        {noMatch && <p>No participant matches this search.</p>}
      </div>
      {nobodyJoined && (
        <EmptyState
          title="Nobody is in the meeting"
          description="People appear here when they join."
        />
      )}
      {shown.length > 0 && (
        <div className="meeting-panel-groups">
          {participantGroups.map(({ key, label }) => {
            const rows = shown.filter(({ group }) => group === key);
            if (rows.length === 0) return null;
            const open = !closed.has(key);
            return (
              <section
                key={key}
                className="meeting-panel-group"
                data-group={key}
                aria-labelledby={`${id}-${key}`}
              >
                <h3>
                  <button
                    type="button"
                    id={`${id}-${key}`}
                    aria-expanded={open}
                    aria-controls={open ? `${id}-${key}-list` : undefined}
                    onClick={() =>
                      (searching ? setCollapsedInSearch : setCollapsed)(
                        (current) => toggled(current, key),
                      )
                    }
                  >
                    <Icon name="chevron-down" />
                    <span className="meeting-panel-group-label">
                      {label}
                    </span>{' '}
                    <span className="meeting-panel-group-count">
                      {rows.length}
                    </span>
                  </button>
                </h3>
                {open && (
                  <ul id={`${id}-${key}-list`}>
                    {rows.map(({ row }) => (
                      <ParticipantRow
                        key={row.userId}
                        row={row}
                        group={key}
                        recordingStartedAt={recordingStartedAt}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </aside>
  );
}

function ParticipantRow({
  row,
  group,
  recordingStartedAt,
}: {
  row: LiveStatusRow;
  group: ParticipantGroupKey;
  recordingStartedAt: string | null;
}) {
  const note = participantNote(row, group, recordingStartedAt);
  return (
    <li className="meeting-panel-member" data-recorder={row.recorder}>
      <span className="meeting-panel-avatar" aria-hidden="true">
        {initialsOf(row.displayName)}
      </span>
      <div className="meeting-panel-person">
        <p className="meeting-panel-name">
          <bdi dir="auto">{row.displayName}</bdi>
          {row.isHost && <Badge>Host</Badge>}
        </p>
        {note && (
          <p className="meeting-panel-note" title={note.hint}>
            {note.text}
          </p>
        )}
      </div>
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
  recordingStartedAt,
  onAccessLost,
  onHost,
}: {
  controller: AuthController;
  meetingId: string;
  /** When the Host started the current recording, or null while it is off. */
  recordingStartedAt: string | null;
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

  return (
    <MeetingPanelView
      snapshot={snapshot}
      failed={failed}
      recordingStartedAt={recordingStartedAt}
    />
  );
}
