import type { ReactNode } from 'react';
import type { RecordingPolicySnapshot } from '../../recording-policy';
import { MuteChecks } from './MuteChecks';
import { muteModeCopy, muteSummary } from './recorder-copy';

/**
 * The Smart Mute mode and what it does, the participant's mute status and
 * each check (FR-023, FR-024, FR-025). It only reads main's policy: the
 * renderer cannot change observations, consent or the mode. Nothing here is
 * a live region; the recorder state announces a pause and the unknown-state
 * notice announces what needs a decision.
 */
export function SmartMutePanel({
  policy,
  sessionActive,
  notice,
}: {
  policy: RecordingPolicySnapshot | null;
  /** A recording session is open, so main is running the checks. */
  sessionActive: boolean;
  /** The unknown-state notice, shown above the checks. */
  notice?: ReactNode;
}) {
  if (!policy) return null;
  const mode = muteModeCopy[policy.mode];
  const summary = sessionActive ? muteSummary(policy) : null;
  return (
    <section
      className="recorder-section smart-mute"
      aria-labelledby="smart-mute-title"
      data-mode={policy.mode}
    >
      <div className="recorder-section-head">
        <h3 id="smart-mute-title">Smart Mute</h3>
        <p className="smart-mute-mode">{mode.label} mode</p>
      </div>
      <p className="recorder-note">
        {mode.text} Smart Mute never restarts a recording you ended with Privacy
        stop.
      </p>
      {summary && (
        <p className="smart-mute-summary" data-state={summary.state}>
          <span className="smart-mute-summary-label">Mute status</span>{' '}
          <strong>{summary.label}</strong>
        </p>
      )}
      {notice}
      {sessionActive ? (
        <MuteChecks policy={policy} />
      ) : (
        <p className="recorder-note">The checks run while you record.</p>
      )}
    </section>
  );
}
