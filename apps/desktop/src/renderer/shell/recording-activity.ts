import { createContext, useContext, useEffect } from 'react';
import type { RecorderStatus } from '../../recorder';

export type ReportRecorderPhase = (phase: RecorderStatus) => void;

/**
 * Lets the workspace know whether the meeting room is capturing. Leaving the
 * meeting room unmounts its recorder, which stops the recording, so the
 * workspace keeps the participant there until capture is idle.
 */
export const RecordingActivityContext = createContext<ReportRecorderPhase>(
  () => undefined,
);

export function useReportRecorderPhase(phase: RecorderStatus): void {
  const report = useContext(RecordingActivityContext);
  useEffect(() => {
    report(phase);
  }, [report, phase]);
  useEffect(() => () => report('idle'), [report]);
}
