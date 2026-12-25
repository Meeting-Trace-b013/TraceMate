import type {
  ConferenceApp,
  Meeting,
  OwnParticipant,
} from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  MeetingTransitionTarget,
} from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';
import { laterMeeting, withStatus } from './meeting-fields';

export type RoomLoad =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; error: DesktopError }
  | { status: 'unavailable'; error: DesktopError };

/** The meeting is gone, or the account can no longer read it. */
export function meetingUnavailable(error: DesktopError): boolean {
  return error.kind === 'not-found' || error.kind === 'forbidden';
}

/**
 * The meeting room's server state and writes. Reads keep the last good data
 * while they run, so a refresh never unmounts an active recorder. Meeting
 * state only moves forward, attendance read while joining is discarded, and
 * nothing applies after the room unmounts. Recording consent belongs to the
 * account (ADR 037): joining copies it into this meeting, and a change made
 * anywhere reaches this room through the `consent` signal.
 */
export function useMeetingRoom(controller: AuthController, listed: Meeting) {
  const meetingId = listed.id;
  const [meeting, setMeeting] = useState<Meeting>(listed);
  const [participant, setParticipant] = useState<OwnParticipant | null>(null);
  const [load, setLoad] = useState<RoomLoad>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<DesktopError | null>(null);
  const [transitioning, setTransitioning] =
    useState<MeetingTransitionTarget | null>(null);
  const [writing, setWriting] = useState<'attend' | 'leave' | null>(null);
  const [authorizationNotice, setAuthorizationNotice] = useState<string | null>(
    null,
  );

  const active = useRef(true);
  const ready = useRef(false);
  const reading = useRef(false);
  const readAgain = useRef<{ quiet: boolean } | null>(null);
  const consentRevision = useRef(0);
  const meetingRevision = useRef(0);
  const writeLock = useRef(false);
  const transitionLock = useRef(false);

  const run = useCallback(
    <T>(request: (bridge: AccountBridge) => Promise<DesktopResult<T>>) =>
      runProjectRequest(controller, request),
    [controller],
  );

  const refresh = useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}): Promise<void> => {
      if (reading.current) {
        readAgain.current = {
          quiet: quiet && (readAgain.current?.quiet ?? true),
        };
        return;
      }
      reading.current = true;
      if (ready.current && !quiet) setRefreshing(true);
      const revision = consentRevision.current;
      const meetingBeforeRead = meetingRevision.current;
      const [read, attendance] = await Promise.all([
        run((bridge) => bridge.getMeeting(meetingId)),
        run((bridge) => bridge.getOwnAttendance(meetingId)),
      ]);
      reading.current = false;
      if (!active.current) return;
      setRefreshing(false);

      const failed = [read, attendance].find(
        (result): result is { ok: false; error: DesktopError } => !result.ok,
      );
      if (failed) {
        if (meetingUnavailable(failed.error)) {
          ready.current = false;
          setParticipant(null);
          setLoad({ status: 'unavailable', error: failed.error });
        } else if (!ready.current) {
          setLoad({ status: 'error', error: failed.error });
        } else if (!quiet) {
          setRefreshError(failed.error);
        }
      } else if (read.ok && attendance.ok) {
        if (meetingBeforeRead === meetingRevision.current)
          setMeeting((current) =>
            withStatus(
              laterMeeting(current, read.value),
              attendance.value.meetingStatus,
            ),
          );
        // A join made while this read was in flight is newer.
        if (revision === consentRevision.current)
          setParticipant(attendance.value.participant);
        ready.current = true;
        setLoad({ status: 'ready' });
        setRefreshError(null);
      }

      const again = readAgain.current;
      readAgain.current = null;
      if (again) void refresh(again);
    },
    [meetingId, run],
  );

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);

  // A meeting that is started or ended by someone else shows at once, and a
  // reconnect of the realtime stream reads the room again (ADR 038). So does
  // a change of the account's recording consent, made in Settings, in this
  // room or on another device (ADR 037).
  // An `attendance` signal also reaches the person whose stay closed while
  // their TraceMate was disconnected, so the room below joins again (FEAT-09).
  useRealtime(
    ['meetings', 'projects', 'consent', 'attendance'],
    { projectId: listed.projectId, meetingId },
    () => {
      void refresh({ quiet: true });
    },
  );

  // Main revokes microphone authorization when consent or the meeting
  // changes. Re-read so the page shows why.
  useEffect(() => {
    const unsubscribe = window.traceMate?.onMicrophoneAuthorizationLost(
      (message) => {
        setAuthorizationNotice(message);
        void refresh({ quiet: true });
      },
    );
    return () => unsubscribe?.();
  }, [refresh]);

  const transition = useCallback(
    async (
      target: MeetingTransitionTarget,
    ): Promise<DesktopResult<Meeting> | null> => {
      if (transitionLock.current) return null;
      transitionLock.current = true;
      setTransitioning(target);
      const result = await run((bridge) =>
        bridge.transitionMeeting(meetingId, target),
      );
      transitionLock.current = false;
      if (!active.current) return null;
      setTransitioning(null);
      if (result.ok) {
        meetingRevision.current += 1;
        setMeeting((current) => laterMeeting(current, result.value));
      } else if (meetingUnavailable(result.error)) {
        void refresh({ quiet: true });
      } else if (result.error.kind === 'conflict') {
        // Someone else moved the meeting on. Show where it is now.
        void refresh({ quiet: true });
      }
      return result;
    },
    [meetingId, refresh, run],
  );

  const attend = useCallback(
    async (
      conferenceApp: ConferenceApp,
    ): Promise<DesktopResult<OwnParticipant> | null> => {
      if (writeLock.current) return null;
      writeLock.current = true;
      setWriting('attend');
      consentRevision.current += 1;
      const result = await run((bridge) =>
        bridge.attendMeeting(meetingId, conferenceApp),
      );
      consentRevision.current += 1;
      writeLock.current = false;
      if (!active.current) return null;
      setWriting(null);
      if (result.ok) setParticipant(result.value);
      else if (
        result.error.code === 'meeting_not_live' ||
        meetingUnavailable(result.error)
      )
        void refresh({ quiet: true });
      return result;
    },
    [meetingId, refresh, run],
  );

  /**
   * Leaves the live meeting (FEAT-09). The microphone closes first, the
   * normal way, with no Privacy stop: what was recorded still uploads.
   */
  const leave = useCallback(async (): Promise<DesktopResult<null> | null> => {
    if (writeLock.current) return null;
    writeLock.current = true;
    setWriting('leave');
    const own = participant;
    if (own)
      await window.traceMate
        ?.disableMicrophone({ meetingId, participantId: own.id })
        .catch(() => undefined);
    consentRevision.current += 1;
    const result = await run((bridge) => bridge.leaveMeeting(meetingId));
    consentRevision.current += 1;
    writeLock.current = false;
    if (!active.current) return null;
    setWriting(null);
    void refresh({ quiet: true });
    return result;
  }, [meetingId, participant, refresh, run]);

  // A stay that closed because this computer was disconnected, or signed
  // out, is not a choice to leave: while the room is open it joins again by
  // itself, once per closed stay (FEAT-09).
  const rejoined = useRef<string | null>(null);
  const latestStay = participant?.intervals?.at(-1);
  const disconnectedAt =
    load.status === 'ready' &&
    meeting.status === 'in_progress' &&
    participant?.present === false &&
    latestStay?.leaveReason === 'disconnected'
      ? latestStay.joinedAt
      : null;
  const conferenceApp = participant?.conferenceApp ?? 'other';
  useEffect(() => {
    if (!disconnectedAt || rejoined.current === disconnectedAt) return;
    rejoined.current = disconnectedAt;
    void attend(conferenceApp);
  }, [disconnectedAt, conferenceApp, attend]);

  return {
    updateMeeting: (updated: Meeting) => {
      meetingRevision.current += 1;
      setMeeting(updated);
      void refresh({ quiet: true });
    },
    meeting,
    participant,
    load,
    refreshing,
    refreshError,
    transitioning,
    writing,
    authorizationNotice,
    refresh,
    transition,
    attend,
    leave,
  };
}
