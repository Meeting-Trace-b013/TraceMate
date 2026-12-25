import type {
  AttendanceInterval,
  Meeting,
  MeetingRosterEntry,
} from '@tracemate/contracts';
import { useCallback, useEffect, useState } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { Button, ErrorState, LoadingState } from '../ui';
import { stayTimelineText } from './live-status-labels';

const identify = (entry: MeetingRosterEntry) => entry.userId;

/** One person's joins and leaves; an older server sends no stays. */
const timeline = (stays: readonly AttendanceInterval[] | undefined) =>
  stays && stays.length > 0 ? stayTimelineText(stays) : 'Joined';

/**
 * Who took part in a meeting and when (FEAT-09): every join and leave,
 * oldest first. The current Host, the project Leader and its Co-Leaders see
 * everyone, as in the meeting panel. Anyone else sees their own only.
 */
export function AttendancePanel({
  controller,
  meeting,
  everyone,
}: {
  controller: AuthController;
  meeting: Meeting;
  /** The caller may read the roster (FR-039). */
  everyone: boolean;
}) {
  return (
    <section className="results-panel" aria-labelledby="results-attendance">
      <h2 id="results-attendance">
        {everyone ? 'Attendance' : 'Your attendance'}
      </h2>
      {everyone ? (
        <EveryoneAttendance controller={controller} meeting={meeting} />
      ) : (
        <OwnAttendance controller={controller} meeting={meeting} />
      )}
    </section>
  );
}

function EveryoneAttendance({
  controller,
  meeting,
}: {
  controller: AuthController;
  meeting: Meeting;
}) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listMeetingRoster(meeting.id, cursor),
      ),
    [controller, meeting.id],
  );
  const { page, pending, failure, load, reload } = useProjectList(
    read,
    identify,
  );
  useRealtime(
    ['attendance'],
    { projectId: meeting.projectId, meetingId: meeting.id },
    () => reload(),
  );
  // The roster lists every member; attendance is about those who joined.
  const joined = page?.items.filter((entry) => entry.participantId !== null);

  return (
    <ProjectListFeedback
      label="participants"
      loaded={!!page}
      pending={pending}
      failure={failure}
      onLoad={load}
      nextCursor={page?.nextCursor}
    >
      {joined && joined.length > 0 ? (
        <ul className="results-attendance">
          {joined.map((entry) => (
            <li key={entry.userId}>
              <bdi dir="auto" className="results-attendance-name">
                {entry.displayName}
              </bdi>
              <span className="results-attendance-stays">
                {timeline(entry.intervals)}
              </span>
            </li>
          ))}
        </ul>
      ) : page && !page.nextCursor ? (
        <p className="results-attendance-empty">Nobody joined this meeting.</p>
      ) : null}
    </ProjectListFeedback>
  );
}

type OwnLoad =
  | { status: 'loading' }
  | { status: 'ready'; stays: AttendanceInterval[] | undefined | null }
  | { status: 'failed'; error: DesktopError };

function OwnAttendance({
  controller,
  meeting,
}: {
  controller: AuthController;
  meeting: Meeting;
}) {
  const [load, setLoad] = useState<OwnLoad>({ status: 'loading' });
  const read = useCallback(async () => {
    setLoad({ status: 'loading' });
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.getOwnAttendance(meeting.id),
    );
    setLoad(
      result.ok
        ? {
            status: 'ready',
            // Null: never joined. Undefined: an older server.
            stays: result.value.participant
              ? result.value.participant.intervals
              : null,
          }
        : { status: 'failed', error: result.error },
    );
  }, [controller, meeting.id]);
  useEffect(() => {
    void read();
  }, [read]);

  if (load.status === 'loading')
    return <LoadingState title="Loading your attendance…" />;
  if (load.status === 'failed')
    return (
      <ErrorState
        title="Could not load your attendance"
        description={load.error.message}
        action={<Button onClick={() => void read()}>Try again</Button>}
      />
    );
  return (
    <p className="results-attendance-stays">
      {load.stays === null
        ? 'You did not join this meeting.'
        : timeline(load.stays)}
    </p>
  );
}
