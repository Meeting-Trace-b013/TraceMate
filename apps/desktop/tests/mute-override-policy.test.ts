import type { MuteMode } from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  evaluateRecordingPolicy,
  type PolicyCheckInput,
  type PolicyInput,
} from '../src/main/mute/policy';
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

const cover = (...ids: string[]) => ({
  checks: ids.map((detectorId) => ({
    detectorId,
    basis: 'unavailable' as const,
  })),
  coversMissingMeetingApp: false,
});

function input(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    mode: 'strict',
    consent: 'granted',
    manual: 'active',
    checks: [
      check('os-mic', 'system-microphone', 'unmuted'),
      check('zoom', 'desktop-meeting-app', 'unknown'),
    ],
    ...overrides,
  };
}

describe('unknown override in the pure evaluator', () => {
  it('Strict pauses on unknown without an override and records with one', () => {
    expect(evaluateRecordingPolicy(input()).decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_unavailable',
    });
    const overridden = evaluateRecordingPolicy(
      input({ override: cover('zoom') }),
    );
    expect(overridden.decision).toMatchObject({
      state: 'recording',
      pauseReason: null,
      blockers: [],
    });
    expect(
      overridden.checks.find((c) => c.detectorId === 'zoom')?.verdict,
    ).toBe('overridden');
  });

  it('is pure: the same input gives the same decision', () => {
    const args = input({ override: cover('zoom') });
    expect(evaluateRecordingPolicy(args)).toEqual(
      evaluateRecordingPolicy(args),
    );
  });

  it('covers only the named checks', () => {
    const result = evaluateRecordingPolicy(
      input({
        checks: [
          check('os-mic', 'system-microphone', 'unknown'),
          check('zoom', 'desktop-meeting-app', 'unknown'),
        ],
        override: cover('zoom'),
      }),
    );
    expect(result.decision.blockers).toEqual([
      { kind: 'unknown', detectorId: 'os-mic' },
    ]);
  });

  it('covers a missing meeting-app check only when told to', () => {
    const checks = [check('os-mic', 'system-microphone', 'unmuted')];
    expect(
      evaluateRecordingPolicy(input({ checks })).decision.blockers,
    ).toEqual([{ kind: 'meeting-app-check-missing' }]);
    expect(
      evaluateRecordingPolicy(
        input({
          checks,
          override: { checks: [], coversMissingMeetingApp: true },
        }),
      ).decision.state,
    ).toBe('recording');
  });

  it('does nothing in Default, which has nothing paused to override', () => {
    const withOverride = evaluateRecordingPolicy(
      input({ mode: 'default', override: cover('zoom') }),
    );
    const without = evaluateRecordingPolicy(input({ mode: 'default' }));
    expect(withOverride).toEqual(without);
    expect(withOverride.decision.allowedUnknown).toEqual(['zoom']);
  });

  const consents: RecordingConsent[] = [
    'pending',
    'granted',
    'declined',
    'withdrawn',
  ];
  const manuals: ManualControlState[] = ['active', 'paused', 'stopped'];
  const modes: MuteMode[] = ['default', 'strict'];
  const micStates: MuteState[] = ['muted', 'unmuted', 'unknown'];
  const appStates: MuteState[] = ['muted', 'unmuted', 'unknown'];

  it('never records when it should not: full matrix of mode, consent, manual and checks', () => {
    for (const mode of modes)
      for (const consent of consents)
        for (const manual of manuals)
          for (const mic of micStates)
            for (const app of appStates) {
              const checks = [
                check('os-mic', 'system-microphone', mic),
                check('zoom', 'desktop-meeting-app', app),
              ];
              const base = { mode, consent, manual, checks };
              const withOverride = evaluateRecordingPolicy({
                ...base,
                override: cover('os-mic', 'zoom'),
              }).decision;
              const without = evaluateRecordingPolicy(base).decision;
              const label = JSON.stringify(
                base.mode + consent + manual + mic + app,
              );

              // Consent, Stop, manual Pause and a known mute are never cleared.
              if (consent !== 'granted' || manual === 'stopped') {
                expect(withOverride.state, label).toBe('idle');
              }
              if (manual === 'paused' && consent === 'granted') {
                expect(withOverride.state, label).toBe('paused');
                expect(withOverride.pauseReason, label).toBe('manual');
              }
              if (mic === 'muted' || app === 'muted') {
                if (consent === 'granted' && manual === 'active')
                  expect(withOverride.state, label).toBe('paused');
                expect(
                  withOverride.blockers.filter((b) => b.kind === 'muted'),
                  label,
                ).toEqual(without.blockers.filter((b) => b.kind === 'muted'));
              }
              // The override only ever removes unknown blockers.
              expect(
                withOverride.blockers.filter((b) => b.kind !== 'unknown'),
                label,
              ).toEqual(without.blockers.filter((b) => b.kind !== 'unknown'));
              if (mode === 'default')
                expect(withOverride, label).toEqual(without);
            }
  });
});
