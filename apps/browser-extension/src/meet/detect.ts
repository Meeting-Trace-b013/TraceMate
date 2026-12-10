import { clipText, type ReadingDetail, type ReportedState } from '../protocol';
import { classifyLabel, type LabelClass } from './labels';

/**
 * Reads the participant's own microphone toggle on a Google Meet page
 * (FR-023, FR-025, ADR 026). It looks only at the labels and state
 * attributes of buttons. It never reads chat, captions, names or other page
 * text, and the only text it returns is the label of the toggle it read.
 */
export interface MeetMicrophoneReading {
  state: ReportedState;
  detail: ReadingDetail;
  controlText: string | null;
}

const buttonSelector = 'button, [role="button"]';

/**
 * Containers that hold other participants' controls or host menus: video
 * tiles, the People list, menus and dialogs. The participant's own toggle
 * sits in the call toolbar or the pre-join preview, outside all of them.
 */
const excludedContainers = [
  '[data-participant-id]',
  '[data-requested-participant-id]',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="list"]',
  '[role="listitem"]',
].join(', ');

const hiddenContainers = '[hidden], [aria-hidden="true"], [inert]';
const maxLabelLength = 500;

interface Candidate {
  label: string;
  state: ReportedState | 'conflict' | 'unreadable';
}

/** The visible label: `aria-label`, else the tooltip or title attribute. */
function labelOf(element: Element): string | null {
  const raw =
    element.getAttribute('aria-label') ??
    element.getAttribute('data-tooltip') ??
    element.getAttribute('title');
  const label = raw?.replace(/\s+/gu, ' ').trim() ?? '';
  return label.length > 0 && label.length <= maxLabelLength ? label : null;
}

function attributeState(element: Element): ReportedState | null {
  const value = element.getAttribute('data-is-muted');
  if (value === 'true') return 'muted';
  if (value === 'false') return 'unmuted';
  return null;
}

function candidateState(
  element: Element,
  label: Extract<LabelClass, { kind: 'self-microphone' }>,
): Candidate['state'] {
  const fromAttribute = attributeState(element);
  const fromLabel =
    label.offers === 'unmute'
      ? 'muted'
      : label.offers === 'mute'
        ? 'unmuted'
        : null;
  if (fromAttribute && fromLabel && fromAttribute !== fromLabel) {
    return 'conflict';
  }
  return fromAttribute ?? fromLabel ?? 'unreadable';
}

/**
 * Finds the participant's own microphone toggle and reads its state.
 *
 * - No "Leave call" button: not in a call (the pre-join preview also has a
 *   toggle, but the meeting cannot hear the participant yet).
 * - No toggle, or a toggle without a readable state: unknown.
 * - A toggle whose attribute and label disagree, or several toggles that
 *   disagree: ambiguous, so unknown.
 */
export function readMeetMicrophone(root: ParentNode): MeetMicrophoneReading {
  let inCall = false;
  const candidates: Candidate[] = [];
  for (const element of root.querySelectorAll(buttonSelector)) {
    if (element.closest(hiddenContainers)) continue;
    if (element.closest(excludedContainers)) continue;
    const label = labelOf(element);
    if (!label) continue;
    const kind = classifyLabel(label);
    if (kind.kind === 'leave-call') {
      inCall = true;
    } else if (
      kind.kind === 'self-microphone' &&
      (kind.specific || element.hasAttribute('data-is-muted'))
    ) {
      candidates.push({ label, state: candidateState(element, kind) });
    }
  }

  if (!inCall) {
    return { state: 'unknown', detail: 'not-in-call', controlText: null };
  }
  if (candidates.length === 0) {
    return { state: 'unknown', detail: 'control-not-found', controlText: null };
  }
  const first = candidates[0]!;
  const states = new Set(candidates.map((candidate) => candidate.state));
  if (
    states.size === 1 &&
    (first.state === 'muted' || first.state === 'unmuted')
  ) {
    return {
      state: first.state,
      detail: 'read',
      controlText: clipText(first.label),
    };
  }
  if (states.size === 1 && first.state === 'unreadable') {
    return {
      state: 'unknown',
      detail: 'unreadable',
      controlText: clipText(first.label),
    };
  }
  return {
    state: 'unknown',
    detail: 'ambiguous',
    controlText: candidates.length === 1 ? clipText(first.label) : null,
  };
}
