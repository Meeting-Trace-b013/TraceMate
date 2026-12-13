// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idleRecorderSnapshot, type RecorderSnapshot } from '../src/recorder';
import { silentReading } from '../src/renderer/audio/level-meter';
import {
  initialRecorderViewState,
  type RecorderViewState,
} from '../src/renderer/audio/recorder-controller';
import {
  LevelMeter,
  MicrophonePanel,
  type MicrophonePickerView,
} from '../src/renderer/components/MicrophonePanel';
import {
  RecorderControls,
  recorderDisplay,
  type RecorderControlsProps,
} from '../src/renderer/components/RecorderControls';
import type { MicrophoneSetup } from '../src/renderer/components/recorder-copy';
import type { RecordingPolicySnapshot } from '../src/recording-policy';
import { ParticipantRecorder } from '../src/renderer/components/RecordingPanel';
import { participant, participantId } from './fakes/api';

const session = {
  sessionId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  participantId,
  startedAt: '2026-12-08T10:00:00.000Z',
  clockUncertaintyMs: 50,
  chunkDurationMs: 10_000,
};

function view(
  phase: RecorderViewState['phase'],
  snapshot: Partial<RecorderSnapshot> = {},
  error: string | null = null,
): RecorderViewState {
  return { phase, snapshot: { ...idleRecorderSnapshot, ...snapshot }, error };
}

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/** Parses static markup so tests read elements, not attribute order. */
function parse(markup: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = markup;
  return host;
}

const mainButton = (host: ParentNode) =>
  host.querySelector<HTMLButtonElement>('.recorder-main-action')!;

function buttonNamed(host: ParentNode, label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === label,
  );
}

function render(state: RecorderViewState, canStart = true) {
  return renderToStaticMarkup(
    <RecorderControls
      view={state}
      participantId={participantId}
      canStart={canStart}
      onStart={vi.fn()}
      onStop={vi.fn()}
      onPause={vi.fn()}
      onResume={vi.fn()}
    />,
  );
}

