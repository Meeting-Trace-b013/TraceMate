import { useEffect, useState } from 'react';
import type { RecordingPolicySnapshot } from '../../recording-policy';

/**
 * The current Smart Mute decision from main, for the unknown-state notice.
 * It only reads: the renderer cannot change observations, consent or mode.
 */
export function useRecordingPolicy(): RecordingPolicySnapshot | null {
  const [policy, setPolicy] = useState<RecordingPolicySnapshot | null>(null);

  useEffect(() => {
    const bridge = window.traceMate;
    if (!bridge) return undefined;
    let live = true;
    const unsubscribe = bridge.onRecordingPolicyChanged((next) => {
      if (live) setPolicy(next);
    });
    void bridge
      .getRecordingPolicy()
      .then((first) => {
        if (live) setPolicy((current) => current ?? first);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);

  return policy;
}
