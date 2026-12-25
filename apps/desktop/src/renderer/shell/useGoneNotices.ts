import type { Meeting } from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalRemoval } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';

/**
 * Watches the meeting a screen shows. When the project Leader deletes it
 * (FR-048), the server answers 410 and `onGone` returns the person to a safe
 * screen with a notice, instead of leaving a page whose data is gone. It asks
 * when the screen opens and whenever a meetings signal names the meeting.
 */
export function useMeetingGone(
  controller: AuthController,
  meeting: Meeting | null,
  onGone: (meeting: Meeting) => void,
) {
  const [check, setCheck] = useState(0);
  // The meeting object changes as its state moves; only its ID decides when
  // to ask, and the latest object and callback are used for the answer.
  const latest = useRef({ meeting, onGone });
  useEffect(() => {
    latest.current = { meeting, onGone };
  }, [meeting, onGone]);
  const meetingId = meeting?.id ?? null;
  useRealtime(['meetings'], {}, (signal) => {
    if (!meetingId) return;
    if (
      signal.kind === 'resync' ||
      signal.meetingId?.toLowerCase() === meetingId.toLowerCase()
    )
      setCheck((count) => count + 1);
  });
  useEffect(() => {
    if (!meetingId) return undefined;
    let current = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.getMeeting(meetingId),
    ).then((result) => {
      const shown = latest.current.meeting;
      if (
        current &&
        shown?.id === meetingId &&
        !result.ok &&
        result.error.kind === 'gone'
      )
        latest.current.onGone(shown);
    });
    return () => {
      current = false;
    };
  }, [controller, meetingId, check]);
}

/**
 * Deleted meetings whose recording this computer held and removed (FR-048,
 * ADR 043). Each is shown once, until the person dismisses it.
 */
export function useLocalRemovals() {
  const [removals, setRemovals] = useState<LocalRemoval[]>([]);

  const read = useCallback(() => {
    const bridge = window.traceMate;
    if (typeof bridge?.listLocalRemovals !== 'function') return () => undefined;
    let current = true;
    void bridge.listLocalRemovals().then(
      (result) => {
        if (current && result.ok) setRemovals(result.value);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    // A page that renders without the desktop bridge has nothing to follow.
    const bridge = window.traceMate;
    if (typeof bridge?.onLocalRemovalsChanged !== 'function') return undefined;
    let cancel = read();
    const unsubscribe = bridge.onLocalRemovalsChanged(() => {
      cancel();
      cancel = read();
    });
    return () => {
      cancel();
      unsubscribe();
    };
  }, [read]);

  const dismiss = useCallback(async () => {
    const bridge = window.traceMate;
    const shown = removals;
    setRemovals([]);
    if (!bridge) return;
    for (const removal of shown)
      await bridge.dismissLocalRemoval(removal.meetingId).catch(() => null);
  }, [removals]);

  return { removals, dismiss };
}
