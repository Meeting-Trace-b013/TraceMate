import { useEffect, useRef } from 'react';
import {
  concerns,
  type RealtimeSignal,
  type RealtimeTopic,
} from '../../realtime';

export interface RealtimeScope {
  projectId?: string | null;
  meetingId?: string | null;
}

/**
 * Calls `onChange` when a realtime signal concerns this view (ADR 038). A
 * signal names a topic and, when it has one, a project or meeting. A reconnect
 * of the stream counts as a change too, because anything may have happened
 * while it was down.
 *
 * The callback is only a prompt to read again. The view reads the new state
 * from the API through its normal request, so it applies the role of whoever
 * is signed in and shows nothing a signal could leak.
 */
export function useRealtime(
  topics: readonly RealtimeTopic[],
  scope: RealtimeScope,
  onChange: (signal: RealtimeSignal) => void,
): void {
  const latest = useRef({ topics, scope, onChange });
  latest.current = { topics, scope, onChange };

  useEffect(() => {
    // A page that renders without the desktop bridge has nothing to follow.
    const subscribe = window.traceMate?.onRealtimeSignal;
    if (typeof subscribe !== 'function') return undefined;
    return window.traceMate?.onRealtimeSignal((signal) => {
      const {
        topics: wanted,
        scope: where,
        onChange: callback,
      } = latest.current;
      if (concerns(signal, wanted, where)) callback(signal);
    });
  }, []);
}
