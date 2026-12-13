import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MuteChecks,
  splitShortcutHint,
} from '../src/renderer/components/MuteChecks';
import type {
  MuteCheckStatus,
  MuteState,
  RecordingPolicySnapshot,
} from '../src/recording-policy';

function check(
  detectorId: string,
  label: string,
  state: MuteState,
  reason: string,
  controlText: string | null,
): MuteCheckStatus {
  return {
    detectorId,
    kind:
      detectorId === 'browser-extension'
        ? 'browser-meeting-app'
        : 'system-microphone',
    label,
    verdict: state === 'unmuted' ? 'pass' : 'block',
    observation: {
      state,
      basis: state === 'unknown' ? 'unavailable' : 'reported',
      reason,
      observedAt: 1,
      controlText,
    },
  };
}

function policy(checks: MuteCheckStatus[]): RecordingPolicySnapshot {
  return {
    mode: 'strict',
    consent: 'granted',
    manual: 'active',
    checks,
    override: null,
    checking: false,
    decidedAt: 1,
    decision: {
      state: 'recording',
      pauseReason: null,
      blockers: [],
      allowedUnknown: [],
      meetingAppCheckMissing: false,
    },
  };
}

const system = check(
  'system-microphone',
  'Windows microphone mute',
  'unmuted',
  'The default microphone is not muted.',
  null,
);

describe('mute checks list', () => {
  it('shows nothing without a policy or checks', () => {
    expect(renderToStaticMarkup(<MuteChecks policy={null} />)).toBe('');
    expect(renderToStaticMarkup(<MuteChecks policy={policy([])} />)).toBe('');
  });

  it('lists each check with its label, state and reason', () => {
    const markup = renderToStaticMarkup(
      <MuteChecks
        policy={policy([
          system,
          check(
            'browser-extension',
            'Google Meet in the browser',
            'muted',
            'Google Meet reports that you are muted.',
            'Turn on microphone',
          ),
        ])}
      />,
    );
    // FE-07 nests the list under the Smart Mute section's h3.
    expect(markup).toContain('<h4 id="mute-checks-title">Mute checks</h4>');
    expect(markup).toContain('Windows microphone mute');
    expect(markup).toContain('Unmuted');
    expect(markup).toContain('The default microphone is not muted.');
    expect(markup).toContain('Google Meet in the browser');
    expect(markup).toContain('data-state="muted"');
    expect(markup).toContain('Google Meet reports that you are muted.');
  });

  it('shows the exact button text, isolated for mixed-direction text, and says it stays local', () => {
    const markup = renderToStaticMarkup(
      <MuteChecks
        policy={policy([
          check(
            'browser-extension',
            'Google Meet in the browser',
            'unmuted',
            'Google Meet reports that you are unmuted.',
            'إيقاف الميكروفون (ctrl + d)',
          ),
        ])}
      />,
    );
    expect(markup).toContain(
      'Button text: <bdi class="control-text" dir="auto">إيقاف الميكروفون <span class="control-hint">(ctrl + d)</span></bdi>',
    );
    expect(markup).toContain('Button text stays on this computer.');
  });

  it('marks an unknown check and omits button text when the check read none', () => {
    const markup = renderToStaticMarkup(
      <MuteChecks
        policy={policy([
          check(
            'browser-extension',
            'Google Meet in the browser',
            'unknown',
            'The TraceMate browser extension is not connected.',
            null,
          ),
        ])}
      />,
    );
    expect(markup).toContain('data-state="unknown"');
    expect(markup).toContain('Unknown');
    expect(markup).toContain(
      'The TraceMate browser extension is not connected.',
    );
    expect(markup).not.toContain('Button text');
  });

  it('keeps a trailing shortcut hint together without changing the text', () => {
    expect(splitShortcutHint('Turn on microphone (ctrl + d)')).toEqual([
      'Turn on microphone ',
      '(ctrl + d)',
    ]);
    expect(splitShortcutHint('إيقاف الميكروفون (ctrl + d)').join('')).toBe(
      'إيقاف الميكروفون (ctrl + d)',
    );
    expect(splitShortcutHint('Turn off microphone')).toEqual([
      'Turn off microphone',
      '',
    ]);
    expect(splitShortcutHint('(ctrl + d)')).toEqual(['(ctrl + d)', '']);
  });

  it('has no live region, so routine readings are not announced', () => {
    const markup = renderToStaticMarkup(
      <MuteChecks policy={policy([system])} />,
    );
    expect(markup).not.toContain('role="status"');
    expect(markup).not.toContain('aria-live');
  });
});
