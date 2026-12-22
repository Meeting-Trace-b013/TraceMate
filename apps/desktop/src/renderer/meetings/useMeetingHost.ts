import type { Meeting } from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';

export function isMeetingHost(
  controller: AuthController,
  meeting: Meeting,
): boolean {
  const auth = controller.getState();
  return (
    auth.status === 'signed-in' && auth.session.user.id === meeting.hostUserId
  );
}

/** Management pages recheck their meeting even when opened from an old list row. */
export function useMeetingHost(controller: AuthController, listed: Meeting) {
  const [current, setCurrent] = useState<Meeting | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setCurrent(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.getMeeting(listed.id),
    );
    if (request === generation.current && result.ok) setCurrent(result.value);
  }, [controller, listed.id]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [refresh]);
  useRealtime(
    ['meetings', 'projects'],
    { projectId: listed.projectId, meetingId: listed.id },
    () => void refresh(),
  );
  return current?.id === listed.id && isMeetingHost(controller, current);
}
