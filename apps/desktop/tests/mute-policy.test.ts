import type { MuteMode } from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyManualIntent,
  checkVerdict,
  evaluateRecordingPolicy,
  type PolicyCheckInput,
  type PolicyInput,
} from '../src/main/mute/policy';
import {
  failedObservation,
  normalizeDetectorEvent,
} from '../src/main/mute/detector';
import type {
  ManualControlState,
  ManualIntent,
  MuteDetectorKind,
  MuteState,
  RecordingConsent,
} from '../src/recording-policy';

function check(
  detectorId: string,
  kind: MuteDetectorKind,
  state: MuteState,
): PolicyCheckInput {
  return {
    detectorId,
    kind,
    label: detectorId,
    observation: {
      state,
      basis: state === 'unknown' ? 'unavailable' : 'reported',
      reason: `${detectorId} is ${state}`,
      observedAt: 1_000,
      controlText: null,
    },
  };
}

function input(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    mode: 'default',
    consent: 'granted',
    manual: 'active',
    checks: [
      check('os-mic', 'system-microphone', 'unmuted'),
      check('silence', 'digital-silence', 'unmuted'),
      check('zoom', 'desktop-meeting-app', 'unmuted'),
    ],
    ...overrides,
  };
}

const modes: MuteMode[] = ['default', 'strict'];
const states: MuteState[] = ['muted', 'unmuted', 'unknown'];

describe('checkVerdict', () => {
  it.each([
    ['unmuted', 'default', 'pass'],
    ['unmuted', 'strict', 'pass'],
    ['muted', 'default', 'block'],
    ['muted', 'strict', 'block'],
    ['unknown', 'default', 'allow-unknown'],
    ['unknown', 'strict', 'block'],
  ] as const)('%s in %s is %s', (state, mode, verdict) => {
    expect(checkVerdict(state, mode)).toBe(verdict);
  });
});

describe('evaluateRecordingPolicy: every check combination', () => {
  // Three checks, each muted, unmuted or unknown, in both modes: 54 cases.
  const cases: [MuteMode, MuteState, MuteState, MuteState][] = [];
  for (const mode of modes) {
    for (const mic of states) {
      for (const silence of states) {
        for (const app of states) cases.push([mode, mic, silence, app]);
      }
    }
  }

  it.each(cases)(
    '%s: mic %s, silence %s, app %s',
    (mode, mic, silence, app) => {
      const all = [mic, silence, app];
      const { decision, checks } = evaluateRecordingPolicy(
        input({
          mode,
          checks: [
            check('os-mic', 'system-microphone', mic),
            check('silence', 'digital-silence', silence),
            check('zoom', 'desktop-meeting-app', app),
          ],
        }),
      );

      // Recording runs only while every check passes. Any mute pauses. Unknown
      // continues in Default and pauses in Strict.
      if (all.includes('muted')) {
        expect(decision.state).toBe('paused');
        expect(decision.pauseReason).toBe('mute_detected');
      } else if (all.includes('unknown') && mode === 'strict') {
        expect(decision.state).toBe('paused');
        expect(decision.pauseReason).toBe('mute_unavailable');
      } else {
        expect(decision.state).toBe('recording');
        expect(decision.pauseReason).toBeNull();
        expect(decision.blockers).toEqual([]);
      }

      const ids = ['os-mic', 'silence', 'zoom'];
      const mutedIds = ids.filter((_, index) => all[index] === 'muted');
      const unknownIds = ids.filter((_, index) => all[index] === 'unknown');
      expect(decision.blockers).toEqual([
        ...ids.flatMap((id, index) => {
          if (all[index] === 'muted')
            return [{ kind: 'muted', detectorId: id }];
          if (all[index] === 'unknown' && mode === 'strict') {
            return [{ kind: 'unknown', detectorId: id }];
          }
          return [];
        }),
      ]);
      expect(decision.allowedUnknown).toEqual(
        mode === 'default' ? unknownIds : [],
      );
      expect(mutedIds.length).toBe(
        decision.blockers.filter((b) => b.kind === 'muted').length,
      );
      expect(checks.map((c) => c.verdict)).toEqual(
        all.map((state) => checkVerdict(state, mode)),
      );
    },
  );
});

describe('evaluateRecordingPolicy: consent and manual control', () => {
  const consents: RecordingConsent[] = ['pending', 'declined', 'withdrawn'];

  it.each(
    consents.flatMap((consent) =>
      modes.flatMap((mode) =>
        states.map((state) => [consent, mode, state] as const),
      ),
    ),
  )('never records without consent (%s, %s, app %s)', (consent, mode, app) => {
    const { decision } = evaluateRecordingPolicy(
      input({
        consent,
        mode,
        checks: [check('zoom', 'desktop-meeting-app', app)],
      }),
    );
    expect(decision.state).toBe('idle');
    expect(decision.pauseReason).toBeNull();
    expect(decision.blockers[0]).toEqual({ kind: 'consent', consent });
  });

  it.each(modes)('a manual Pause holds while a mute clears (%s)', (mode) => {
    const muted = evaluateRecordingPolicy(
      input({
        mode,
        manual: 'paused',
        checks: [check('zoom', 'desktop-meeting-app', 'muted')],
      }),
    );
    const cleared = evaluateRecordingPolicy(
      input({
        mode,
        manual: 'paused',
        checks: [check('zoom', 'desktop-meeting-app', 'unmuted')],
      }),
    );
    expect(muted.decision.pauseReason).toBe('manual');
    expect(cleared.decision.state).toBe('paused');
    expect(cleared.decision.pauseReason).toBe('manual');
    expect(cleared.decision.blockers).toEqual([{ kind: 'manual-pause' }]);
  });

  it.each(modes)('Stop is idle whatever the checks report (%s)', (mode) => {
    for (const state of states) {
      const { decision } = evaluateRecordingPolicy(
        input({
          mode,
          manual: 'stopped',
          checks: [check('zoom', 'desktop-meeting-app', state)],
        }),
      );
      expect(decision.state).toBe('idle');
      expect(decision.blockers).toContainEqual({ kind: 'manual-stop' });
    }
  });

  it('reports a manual Pause before a mute and a mute before unknown', () => {
    const checks = [
      check('os-mic', 'system-microphone', 'unknown'),
      check('zoom', 'desktop-meeting-app', 'muted'),
    ];
    expect(
      evaluateRecordingPolicy(input({ mode: 'strict', checks })).decision
        .pauseReason,
    ).toBe('mute_detected');
    expect(
      evaluateRecordingPolicy(
        input({ mode: 'strict', checks, manual: 'paused' }),
      ).decision.pauseReason,
    ).toBe('manual');
  });
});

