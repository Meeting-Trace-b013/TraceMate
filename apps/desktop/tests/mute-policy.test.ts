import { describe, expect, it } from 'vitest';
import {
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

const states: MuteState[] = ['muted', 'unmuted', 'unknown'];

describe('checkVerdict', () => {
  it.each([
    ['unmuted', 'pass'],
    ['muted', 'block'],
    ['unknown', 'allow-unknown'],
  ] as const)('%s is %s', (state, verdict) => {
    expect(checkVerdict(state)).toBe(verdict);
  });
});

describe('evaluateRecordingPolicy: every check combination', () => {
  // Three checks, each muted, unmuted or unknown: 27 cases.
  const cases: [MuteState, MuteState, MuteState][] = [];
  for (const mic of states) {
    for (const silence of states) {
      for (const app of states) cases.push([mic, silence, app]);
    }
  }

  it.each(cases)('mic %s, silence %s, app %s', (mic, silence, app) => {
    const all = [mic, silence, app];
    const { decision, checks } = evaluateRecordingPolicy(
      input({
        checks: [
          check('os-mic', 'system-microphone', mic),
          check('silence', 'digital-silence', silence),
          check('zoom', 'desktop-meeting-app', app),
        ],
      }),
    );

    // Any mute pauses. An unknown check keeps recording and is disclosed.
    if (all.includes('muted')) {
      expect(decision.state).toBe('paused');
      expect(decision.pauseReason).toBe('mute_detected');
    } else {
      expect(decision.state).toBe('recording');
      expect(decision.pauseReason).toBeNull();
      expect(decision.blockers).toEqual([]);
    }

    const ids = ['os-mic', 'silence', 'zoom'];
    expect(decision.blockers).toEqual(
      ids.flatMap((id, index) =>
        all[index] === 'muted' ? [{ kind: 'muted', detectorId: id }] : [],
      ),
    );
    expect(decision.allowedUnknown).toEqual(
      ids.filter((_, index) => all[index] === 'unknown'),
    );
    expect(checks.map((c) => c.verdict)).toEqual(
      all.map((state) => checkVerdict(state)),
    );
  });
});

describe('evaluateRecordingPolicy: consent and manual control', () => {
  const consents: RecordingConsent[] = ['pending', 'declined', 'withdrawn'];

  it.each(
    consents.flatMap((consent) =>
      states.map((state) => [consent, state] as const),
    ),
  )('never records without consent (%s, app %s)', (consent, app) => {
    const { decision } = evaluateRecordingPolicy(
      input({
        consent,
        checks: [check('zoom', 'desktop-meeting-app', app)],
      }),
    );
    expect(decision.state).toBe('idle');
    expect(decision.pauseReason).toBeNull();
    expect(decision.blockers[0]).toEqual({ kind: 'consent', consent });
  });

  it('Stop is idle whatever the checks report', () => {
    for (const state of states) {
      const { decision } = evaluateRecordingPolicy(
        input({
          manual: 'stopped',
          checks: [check('zoom', 'desktop-meeting-app', state)],
        }),
      );
      expect(decision.state).toBe('idle');
      expect(decision.blockers).toContainEqual({ kind: 'manual-stop' });
    }
  });

  it('reports a mute even beside an unknown check, and never a manual pause (FR-040)', () => {
    const checks = [
      check('os-mic', 'system-microphone', 'unknown'),
      check('zoom', 'desktop-meeting-app', 'muted'),
    ];
    const { decision } = evaluateRecordingPolicy(input({ checks }));
    expect(decision.pauseReason).toBe('mute_detected');
    for (const state of states) {
      const each = evaluateRecordingPolicy(
        input({ checks: [check('zoom', 'desktop-meeting-app', state)] }),
      ).decision;
      expect(each.pauseReason).not.toBe('manual');
    }
  });

  it('is pure: the same input gives the same decision', () => {
    const same = input({
      checks: [check('zoom', 'desktop-meeting-app', 'unknown')],
    });
    expect(evaluateRecordingPolicy(same)).toEqual(
      evaluateRecordingPolicy(same),
    );
  });

  it('never records when it should not: full matrix of consent, Stop and checks', () => {
    const allConsents: RecordingConsent[] = ['granted', ...consents];
    const manuals: ManualControlState[] = ['active', 'stopped'];
    for (const consent of allConsents)
      for (const manual of manuals)
        for (const mic of states)
          for (const app of states) {
            const { decision } = evaluateRecordingPolicy({
              consent,
              manual,
              checks: [
                check('os-mic', 'system-microphone', mic),
                check('zoom', 'desktop-meeting-app', app),
              ],
            });
            const label = JSON.stringify([consent, manual, mic, app]);
            if (consent !== 'granted' || manual === 'stopped')
              expect(decision.state, label).toBe('idle');
            else if (mic === 'muted' || app === 'muted')
              expect(decision.state, label).toBe('paused');
            else expect(decision.state, label).toBe('recording');
          }
  });
});

describe('evaluateRecordingPolicy: missing meeting-app detection', () => {
  const noMeetingApp = [
    check('os-mic', 'system-microphone', 'unmuted'),
    check('silence', 'digital-silence', 'unmuted'),
  ];

  it('keeps recording on the other checks and flags the missing check', () => {
    const { decision } = evaluateRecordingPolicy(
      input({ checks: noMeetingApp }),
    );
    expect(decision.state).toBe('recording');
    expect(decision.blockers).toEqual([]);
    expect(decision.meetingAppCheckMissing).toBe(true);
  });

  it('clears the flag once a browser or desktop meeting-app check exists', () => {
    const browser = evaluateRecordingPolicy(
      input({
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

    // An unknown check never counts as unmuted: it is disclosed, and only a
    // known mute pauses (ADR 042).
    const { decision, checks } = evaluateRecordingPolicy(
      input({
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
    expect(decision.state).toBe('recording');
    expect(decision.allowedUnknown).toEqual(['zoom']);
    expect(checks[0]?.verdict).toBe('allow-unknown');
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
