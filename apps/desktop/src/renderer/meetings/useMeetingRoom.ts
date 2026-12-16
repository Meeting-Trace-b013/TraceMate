import type {
  ConferenceApp,
  ConsentNotice,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  JoinMeetingResult,
  MeetingTransitionTarget,
} from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { newRequestId } from '../services/request-id';
import { useRealtime } from '../realtime/useRealtime';
import { laterMeeting, withStatus } from './meeting-fields';

export type ConsentDecision = 'granted' | 'declined' | 'withdrawn';

export type RoomLoad =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; error: DesktopError }
  | { status: 'unavailable'; error: DesktopError };

interface Submission {
  decision: ConsentDecision;
  conferenceApp: ConferenceApp;
  noticeVersion: string;
  requestId: string;
}

/** The meeting is gone, or the account can no longer read it. */
export function meetingUnavailable(error: DesktopError): boolean {
  return error.kind === 'not-found' || error.kind === 'forbidden';
}

/**
 * The meeting room's server state and writes. Reads keep the last good data
 * while they run, so a refresh never unmounts an active recorder. Meeting
 * state only moves forward, attendance read during a consent write is
 * discarded, and nothing applies after the room unmounts.
 */
export function useMeetingRoom(controller: AuthController, listed: Meeting) {
  const meetingId = listed.id;
  const [meeting, setMeeting] = useState<Meeting>(listed);
  const [notice, setNotice] = useState<ConsentNotice | null>(null);
  const [participant, setParticipant] = useState<MeetingParticipant | null>(
    null,
  );
  const [load, setLoad] = useState<RoomLoad>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<DesktopError | null>(null);
  const [transitioning, setTransitioning] =
    useState<MeetingTransitionTarget | null>(null);
  const [writing, setWriting] = useState<'attend' | ConsentDecision | null>(
    null,
  );
  // Declining or withdrawing hides the recorder before the server confirms.
  const [localConsentBlocked, setLocalConsentBlocked] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [authorizationNotice, setAuthorizationNotice] = useState<string | null>(
    null,
  );

  const active = useRef(true);
  const ready = useRef(false);
  const reading = useRef(false);
  const readAgain = useRef<{ quiet: boolean } | null>(null);
  const consentRevision = useRef(0);
  const writeLock = useRef(false);
  const transitionLock = useRef(false);
  // Retrying the same choice reuses its Idempotency-Key.
  const lastSubmission = useRef<Submission | null>(null);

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
      const [read, readNotice, attendance] = await Promise.all([
        run((bridge) => bridge.getMeeting(meetingId)),
        run((bridge) => bridge.getConsentNotice(meetingId)),
        run((bridge) => bridge.getOwnAttendance(meetingId)),
      ]);
      reading.current = false;
      if (!active.current) return;
      setRefreshing(false);

      const failed = [read, readNotice, attendance].find(
        (result): result is { ok: false; error: DesktopError } => !result.ok,
      );
      if (failed) {
        if (meetingUnavailable(failed.error)) {
          ready.current = false;
          setParticipant(null);
          setNotice(null);
          setLoad({ status: 'unavailable', error: failed.error });
        } else if (!ready.current) {
          setLoad({ status: 'error', error: failed.error });
        } else if (!quiet) {
          setRefreshError(failed.error);
        }
      } else if (read.ok && readNotice.ok && attendance.ok) {
        setMeeting((current) =>
          withStatus(
            laterMeeting(current, read.value),
            attendance.value.meetingStatus,
          ),
        );
        setNotice(readNotice.value);
        // A decision made while this read was in flight is newer.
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
  // reconnect of the realtime stream reads the room again (ADR 038).
  useRealtime(['meetings'], { projectId: listed.projectId, meetingId }, () => {
    void refresh({ quiet: true });
  });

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
    ): Promise<DesktopResult<MeetingParticipant> | null> => {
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

  const decide = useCallback(
    async (
      decision: ConsentDecision,
      chosenApp: ConferenceApp | null,
    ): Promise<DesktopResult<JoinMeetingResult> | null> => {
      if (!ready.current || !notice || writeLock.current) return null;
      // The server ignores the app once attendance exists.
      const conferenceApp = participant?.conferenceApp ?? chosenApp ?? 'other';
      const previous = lastSubmission.current;
      const submission: Submission =
        previous &&
        previous.decision === decision &&
        previous.conferenceApp === conferenceApp &&
        previous.noticeVersion === notice.version
          ? previous
          : {
              decision,
              conferenceApp,
              noticeVersion: notice.version,
              requestId: newRequestId(),
            };
      lastSubmission.current = submission;

      writeLock.current = true;
      consentRevision.current += 1;
      if (decision !== 'granted') setLocalConsentBlocked(true);
      setWriting(decision);
      const result = await run((bridge) =>
        bridge.joinMeeting({ meetingId, ...submission }),
      );
      consentRevision.current += 1;
      writeLock.current = false;
      if (!active.current) return null;
      setWriting(null);
      if (result.ok) {
        setParticipant(result.value.participant);
        setReviewing(false);
        if (decision === 'granted') setLocalConsentBlocked(false);
      } else if (
        result.error.code === 'stale_consent_notice' ||
        result.error.code === 'meeting_not_live' ||
        meetingUnavailable(result.error)
      ) {
        void refresh({ quiet: true });
      }
      return result;
    },
    [meetingId, notice, participant, refresh, run],
  );

  return {
    meeting,
    notice,
    participant,
    load,
    refreshing,
    refreshError,
    transitioning,
    writing,
    localConsentBlocked,
    reviewing,
    setReviewing,
    authorizationNotice,
    refresh,
    transition,
    attend,
    decide,
  };
}
