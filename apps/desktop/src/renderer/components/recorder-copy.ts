import type { MuteMode } from '@tracemate/contracts';
import type {
  RecorderErrorKind,
  RecorderSnapshot,
  RecordingPauseReason,
} from '../../recorder';
import type {
  MuteCheckStatus,
  RecordingPolicySnapshot,
} from '../../recording-policy';
import type { PickerStatus } from '../audio/microphone-picker';

/**
 * Words and state for the participant's live recorder (FE-07). Everything
 * here is derived from what main and the microphone picker already report:
 * nothing changes when capture starts, pauses, resumes or stops.
 */

/** Where the recorder is, from the renderer phase and main's last session. */
export type RecorderDisplay =
  | 'ready'
  | 'starting'
  | 'recording'
  | 'paused'
  | 'reconnecting'
  | 'stopping'
  | 'stopped'
  | 'interrupted';

/** `ready` becomes `unavailable` when recording cannot start right now. */
export type RecorderPanelState = RecorderDisplay | 'unavailable';

/**
 * The microphone as the meeting room starts it by itself (FR-040). `off`
 * before the start or after a stop, `enabling` while main checks consent,
 * `opening` while the picker asks for access or opens a device, `ready` once
 * a device is live and selected, and `unavailable` when access, the device
 * or the consent check failed.
 */
export type MicrophoneStage =
  'off' | 'enabling' | 'opening' | 'ready' | 'unavailable';

export interface MicrophoneSetup {
  stage: MicrophoneStage;
  /** Main allowed the microphone and the picker is open. */
  enabled: boolean;
  /** Why the microphone is unavailable, in the participant's words. */
  problem?: string | null;
  /** The picker is waiting for the participant to allow access. */
  needsAccess?: boolean;
}

export type RecorderTone = 'neutral' | 'recording' | 'warning';

export interface RecorderHeadline {
  title: string;
  /** One sentence on what is happening, or null. */
  detail: string | null;
  tone: RecorderTone;
}

/** Picker states that keep the participant from starting. */
const unavailablePicker: readonly PickerStatus[] = [
  'blocked',
  'no-device',
  'error',
];

const pickerProblem: Partial<Record<PickerStatus, string>> = {
  blocked: 'Microphone access is blocked for TraceMate.',
  'no-device': 'No microphone is connected.',
  error: 'The microphone could not be opened.',
};

/**
 * The microphone stage before capture, from the panel's own state and the
 * picker it hosts. `authorizationError` is the consent check that failed
 * when the meeting room enabled the microphone.
 */
export function microphoneSetup({
  preview,
  enabling,
  authorizationError,
  picker,
  selected,
}: {
  preview: boolean;
  enabling: boolean;
  authorizationError: string | null;
  picker: PickerStatus | null;
  selected: boolean;
}): MicrophoneSetup {
  if (enabling) return { stage: 'enabling', enabled: false };
  if (!preview) {
    return authorizationError
      ? { stage: 'unavailable', enabled: false, problem: authorizationError }
      : { stage: 'off', enabled: false };
  }
  if (picker && unavailablePicker.includes(picker)) {
    return {
      stage: 'unavailable',
      enabled: true,
      problem: pickerProblem[picker] ?? null,
    };
  }
  if (picker === 'live' && selected) return { stage: 'ready', enabled: true };
  return {
    stage: 'opening',
    enabled: true,
    needsAccess: picker === 'needs-access',
  };
}

export function panelState(
  display: RecorderDisplay,
  microphone: MicrophoneSetup,
): RecorderPanelState {
  return display === 'ready' && microphone.stage === 'unavailable'
    ? 'unavailable'
    : display;
}

/** The checks that currently report a mute, by their labels. */
export function mutedCheckLabels(
  policy: RecordingPolicySnapshot | null,
): string[] {
  if (!policy) return [];
  const blocked = new Set(
    policy.decision.blockers.flatMap((blocker) =>
      blocker.kind === 'muted' ? [blocker.detectorId] : [],
    ),
  );
  const byBlocker = policy.checks.filter((check) =>
    blocked.has(check.detectorId),
  );
  const checks: MuteCheckStatus[] =
    byBlocker.length > 0
      ? byBlocker
      : policy.checks.filter((check) => check.observation.state === 'muted');
  return checks.map((check) => check.label);
}

/** Why recording is paused, in the participant's words. */
export function pauseDetail(
  reason: RecordingPauseReason | null,
  policy: RecordingPolicySnapshot | null = null,
): string {
  switch (reason) {
    // Only an older desktop pauses by hand. This one never reports it.
    case 'manual':
      return 'Recording is paused.';
    case 'mute_detected': {
      const labels = mutedCheckLabels(policy);
      return labels.length > 0
        ? `Smart Mute found your microphone muted (${labels.join(', ')}). Recording resumes on its own when you unmute.`
        : 'Smart Mute found your microphone muted. Recording resumes on its own when you unmute.';
    }
    case 'mute_unavailable':
      return 'Strict mode is waiting for mute detection. Recording resumes once TraceMate can confirm you are unmuted.';
    case 'device_interrupted':
      return 'Your microphone stopped sending audio. Check your microphone or headset.';
    case 'permission_lost':
    case 'authorization_unavailable':
      return 'Audio is paused while TraceMate verifies recording consent.';
    case null:
      return 'Recording is paused.';
  }
}

