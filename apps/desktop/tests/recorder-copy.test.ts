import { describe, expect, it } from 'vitest';
import {
  idleRecorderSnapshot,
  type RecordingPauseReason,
} from '../src/recorder';
import type {
  MuteCheckStatus,
  MuteState,
  RecordingPolicySnapshot,
} from '../src/recording-policy';
import {
  interruptionNextStep,
  microphoneSetup,
  muteSummary,
  panelState,
  pauseDetail,
  recorderHeadline,
  smartMuteText,
  type MicrophoneSetup,
  type RecorderPanelState,
} from '../src/renderer/components/recorder-copy';

function check(
  detectorId: string,
  label: string,
  state: MuteState,
): MuteCheckStatus {
  return {
    detectorId,
    kind: 'system-microphone',
    label,
    verdict: state === 'unmuted' ? 'pass' : 'block',
    observation: {
      state,
      basis: state === 'unknown' ? 'unavailable' : 'reported',
      reason: '',
      observedAt: 1,
      controlText: null,
    },
  };
}

function policy(
  checks: MuteCheckStatus[],
  over: Partial<RecordingPolicySnapshot> = {},
  decision: Partial<RecordingPolicySnapshot['decision']> = {},
): RecordingPolicySnapshot {
  return {
    consent: 'granted',
    manual: 'active',
    checks,
    checking: false,
    decidedAt: 1,
    ...over,
    decision: {
      state: 'recording',
      pauseReason: null,
      blockers: [],
      allowedUnknown: [],
      meetingAppCheckMissing: false,
      ...decision,
    },
  };
}

const base = {
  preview: true,
  enabling: false,
  authorizationError: null,
  picker: 'live' as const,
  selected: true,
};

describe('microphone setup before Start', () => {
  it('is off until the participant enables the microphone', () => {
    expect(microphoneSetup({ ...base, preview: false, picker: null })).toEqual({
      stage: 'off',
      enabled: false,
    });
  });

  it('is enabling while main checks consent, whatever the picker says', () => {
    expect(microphoneSetup({ ...base, enabling: true })).toEqual({
      stage: 'enabling',
      enabled: false,
    });
  });

  it('carries a failed consent check as the problem', () => {
    expect(
      microphoneSetup({
        ...base,
        preview: false,
        picker: null,
        authorizationError: 'Recording consent could not be verified.',
      }),
    ).toEqual({
      stage: 'unavailable',
      enabled: false,
      problem: 'Recording consent could not be verified.',
    });
  });

  it.each([
    ['blocked', 'Microphone access is blocked for TraceMate.'],
    ['no-device', 'No microphone is connected.'],
    ['error', 'The microphone could not be opened.'],
  ] as const)('is unavailable when the picker is %s', (picker, problem) => {
    expect(microphoneSetup({ ...base, picker })).toEqual({
      stage: 'unavailable',
      enabled: true,
      problem,
    });
  });

  it('is ready only when a device is live and selected', () => {
    expect(microphoneSetup(base)).toEqual({ stage: 'ready', enabled: true });
    expect(microphoneSetup({ ...base, selected: false }).stage).toBe('opening');
    expect(microphoneSetup({ ...base, picker: 'checking' }).stage).toBe(
      'opening',
    );
    expect(microphoneSetup({ ...base, picker: 'needs-access' })).toEqual({
      stage: 'opening',
      enabled: true,
      needsAccess: true,
    });
  });

  it('turns only the ready display into unavailable', () => {
    const unavailable: MicrophoneSetup = {
      stage: 'unavailable',
      enabled: true,
    };
    expect(panelState('ready', unavailable)).toBe('unavailable');
    expect(panelState('stopped', unavailable)).toBe('stopped');
    expect(panelState('recording', unavailable)).toBe('recording');
    expect(panelState('ready', { stage: 'off', enabled: false })).toBe('ready');
  });
});

describe('pause reasons', () => {
  it.each<[RecordingPauseReason | null, RegExp]>([
    // Only an older desktop pauses by hand; nothing offers Resume (FR-040).
    ['manual', /^Recording is paused\.$/u],
    ['mute_detected', /^Smart Mute found your microphone muted\./u],
    // Only a desktop from before ADR 042 pauses for this.
    [
      'mute_unavailable',
      /^Recording is paused because TraceMate could not tell/u,
    ],
    ['device_interrupted', /stopped sending audio/u],
    ['permission_lost', /verifies recording consent/u],
    ['authorization_unavailable', /verifies recording consent/u],
    [null, /^Recording is paused\.$/u],
  ])('explains %s', (reason, text) => {
    expect(pauseDetail(reason)).toMatch(text);
  });

  it('names the checks that block with a mute, before other muted checks', () => {
    const value = policy(
      [
        check('system-microphone', 'macOS input volume', 'muted'),
        check('browser-extension', 'Google Meet in the browser', 'muted'),
      ],
      {},
      { blockers: [{ kind: 'muted', detectorId: 'browser-extension' }] },
    );
    expect(pauseDetail('mute_detected', value)).toBe(
      'Smart Mute found your microphone muted (Google Meet in the browser). Recording resumes on its own when you unmute.',
    );
    expect(
      pauseDetail(
        'mute_detected',
        policy([check('system-microphone', 'macOS input volume', 'muted')]),
      ),
    ).toContain('(macOS input volume)');
  });

  it('has a next step for every interruption kind', () => {
    expect(Object.keys(interruptionNextStep).sort()).toEqual([
      'authorization',
      'capture',
      'device-lost',
      'storage',
    ]);
  });
});