describe('evaluateRecordingPolicy: missing meeting-app detection', () => {
  const noMeetingApp = [
    check('os-mic', 'system-microphone', 'unmuted'),
    check('silence', 'digital-silence', 'unmuted'),
  ];

  it('continues in Default on the other checks', () => {
    const { decision } = evaluateRecordingPolicy(
      input({ checks: noMeetingApp }),
    );
    expect(decision.state).toBe('recording');
    expect(decision.meetingAppCheckMissing).toBe(true);
  });

  it('pauses in Strict until a meeting-app check reports unmuted', () => {
    const missing = evaluateRecordingPolicy(
      input({ mode: 'strict', checks: noMeetingApp }),
    );
    expect(missing.decision.state).toBe('paused');
    expect(missing.decision.pauseReason).toBe('mute_unavailable');
    expect(missing.decision.blockers).toEqual([
      { kind: 'meeting-app-check-missing' },
    ]);

    const browser = evaluateRecordingPolicy(
      input({
        mode: 'strict',
        checks: [
          ...noMeetingApp,
          check('meet', 'browser-meeting-app', 'unmuted'),
        ],
      }),
    );
    expect(browser.decision.state).toBe('recording');
    expect(browser.decision.meetingAppCheckMissing).toBe(false);
  });
});

describe('detector errors become unknown, never unmuted', () => {
  const now = 5_000;
  const errors: [string, unknown][] = [
    ['error event', { type: 'error', error: new Error('x'), observedAt: now }],
    ['unavailable', { type: 'unavailable', reason: 'closed', observedAt: now }],
    ['null', null],
    ['unknown type', { type: 'unmuted', observedAt: now }],
    [
      'invalid state',
      { type: 'observation', state: 'on', reason: 'r', observedAt: now },
    ],
    [
      'missing reason',
      { type: 'observation', state: 'unmuted', observedAt: now },
    ],
    [
      'oversized control text',
      {
        type: 'observation',
        state: 'unmuted',
        reason: 'r',
        observedAt: now,
        controlText: 'x'.repeat(201),
      },
    ],
  ];

  it.each(errors)('%s', (_name, event) => {
    const observation = normalizeDetectorEvent(event, now);
    expect(observation.state).toBe('unknown');
    expect(observation.basis).not.toBe('reported');

    for (const mode of modes) {
      const { decision } = evaluateRecordingPolicy(
        input({
          mode,
          checks: [
            {
              detectorId: 'zoom',
              kind: 'desktop-meeting-app',
              label: 'Zoom',
              observation,
            },
          ],
        }),
      );
      expect(decision.state).toBe(mode === 'strict' ? 'paused' : 'recording');
      expect(decision.allowedUnknown).toEqual(
        mode === 'default' ? ['zoom'] : [],
      );
    }
  });

  it('keeps no error detail in the observation', () => {
    expect(failedObservation(1)).toEqual({
      state: 'unknown',
      basis: 'error',
      reason: 'The check failed.',
      observedAt: 1,
      controlText: null,
    });
  });

  it('keeps the exact control text of a valid reading', () => {
    const observation = normalizeDetectorEvent(
      {
        type: 'observation',
        state: 'muted',
        reason: 'Zoom shows the unmute button.',
        observedAt: 7,
        controlText: 'إلغاء كتم الصوت',
      },
      now,
    );
    expect(observation).toEqual({
      state: 'muted',
      basis: 'reported',
      reason: 'Zoom shows the unmute button.',
      observedAt: 7,
      controlText: 'إلغاء كتم الصوت',
    });
  });
});

describe('applyManualIntent', () => {
  it.each([
    ['active', 'pause', 'paused', true],
    ['active', 'resume', 'active', false],
    ['active', 'stop', 'stopped', true],
    ['paused', 'pause', 'paused', false],
    ['paused', 'resume', 'active', true],
    ['paused', 'stop', 'stopped', true],
    ['stopped', 'pause', 'stopped', false],
    ['stopped', 'resume', 'stopped', false],
    ['stopped', 'stop', 'stopped', false],
  ] as [ManualControlState, ManualIntent, ManualControlState, boolean][])(
    '%s + %s → %s (accepted %s)',
    (current, intent, state, accepted) => {
      expect(applyManualIntent(current, intent)).toEqual({ state, accepted });
    },
  );
});
