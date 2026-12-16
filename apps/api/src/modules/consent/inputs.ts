import type { RecordingConsentChange } from '@tracemate/contracts';
import { fields, utcTimestamp } from '../meetings/inputs.js';

const maxVersionLength = 64;

/** A grant names the notice it agrees to. A withdrawal may carry its time. */
export function readRecordingConsentChange(
  value: unknown,
): RecordingConsentChange | undefined {
  const grant = fields(value, ['decision', 'noticeVersion']);
  if (grant) {
    const { decision, noticeVersion } = grant;
    if (
      decision === 'granted' &&
      typeof noticeVersion === 'string' &&
      noticeVersion.length > 0 &&
      noticeVersion.length <= maxVersionLength
    )
      return { decision, noticeVersion };
    return;
  }
  const timed = fields(value, ['decision', 'decidedAt']);
  if (timed) {
    const decidedAt = utcTimestamp(timed.decidedAt);
    if (timed.decision === 'withdrawn' && decidedAt)
      return { decision: 'withdrawn', decidedAt };
    return;
  }
  const plain = fields(value, ['decision']);
  if (plain?.decision === 'withdrawn') return { decision: 'withdrawn' };
}