describe('recorder headline', () => {
  const ready: MicrophoneSetup = { stage: 'ready', enabled: true };
  const headline = (
    state: RecorderPanelState,
    microphone: MicrophoneSetup = ready,
    snapshot = idleRecorderSnapshot,
  ) => recorderHeadline(state, { snapshot, microphone });

  it('keeps the recording tone for verified capture only', () => {
    const tones = (
      [
        'ready',
        'unavailable',
        'starting',
        'recording',
        'paused',
        'reconnecting',
        'stopping',
        'stopped',
        'interrupted',
      ] as const
    ).map((state) => [state, headline(state).tone]);
    expect(Object.fromEntries(tones)).toEqual({
      ready: 'neutral',
      unavailable: 'warning',
      starting: 'neutral',
      recording: 'recording',
      paused: 'warning',
      reconnecting: 'warning',
      stopping: 'neutral',
      stopped: 'neutral',
      interrupted: 'warning',
    });
  });

  it('says what happens while recording starts by itself at each microphone stage', () => {
    expect(headline('ready', { stage: 'off', enabled: false })).toMatchObject({
      title: 'Starting recording…',
      detail: expect.stringMatching(/^The Host started recording\./u),
    });
    expect(
      headline('ready', { stage: 'enabling', enabled: false }).detail,
    ).toMatch(/checking your recording consent/u);
    expect(
      headline('ready', {
        stage: 'opening',
        enabled: true,
        needsAccess: true,
      }).detail,
    ).toMatch(/Allow microphone access/u);
    expect(headline('ready').detail).toMatch(
      /^Recording starts in a moment\./u,
    );
    for (const stage of ['off', 'enabling', 'opening', 'ready'] as const)
      expect(
        headline('ready', { stage, enabled: stage !== 'off' }).detail,
      ).not.toMatch(/Enable|until you start/u);
  });

  it('names the pause reason in the paused state', () => {
    expect(
      headline('paused', ready, {
        ...idleRecorderSnapshot,
        status: 'paused',
        pauseReason: 'mute_unavailable',
      }).detail,
    ).toMatch(/^Recording is paused because TraceMate could not tell/u);
  });

  it('says a stopped recording is saved and how to record again', () => {
    expect(headline('stopped')).toEqual({
      title: 'Recording stopped',
      detail:
        'Your audio is saved on this computer. Select Try again to record again.',
      tone: 'neutral',
    });
  });

  it('names Record again while the participant’s Privacy stop holds', () => {
    const held = (state: Parameters<typeof recorderHeadline>[0]) =>
      recorderHeadline(state, {
        snapshot: idleRecorderSnapshot,
        microphone: { stage: 'off', enabled: false },
        held: true,
      });
    expect(held('stopped').detail).toBe(
      'Privacy stop is on. Nothing is recorded in this meeting until you select Record again. Your audio is saved on this computer.',
    );
    expect(held('ready')).toEqual({
      title: 'Not recording',
      detail:
        'Privacy stop is on. Nothing is recorded in this meeting until you select Record again.',
      tone: 'neutral',
    });
  });
});

describe('Smart Mute copy', () => {
  it('explains that a mute pauses and that recording continues when a check cannot tell', () => {
    expect(smartMuteText).toMatch(/^Pauses when a check finds you muted/u);
    expect(smartMuteText).toMatch(/cannot tell, recording continues/u);
    expect(smartMuteText).not.toMatch(/Strict|Default|mode/u);
  });

  it('summarises mute status from the checks', () => {
    expect(muteSummary(null)).toBeNull();
    expect(muteSummary(policy([]))).toBeNull();
    expect(
      muteSummary(
        policy([check('a', 'A', 'unmuted'), check('b', 'B', 'muted')]),
      ),
    ).toEqual({ state: 'muted', label: 'Muted' });
    expect(
      muteSummary(policy([check('a', 'A', 'unknown')], { checking: true })),
    ).toEqual({ state: 'checking', label: 'Checking…' });
    expect(muteSummary(policy([check('a', 'A', 'unmuted')]))).toEqual({
      state: 'unmuted',
      label: 'Unmuted',
    });
    expect(muteSummary(policy([check('a', 'A', 'unknown')]))).toEqual({
      state: 'unconfirmed',
      label: 'Not confirmed',
    });
    // Unmuted at the system, but no meeting-app check: not confirmed.
    expect(
      muteSummary(
        policy(
          [check('a', 'A', 'unmuted')],
          {},
          { meetingAppCheckMissing: true },
        ),
      ),
    ).toEqual({ state: 'unconfirmed', label: 'Not confirmed' });
  });
});