/** What to do after each kind of interruption. */
export const interruptionNextStep: Record<RecorderErrorKind, string> = {
  'device-lost': 'Reconnect your microphone, then select Try again.',
  capture:
    'Select Try again. If it stops again, choose a different input device.',
  storage: 'Make sure this computer has free space, then select Try again.',
  authorization:
    'Check your connection and that the meeting is still live, then select Try again.',
};

function readyDetail(microphone: MicrophoneSetup): string {
  switch (microphone.stage) {
    case 'off':
    case 'enabling':
      return 'The Host started group recording. TraceMate is checking your recording consent.';
    case 'opening':
      return microphone.needsAccess
        ? 'Allow microphone access under Microphone so recording can start.'
        : 'TraceMate is opening your microphone. Recording starts in a moment.';
    case 'ready':
    case 'unavailable':
      return 'Recording starts in a moment. TraceMate records only this microphone and saves it on this computer.';
  }
}

const heldDetail =
  'Privacy stop is on. Nothing is recorded in this meeting until you select Record again.';

/** The state line at the top of the recorder: one title and one sentence. */
export function recorderHeadline(
  state: RecorderPanelState,
  {
    snapshot,
    microphone,
    policy = null,
    held = false,
    resuming = false,
  }: {
    snapshot: RecorderSnapshot;
    microphone: MicrophoneSetup;
    policy?: RecordingPolicySnapshot | null;
    /** The participant's Privacy stop holds for this meeting. */
    held?: boolean;
    resuming?: boolean;
  },
): RecorderHeadline {
  if (held && (state === 'ready' || state === 'unavailable'))
    return { title: 'Not recording', detail: heldDetail, tone: 'neutral' };
  switch (state) {
    case 'ready':
      return {
        title: 'Starting recording…',
        detail: readyDetail(microphone),
        tone: 'neutral',
      };
    case 'unavailable':
      return {
        title: 'Recording unavailable',
        detail:
          microphone.problem && microphone.problem.length > 0
            ? `${microphone.problem} Nothing is being recorded.`
            : 'Nothing is being recorded.',
        tone: 'warning',
      };
    case 'starting':
      return {
        title: resuming ? 'Resuming recording…' : 'Starting recording…',
        detail: null,
        tone: 'neutral',
      };
    case 'recording':
      return {
        title: 'Recording',
        detail: 'Your microphone is being recorded and saved on this computer.',
        tone: 'recording',
      };
    case 'paused':
      return {
        title: 'Recording paused',
        detail: pauseDetail(snapshot.pauseReason, policy),
        tone: 'warning',
      };
    case 'reconnecting':
      return {
        title: 'Reconnecting',
        detail: 'Audio is paused while TraceMate verifies recording consent.',
        tone: 'warning',
      };
    case 'stopping':
      return {
        title: 'Saving the last chunk…',
        detail: null,
        tone: 'neutral',
      };
    case 'stopped':
      return {
        title: 'Recording stopped',
        detail: held
          ? `${heldDetail} Your audio is saved on this computer.`
          : 'Your audio is saved on this computer. Select Try again to record again.',
        tone: 'neutral',
      };
    case 'interrupted':
      return {
        title: 'Recording interrupted',
        detail: null,
        tone: 'warning',
      };
  }
}

export interface MuteModeCopy {
  label: string;
  text: string;
}

/** Default and Strict, as the participant should understand them. */
export const muteModeCopy: Record<MuteMode, MuteModeCopy> = {
  default: {
    label: 'Default',
    text: 'Pauses when a check finds you muted and resumes when you unmute. If a check cannot tell, recording continues.',
  },
  strict: {
    label: 'Strict',
    text: 'Pauses when a check finds you muted or cannot tell. Recording resumes only when the checks show you are unmuted.',
  },
};

export type MuteSummaryState = 'checking' | 'muted' | 'unmuted' | 'unconfirmed';

export interface MuteSummary {
  state: MuteSummaryState;
  label: string;
}

/**
 * One word for the participant's mute status during a session, from the
 * same checks the list below shows. Null before a session, when main has no
 * checks yet.
 */
export function muteSummary(
  policy: RecordingPolicySnapshot | null,
): MuteSummary | null {
  if (!policy || policy.checks.length === 0) return null;
  if (policy.checks.some((check) => check.observation.state === 'muted'))
    return { state: 'muted', label: 'Muted' };
  if (policy.checking) return { state: 'checking', label: 'Checking…' };
  const allUnmuted = policy.checks.every(
    (check) => check.observation.state === 'unmuted',
  );
  return allUnmuted && !policy.decision.meetingAppCheckMissing
    ? { state: 'unmuted', label: 'Unmuted' }
    : { state: 'unconfirmed', label: 'Not confirmed' };
}
