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

function render(
  state: RecorderViewState,
  props: Partial<RecorderControlsProps> = {},
) {
  return renderToStaticMarkup(
    <RecorderControls
      view={state}
      participantId={participantId}
      onStop={vi.fn()}
      onRecordAgain={vi.fn()}
      onRetry={vi.fn()}
      {...props}
    />,
  );
}

describe('recorder controls', () => {
  it('offers only Privacy stop while recording starts by itself (FR-040)', () => {
    const ready = parse(
      render(initialRecorderViewState, {
        microphone: { stage: 'ready', enabled: true },
      }),
    );
    expect(ready.textContent).toContain('Starting recording…');
    expect(ready.textContent).toContain('Recording starts in a moment.');
    const stop = mainButton(ready);
    expect(stop.dataset.action).toBe('privacy-stop');
    expect(stop.textContent).toBe('Privacy stop');
    expect(stop.getAttribute('aria-disabled')).toBeNull();
    expect(stop.disabled).toBe(false);
    // Nothing to enable, start, pause or resume.
    expect(ready.querySelectorAll('button')).toHaveLength(1);
    for (const label of [
      'Enable microphone',
      'Start recording',
      'Pause',
      'Resume',
      'Keep paused',
    ])
      expect(buttonNamed(ready, label)).toBeUndefined();

    const checking = parse(
      render(initialRecorderViewState, {
        microphone: { stage: 'enabling', enabled: false },
      }),
    );
    expect(checking.textContent).toContain(
      'The Host started recording. TraceMate is checking your recording consent.',
    );
    // Privacy stop stays available before capture starts.
    expect(mainButton(checking).getAttribute('aria-disabled')).toBeNull();
  });

  it('shows local capture and the saved count while recording', () => {
    const first = render(
      view('recording', { status: 'recording', session, chunksSaved: 0 }),
    );
    expect(first).toContain('data-status="recorder-recording"');
    expect(first).toContain('>Recording<');
    expect(first).toContain('every 10 seconds');
    expect(first).toContain('>Privacy stop</button>');
    expect(first).not.toContain('>Pause</button>');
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
    // page when it was pressed with Enter.
    const starting = mainButton(parse(render(view('starting'))));
    expect(starting.dataset.action).toBe('privacy-stop');
    expect(starting.getAttribute('aria-disabled')).toBeNull();
    expect(starting.disabled).toBe(false);
    const stopping = mainButton(
      parse(
        render(
          view('stopping', { status: 'stopping', session, chunksSaved: 1 }),
        ),
      ),
    );
    expect(stopping.dataset.action).toBe('privacy-stop');
    expect(stopping.getAttribute('aria-disabled')).toBe('true');
    expect(stopping.getAttribute('aria-busy')).toBe('true');
    expect(stopping.disabled).toBe(false);
  });

  it('offers no Pause, Resume or Keep paused: only Smart Mute pauses', () => {
    const paused = parse(
      render(
        view('paused', {
          status: 'paused',
          session,
          pauseReason: 'mute_detected',
          chunksSaved: 1,
        }),
      ),
    );
    expect(paused.textContent).toContain('Recording paused');
    expect(paused.textContent).toContain(
      'Smart Mute found your microphone muted.',
    );
    expect(mainButton(paused).textContent).toBe('Privacy stop');
    expect(buttonNamed(paused, 'Open folder')).toBeDefined();
    for (const label of ['Pause', 'Resume', 'Keep paused'])
      expect(buttonNamed(paused, label)).toBeUndefined();
    expect(paused.querySelector('.recorder-hint')).toBeNull();
  });

  it('after a Privacy stop offers Record again and says nothing restarts by itself', () => {
    const stopped = parse(
      render(view('idle', { session, chunksSaved: 4, stopReason: 'user' }), {
        held: true,
      }),
    );
    expect(stopped.textContent).toContain('Recording stopped');
    expect(stopped.textContent).toContain(
      'Privacy stop is on. Nothing is recorded in this meeting until you select Record again.',
    );
    expect(stopped.textContent).toContain('4 chunks saved on this computer.');
    expect(stopped.querySelector('[role="alert"]')).toBeNull();
    const again = mainButton(stopped);
    expect(again.dataset.action).toBe('record-again');
    expect(again.textContent).toBe('Record again');

    // Reopening the room while the stop holds shows the same choice.
    const reopened = parse(render(initialRecorderViewState, { held: true }));
    expect(reopened.textContent).toContain('Not recording');
    expect(reopened.textContent).toContain('until you select Record again');
    expect(mainButton(reopened).dataset.action).toBe('record-again');
  });

  it('announces recording offline and keeps the Stop action (FR-040)', () => {
    const offline = {
      status: 'recording',
      session,
      captureGeneration: 1,
      reconnecting: true,
    } as const;
    const markup = render(view('recording', offline));
    expect(markup).toContain('role="status" aria-atomic="true"');
    expect(markup).toContain('Recording offline</p>');
    expect(markup).toContain('Recording stops after 10 minutes offline.');
    const host = parse(markup);
    const stop = mainButton(host);
    expect(stop.textContent).toBe('Privacy stop');
    expect(stop.getAttribute('aria-disabled')).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(1);
  });

  it('says muted, not offline, while Smart Mute pauses an offline recording', () => {
    const markup = render(
      view('paused', {
        status: 'paused',
        session,
        reconnecting: true,
        pauseReason: 'mute_detected',
      }),
    );
    expect(markup).toContain('Recording paused</p>');
    expect(markup).not.toContain('Recording offline');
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
      'Next step: Reconnect your microphone, then select Try again.',
    );
    expect(parse(markup).querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(markup).toContain('2 chunks saved on this computer.');
    const retry = mainButton(parse(markup));
    expect(retry.dataset.action).toBe('retry');
    expect(retry.textContent).toBe('Try again');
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

  it('shows why the start failed next to the action', () => {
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

  it('locks the device choice while switching and says so', () => {
    const locked = renderToStaticMarkup(
      <MicrophonePanel picker={picker} locked>
        <p>controls</p>
      </MicrophonePanel>,
    );
    expect(locked).toMatch(/<select[^>]*disabled=""/u);
    expect(locked).toContain('aria-describedby="microphone-locked"');
    expect(locked).toContain('Switching to this microphone…');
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

  it('starts by itself after a grant, with no Enable or Start button (FR-040)', () => {
    const host = parse(
      renderToStaticMarkup(
        <ParticipantRecorder
          participant={participant({ consentState: 'granted' })}
        />,
      ),
    );
    // The microphone section appears once main allows it, so nothing opens
    // before the consent check.
    expect(host.querySelector('#microphone-title')).toBeNull();
    const main = mainButton(host);
    expect(main.dataset.action).toBe('privacy-stop');
    expect(main.textContent).toBe('Privacy stop');
    expect(buttonNamed(host, 'Enable microphone')).toBeUndefined();
    expect(buttonNamed(host, 'Start recording')).toBeUndefined();
    expect(buttonNamed(host, 'Disable microphone')).toBeUndefined();
    expect(host.textContent).toContain('Starting recording…');
    expect(host.textContent).toContain('Captured audio');
    expect(host.textContent).toContain('Elapsed');
  });
});

describe('recorder console (FE-07)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const handlers = () => ({
    onStop: vi.fn(),
    onRecordAgain: vi.fn(),
    onRetry: vi.fn(),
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
          {...handlers()}
          {...props}
        />,
      ),
    );
    return mainButton(container);
  }

  it('keeps one focused main button from Privacy stop to Record again and back', () => {
    const calls = handlers();
    const ready = { stage: 'ready', enabled: true } as const;
    const recording = view('recording', {
      status: 'recording',
      session,
      chunksSaved: 1,
    });
    const stop = show(recording, { ...calls, microphone: ready });
    expect(stop.dataset.action).toBe('privacy-stop');
    stop.focus();
    act(() => stop.click());
    expect(calls.onStop).toHaveBeenCalledTimes(1);

    // Saving the last chunk: the button waits and ignores presses.
    const stopping = show(
      view('stopping', { status: 'stopping', session, chunksSaved: 1 }),
      { ...calls, held: true },
    );
    expect(stopping).toBe(stop);
    expect(stopping.getAttribute('aria-disabled')).toBe('true');
    act(() => stopping.click());
    expect(calls.onStop).toHaveBeenCalledTimes(1);

    const again = show(
      view('idle', { session, chunksSaved: 1, stopReason: 'user' }),
      { ...calls, held: true, microphone: { stage: 'off', enabled: false } },
    );
    expect(again).toBe(stop);
    expect(again.dataset.action).toBe('record-again');
    expect(document.activeElement).toBe(again);
    act(() => again.click());
    expect(calls.onRecordAgain).toHaveBeenCalledTimes(1);

    // Record again: the new start replaces the last session's end.
    const restarting = show(
      view('idle', { session, chunksSaved: 1, stopReason: 'user' }),
      { ...calls, microphone: { stage: 'enabling', enabled: false } },
    );
    expect(restarting).toBe(stop);
    expect(restarting.dataset.action).toBe('privacy-stop');
    expect(container.textContent).toContain('Starting recording…');
    expect(container.textContent).not.toContain('Recording stopped');
    expect(calls.onRetry).not.toHaveBeenCalled();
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
    // The Microphone section offers Open Settings; Privacy stop still holds.
    expect(start.dataset.action).toBe('privacy-stop');
    expect(start.getAttribute('aria-disabled')).toBeNull();
  });

  it('offers Try again with the consent check failure when the start fails', () => {
    const calls = handlers();
    const retry = show(initialRecorderViewState, {
      ...calls,
      microphone: {
        stage: 'unavailable',
        enabled: false,
        problem: 'Recording consent could not be verified.',
      },
    });
    expect(retry.dataset.action).toBe('retry');
    expect(retry.getAttribute('aria-disabled')).toBeNull();
    act(() => retry.click());
    expect(calls.onRetry).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(
      'Recording consent could not be verified. Nothing is being recorded.',
    );
  });

  it('names the checks behind a Smart Mute pause', () => {
    const policy = {
      consent: 'granted',
      manual: 'active',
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
    expect(buttonNamed(container, 'Keep paused')).toBeUndefined();
  });

  it('gives the console the recording tone only while capture runs', () => {
    show(view('recording', { status: 'recording', session }));
    expect(
      container.querySelector<HTMLElement>('.recorder-console')!.dataset.tone,
    ).toBe('recording');
    show(
      view('paused', {
        status: 'paused',
        session,
        pauseReason: 'mute_detected',
      }),
    );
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
    expect(mainButton(container).dataset.action).toBe('privacy-stop');
  });
});