describe('recorder controls', () => {
  it('offers Start only when a microphone is ready and says nothing is recorded yet', () => {
    const ready = parse(render(initialRecorderViewState));
    expect(ready.textContent).toContain('Ready to record');
    expect(ready.textContent).toContain('Nothing is recorded until you start.');
    const start = mainButton(ready);
    expect(start.dataset.action).toBe('start-recording');
    expect(start.textContent).toBe('Start recording');
    expect(start.getAttribute('aria-disabled')).toBeNull();
    expect(start.disabled).toBe(false);
    expect(ready.textContent).not.toContain('Stop recording');

    // FE-07: an unavailable Start stays focusable instead of `disabled`.
    const blocked = mainButton(parse(render(initialRecorderViewState, false)));
    expect(blocked.dataset.action).toBe('start-recording');
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(blocked.disabled).toBe(false);
  });

  it('shows local capture and the saved count while recording', () => {
    const first = render(
      view('recording', { status: 'recording', session, chunksSaved: 0 }),
    );
    expect(first).toContain('data-status="recorder-recording"');
    expect(first).toContain('>Recording<');
    expect(first).toContain('every 10 seconds');
    expect(first).toContain('Stop recording');
    expect(first).not.toContain('Start recording');
    expect(first).not.toMatch(/upload/iu);

    expect(
      render(
        view('recording', { status: 'recording', session, chunksSaved: 3 }),
      ),
    ).toContain('3 chunks saved on this computer.');
    expect(
      render(view('stopping', { status: 'stopping', session, chunksSaved: 1 })),
    ).toContain('1 chunk saved on this computer.');
  });

  it('keeps the button focusable during a transition and ignores presses', () => {
    // Regression: disabling the focused button moved keyboard focus to the
    // page when Start was pressed with Enter.
    const starting = mainButton(parse(render(view('starting'))));
    expect(starting.dataset.action).toBe('start-recording');
    expect(starting.getAttribute('aria-disabled')).toBe('true');
    expect(starting.getAttribute('aria-busy')).toBe('true');
    expect(starting.disabled).toBe(false);
    const stopping = mainButton(
      parse(
        render(
          view('stopping', { status: 'stopping', session, chunksSaved: 1 }),
        ),
      ),
    );
    expect(stopping.dataset.action).toBe('stop-recording');
    expect(stopping.getAttribute('aria-disabled')).toBe('true');
    expect(stopping.getAttribute('aria-busy')).toBe('true');
    expect(stopping.disabled).toBe(false);
  });

  it('offers Resume for manual pauses and lets the participant hold a Smart Mute pause', () => {
    const manual = render(
      view('paused', {
        status: 'paused',
        session,
        pauseReason: 'manual',
        chunksSaved: 1,
      }),
    );
    expect(manual).toContain('Recording paused');
    expect(manual).toContain('Paused by you.');
    expect(manual).toContain('>Resume</button>');
    expect(manual).toContain('>Stop recording</button>');
    expect(manual).toContain('>Open folder</button>');
    const strict = render(
      view('paused', {
        status: 'paused',
        session,
        pauseReason: 'mute_unavailable',
      }),
    );
    expect(strict).toContain('Strict mode is waiting for mute detection.');
    expect(strict).toContain('>Keep paused</button>');
    expect(strict).not.toContain('>Resume</button>');
    expect(strict).not.toContain('>Open folder</button>');
  });

  it('reports a stop and keeps the saved count', () => {
    const stopped = render(
      view('idle', { session, chunksSaved: 4, stopReason: 'user' }),
    );
    expect(stopped).toContain('Recording stopped');
    expect(stopped).toContain('4 chunks saved on this computer.');
    expect(stopped).not.toContain('role="alert"');
  });

  it('announces reconnecting with capture paused and preserves the Stop action', () => {
    const recovery = {
      status: 'paused',
      session,
      reconnecting: true,
      pauseReason: 'authorization_unavailable',
    } as const;
    const markup = render(view('paused', recovery), false);
    expect(markup).toContain('role="status" aria-atomic="true"');
    expect(markup).toContain('Reconnecting</p>');
    expect(markup).toContain(
      'Audio is paused while TraceMate verifies recording consent.',
    );
    const host = parse(markup);
    const stop = mainButton(host);
    expect(stop.textContent).toBe('Stop recording');
    expect(stop.getAttribute('aria-disabled')).toBeNull();
    expect(buttonNamed(host, 'Keep paused')).toBeDefined();
    expect(buttonNamed(host, 'Start recording')).toBeUndefined();
    const manual = parse(
      render(view('paused', { ...recovery, pauseReason: 'manual' }), false),
    );
    expect(buttonNamed(manual, 'Resume')?.getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  it('explains an interruption such as an unplugged microphone', () => {
    const message =
      'The microphone was disconnected, so recording stopped. Audio saved before then is kept.';
    const markup = render(
      view('idle', {
        session,
        chunksSaved: 2,
        stopReason: 'device-lost',
        error: { kind: 'device-lost', message },
      }),
    );
    expect(markup).toContain('Recording interrupted');
    expect(markup).toContain('data-status="recorder-interrupted"');
    const alert = parse(markup).querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(message);
    // FE-07: every interruption names the next step.
    expect(alert?.textContent).toContain(
      'Next step: Reconnect your microphone, then enable it and start recording again.',
    );
    expect(parse(markup).querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(markup).toContain('2 chunks saved on this computer.');
  });

  it.each([
    ['capture', /choose a different input device/u],
    ['storage', /free space/u],
    ['authorization', /meeting is still live/u],
  ] as const)(
    'names the next step after a %s interruption (FE-07)',
    (kind, next) => {
      const alert = parse(
        render(
          view('idle', {
            session,
            chunksSaved: 1,
            stopReason:
              kind === 'authorization'
                ? 'authorization-lost'
                : kind === 'storage'
                  ? 'storage-failed'
                  : 'capture-failed',
            error: { kind, message: 'Recording stopped.' },
          }),
        ),
      ).querySelector('[role="alert"]');
      expect(alert?.textContent).toMatch(next);
    },
  );

  it('shows why Start failed next to the action', () => {
    const markup = render(
      view('idle', {}, 'TraceMate could not save audio on this computer.'),
    );
    expect(markup).toContain(
      'role="alert">TraceMate could not save audio on this computer.',
    );
  });

  it('ignores another participant’s last session', () => {
    expect(
      recorderDisplay(
        view('idle', {
          session: {
            ...session,
            participantId: '66666666-6666-4666-8666-666666666666',
          },
          stopReason: 'device-lost',
          error: { kind: 'device-lost', message: 'x' },
        }),
        participantId,
      ),
    ).toBe('ready');
    expect(
      recorderDisplay(
        view('idle', { session, stopReason: 'user' }),
        participantId.toUpperCase(),
      ),
    ).toBe('stopped');
  });
});

describe('microphone panel while recording', () => {
  const picker: MicrophonePickerView = {
    state: {
      status: 'live',
      access: { status: 'granted', canRequest: false, canOpenSettings: true },
      devices: [
        { deviceId: 'default', label: 'System default', isSystemDefault: true },
        { deviceId: 'usb', label: 'USB headset', isSystemDefault: false },
      ],
      selectedId: 'usb',
      notice: null,
      error: null,
      reading: silentReading,
    },
    select: vi.fn(),
    requestAccess: vi.fn(),
    checkAgain: vi.fn(),
    openSettings: vi.fn(),
  };

  it('locks the device choice and explains why', () => {
    const locked = renderToStaticMarkup(
      <MicrophonePanel picker={picker} locked>
        <p>controls</p>
      </MicrophonePanel>,
    );
    expect(locked).toMatch(/<select[^>]*disabled=""/u);
    expect(locked).toContain('aria-describedby="microphone-locked"');
    expect(locked).toContain('Stop recording to change the microphone.');
    expect(locked).toContain('<p>controls</p>');

    const open = renderToStaticMarkup(<MicrophonePanel picker={picker} />);
    expect(open).not.toMatch(/<select[^>]*disabled=""/u);
    expect(open).not.toContain('microphone-locked');
  });
});

describe('input level (FE-07)', () => {
  const meter = (over: Partial<typeof silentReading>) =>
    parse(
      renderToStaticMarkup(
        <LevelMeter
          reading={{ ...silentReading, measuredAt: 5_000, ...over }}
        />,
      ),
    );

  it('reports the measured level and dB value, not a made-up one', () => {
    const host = meter({ level: 0.5, peak: 0.6, rmsDb: -30.4, peakDb: -24 });
    const bar = host.querySelector<HTMLElement>('[role="meter"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(bar.getAttribute('aria-valuetext')).toBe('-30 dB');
    expect(bar.style.getPropertyValue('--level')).toBe('0.500');
    expect(bar.style.getPropertyValue('--peak')).toBe('0.600');
    expect(host.querySelector('.level')?.getAttribute('data-level')).toBe(
      'signal',
    );
    expect(host.querySelector('.level-hint')?.textContent).toBe(
      'Speak to check that the bar moves.',
    );
  });

  it('says No signal only after continuous silence', () => {
    expect(
      meter({ digitalSilence: true, silentSince: 4_900, level: 0.4 })
        .querySelector('.level')
        ?.getAttribute('data-level'),
    ).toBe('signal');
    const silent = meter({ digitalSilence: true, silentSince: 3_000 });
    expect(silent.querySelector('.level')?.getAttribute('data-level')).toBe(
      'silent',
    );
    expect(silent.querySelector('.level-hint')?.textContent).toBe(
      'No signal. The input is digitally silent.',
    );
  });

  it('warns about clipping', () => {
    const loud = meter({ level: 0.95, peak: 1 });
    expect(loud.querySelector('.level-hint')?.textContent).toMatch(
      /Very loud/u,
    );
  });
});

describe('participant recorder', () => {
  it.each(['pending', 'declined', 'withdrawn'] as const)(
    'mounts nothing while consent is %s',
    (consentState) => {
      expect(
        renderToStaticMarkup(
          <ParticipantRecorder participant={participant({ consentState })} />,
        ),
      ).toBe('');
    },
  );

  it('requires deliberate microphone enablement after a grant', () => {
    const host = parse(
      renderToStaticMarkup(
        <ParticipantRecorder
          participant={participant({ consentState: 'granted' })}
        />,
      ),
    );
    expect(host.querySelector('#microphone-title')).toBeNull();
    // FE-07: one main button enables the microphone, then starts, then
    // stops, so Start is not offered before the microphone is on.
    const main = mainButton(host);
    expect(main.dataset.action).toBe('enable-microphone');
    expect(main.textContent).toBe('Enable microphone');
    expect(buttonNamed(host, 'Start recording')).toBeUndefined();
    expect(host.textContent).toContain('Not recording');
    expect(host.textContent).toContain('Captured audio');
    expect(host.textContent).toContain('Elapsed');
  });
});

describe('recorder console (FE-07)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const handlers = () => ({
    onStart: vi.fn(),
    onStop: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onEnable: vi.fn(),
  });

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function show(
    state: RecorderViewState,
    props: Partial<RecorderControlsProps> = {},
  ) {
    act(() =>
      root.render(
        <RecorderControls
          view={state}
          participantId={participantId}
          canStart={false}
          {...handlers()}
          {...props}
        />,
      ),
    );
    return mainButton(container);
  }

  const off: MicrophoneSetup = { stage: 'off', enabled: false };

  it('keeps one focused main button from Enable through Start to Stop', () => {
    const calls = handlers();
    const enable = show(initialRecorderViewState, {
      ...calls,
      microphone: off,
    });
    expect(enable.dataset.action).toBe('enable-microphone');
    enable.focus();
    act(() => enable.click());
    expect(calls.onEnable).toHaveBeenCalledTimes(1);

    // Main checks consent: the button says so and ignores presses.
    const checking = show(initialRecorderViewState, {
      ...calls,
      microphone: { stage: 'enabling', enabled: false },
    });
    expect(checking).toBe(enable);
    expect(checking.textContent).toBe('Checking consent…');
    expect(checking.getAttribute('aria-disabled')).toBe('true');
    act(() => checking.click());
    expect(calls.onEnable).toHaveBeenCalledTimes(1);

    const start = show(initialRecorderViewState, {
      ...calls,
      canStart: true,
      microphone: { stage: 'ready', enabled: true },
    });
    expect(start).toBe(enable);
    expect(start.dataset.action).toBe('start-recording');
    act(() => start.click());
    expect(calls.onStart).toHaveBeenCalledTimes(1);

    const starting = show(view('starting'), {
      ...calls,
      microphone: { stage: 'ready', enabled: true },
    });
    act(() => starting.click());
    expect(calls.onStart).toHaveBeenCalledTimes(1);

    const stop = show(
      view('recording', { status: 'recording', session, chunksSaved: 1 }),
      { ...calls, microphone: { stage: 'ready', enabled: true } },
    );
    expect(stop).toBe(enable);
    expect(stop.dataset.action).toBe('stop-recording');
    expect(document.activeElement).toBe(stop);
    act(() => stop.click());
    expect(calls.onStop).toHaveBeenCalledTimes(1);
  });

  it('pauses and resumes from the second button', () => {
    const calls = handlers();
    show(view('recording', { status: 'recording', session }), calls);
    act(() => buttonNamed(container, 'Pause')!.click());
    expect(calls.onPause).toHaveBeenCalledTimes(1);
    show(
      view('paused', { status: 'paused', session, pauseReason: 'manual' }),
      calls,
    );
    act(() => buttonNamed(container, 'Resume')!.click());
    expect(calls.onResume).toHaveBeenCalledTimes(1);
  });

  it('says recording is unavailable when the microphone cannot be used', () => {
    const start = show(initialRecorderViewState, {
      microphone: {
        stage: 'unavailable',
        enabled: true,
        problem: 'Microphone access is blocked for TraceMate.',
      },
    });
    const console = container.querySelector<HTMLElement>('.recorder-console')!;
    expect(console.dataset.recorder).toBe('unavailable');
    expect(console.dataset.tone).toBe('warning');
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Recording unavailableMicrophone access is blocked for TraceMate. Nothing is being recorded.',
    );
    expect(start.getAttribute('aria-disabled')).toBe('true');
  });

  it('offers Enable again with the consent check failure when enabling fails', () => {
    const enable = show(initialRecorderViewState, {
      microphone: {
        stage: 'unavailable',
        enabled: false,
        problem: 'Recording consent could not be verified.',
      },
    });
    expect(enable.dataset.action).toBe('enable-microphone');
    expect(enable.getAttribute('aria-disabled')).toBeNull();
    expect(container.textContent).toContain(
      'Recording consent could not be verified. Nothing is being recorded.',
    );
  });

  it('names the checks behind a Smart Mute pause', () => {
    const policy = {
      mode: 'default',
      consent: 'granted',
      manual: 'active',
      override: null,
      checking: false,
      decidedAt: 1,
      checks: [
        {
          detectorId: 'system-microphone',
          kind: 'system-microphone',
          label: 'macOS input volume',
          verdict: 'block',
          observation: {
            state: 'muted',
            basis: 'reported',
            reason: 'Input volume is zero.',
            observedAt: 1,
            controlText: null,
          },
        },
      ],
      decision: {
        state: 'paused',
        pauseReason: 'mute_detected',
        blockers: [{ kind: 'muted', detectorId: 'system-microphone' }],
        allowedUnknown: [],
        meetingAppCheckMissing: false,
      },
    } as RecordingPolicySnapshot;
    show(
      view('paused', {
        status: 'paused',
        session,
        pauseReason: 'mute_detected',
      }),
      { policy },
    );
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Smart Mute found your microphone muted (macOS input volume). Recording resumes on its own when you unmute.',
    );
    expect(buttonNamed(container, 'Keep paused')).toBeDefined();
    const hint = container.querySelector('.recorder-hint');
    expect(
      buttonNamed(container, 'Keep paused')?.getAttribute('aria-describedby'),
    ).toBe(hint?.id);
  });

  it('gives the console the recording tone only while capture runs', () => {
    show(view('recording', { status: 'recording', session }));
    expect(
      container.querySelector<HTMLElement>('.recorder-console')!.dataset.tone,
    ).toBe('recording');
    show(view('paused', { status: 'paused', session, pauseReason: 'manual' }));
    expect(
      container.querySelector<HTMLElement>('.recorder-console')!.dataset.tone,
    ).toBe('warning');
    show(view('idle', { session, stopReason: 'user', chunksSaved: 2 }));
    expect(
      container.querySelector<HTMLElement>('.recorder-console')!.dataset.tone,
    ).toBe('neutral');
  });

  it('shows the resume transition as resuming, not starting', () => {
    show(
      view('starting', {
        status: 'recording',
        session,
        captureGeneration: 2,
      }),
    );
    expect(container.textContent).toContain('Resuming recording…');
    expect(mainButton(container).dataset.action).toBe('stop-recording');
  });
});
