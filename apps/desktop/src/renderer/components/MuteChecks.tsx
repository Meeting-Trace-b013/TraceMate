import type {
  MuteCheckStatus,
  MuteState,
  RecordingPolicySnapshot,
} from '../../recording-policy';

const stateText: Record<MuteState, string> = {
  muted: 'Muted',
  unmuted: 'Unmuted',
  unknown: 'Unknown',
};

/**
 * Splits a trailing shortcut hint such as "(ctrl + d)" from the label, so
 * the hint never wraps across lines. A break inside it scrambles the
 * brackets in right-to-left text. The characters shown stay the same.
 */
export function splitShortcutHint(text: string): [string, string] {
  const match = /\([^()]*\)\s*$/u.exec(text);
  return match && match.index > 0
    ? [text.slice(0, match.index), text.slice(match.index)]
    : [text, ''];
}

function ControlText({ text }: { text: string }) {
  const [label, hint] = splitShortcutHint(text);
  return (
    <bdi className="control-text" dir="auto">
      {label}
      {hint && <span className="control-hint">{hint}</span>}
    </bdi>
  );
}

function MuteCheckRow({ check }: { check: MuteCheckStatus }) {
  const { state, reason, controlText } = check.observation;
  return (
    <li className="mute-check" data-state={state}>
      <p className="mute-check-head">
        <span className="mute-check-label">{check.label}</span>
        <span className="mute-check-state">{stateText[state]}</span>
      </p>
      <p className="mute-check-reason">{reason}</p>
      {controlText !== null && (
        <p className="mute-check-reason">
          Button text: <ControlText text={controlText} />
        </p>
      )}
    </li>
  );
}

/**
 * Each Smart Mute check with its state and short reason (FR-025). Where a
 * check reads a meeting app's button, it also shows the exact button text.
 * That text is shown here only and is never journaled or uploaded. The list
 * has no live region, so routine readings do not flood a screen reader; the
 * recorder status and the unknown-state notice announce what matters.
 */
export function MuteChecks({
  policy,
}: {
  policy: RecordingPolicySnapshot | null;
}) {
  if (!policy || policy.checks.length === 0) return null;
  const showsText = policy.checks.some(
    (check) => check.observation.controlText !== null,
  );
  return (
    <section className="mute-checks" aria-labelledby="mute-checks-title">
      <h4 id="mute-checks-title">Mute checks</h4>
      <ul>
        {policy.checks.map((check) => (
          <MuteCheckRow key={check.detectorId} check={check} />
        ))}
      </ul>
      {showsText && (
        <p className="recorder-note">Button text stays on this computer.</p>
      )}
    </section>
  );
}
