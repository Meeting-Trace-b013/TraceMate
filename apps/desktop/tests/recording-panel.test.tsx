// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopResult } from '../src/bridge';
import {
  idleRecorderSnapshot,
  type RecorderSnapshot,
  type RecorderStatus,
} from '../src/recorder';
import type { RecordingPolicySnapshot } from '../src/recording-policy';
import { silentReading } from '../src/renderer/audio/level-meter';
import type {
  PickerState,
  PickerStatus,
} from '../src/renderer/audio/microphone-picker';
import type { RecorderViewState } from '../src/renderer/audio/recorder-controller';
import { formatRecordedTime } from '../src/renderer/audio/recording-timer';
import { RecordingPanel } from '../src/renderer/components/RecordingPanel';
import { RecordingActivityContext } from '../src/renderer/shell/recording-activity';
import { deferred } from './fakes/deferred';
import { meetingId, participant, participantId } from './fakes/api';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

// The real recorder, picker and policy need Web Audio and main. These
// stand-ins hold the state each test sets, so the panel's own logic runs.
const mocks = vi.hoisted(() => ({
  view: null as RecorderViewState | null,
  policy: null as RecordingPolicySnapshot | null,
  picker: 'live' as PickerStatus,
  uploadRenders: 0,
  pickerRenders: 0,
  selected: 'usb',
  start: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => ({
      state: mocks.view ?? initialRecorderViewState,
      start: mocks.start,
      stop: mocks.stop,
    }),
  };
});
vi.mock('../src/renderer/hooks/useRecordingPolicy', () => ({
  useRecordingPolicy: () => mocks.policy,
}));
vi.mock('../src/renderer/hooks/useBrowserExtension', () => ({
  useBrowserExtension: () => null,
}));
vi.mock('../src/renderer/components/UploadStatusPanel', () => ({
  UploadStatusPanel: () => {
    mocks.uploadRenders += 1;
    return <section className="upload-status" />;
  },
}));
vi.mock('../src/renderer/hooks/useMicrophonePicker', () => ({
  useMicrophonePicker: () => {
    mocks.pickerRenders += 1;
    const state: PickerState = {
      status: mocks.picker,
      access: { status: 'granted', canRequest: false, canOpenSettings: true },
      devices:
        mocks.picker === 'no-device'
          ? []
          : [
              { deviceId: 'usb', label: 'USB headset', isSystemDefault: true },
              {
                deviceId: 'desk',
                label: 'Desk microphone',
                isSystemDefault: false,
              },
            ],
      selectedId: mocks.picker === 'live' ? mocks.selected : null,
      notice: null,
      error: null,
      reading: silentReading,
    };
    return {
      state,
      select: vi.fn(),
      requestAccess: vi.fn(),
      checkAgain: vi.fn(),
      openSettings: vi.fn(),
    };
  },
}));

const session = {
  sessionId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  participantId,
  startedAt: '2026-12-08T10:00:00.000Z',
  clockUncertaintyMs: 50,
  chunkDurationMs: 10_000,
};

function capture(
  phase: RecorderViewState['phase'],
  snapshot: Partial<RecorderSnapshot>,
): RecorderViewState {
  return {
    phase,
    snapshot: { ...idleRecorderSnapshot, session, ...snapshot },
    error: null,
  };
}

const policy = (over: Partial<RecordingPolicySnapshot> = {}) =>
  ({
    consent: 'granted',
    manual: 'active',
    checks: [],
    checking: false,
    decidedAt: 1,
    decision: {
      state: 'recording',
      pauseReason: null,
      blockers: [],
      allowedUnknown: [],
      meetingAppCheckMissing: false,
    },
    ...over,
  }) as RecordingPolicySnapshot;

describe('recording panel (FE-07)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let enable: ReturnType<typeof deferred<DesktopResult<null>>>;
  const phases: RecorderStatus[] = [];
  const lost = new Set<(message: string) => void>();
  const signals = new Set<() => void>();
  const bridge = {
    enableMicrophone: vi.fn(() => enable.promise),
    recordAgain: vi.fn(() => enable.promise),
    disableMicrophone: vi.fn(async () => undefined),
    privacyStop: vi.fn(async () => undefined),
    onRealtimeSignal: vi.fn((listener: () => void) => {
      signals.add(listener);
      return () => signals.delete(listener);
    }),
    onMicrophoneAuthorizationLost: vi.fn(
      (listener: (message: string) => void) => {
        lost.add(listener);
        return () => lost.delete(listener);
      },
    ),
    copyExtensionPairingCode: vi.fn(),
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    mocks.view = null;
    mocks.policy = policy();
    mocks.picker = 'live';
    mocks.selected = 'usb';
    phases.length = 0;
    lost.clear();
    signals.clear();
    enable = deferred<DesktopResult<null>>();
    vi.stubGlobal('traceMate', bridge);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function render() {
    act(() =>
      root.render(
        <RecordingActivityContext.Provider
          value={(phase) => void phases.push(phase)}
        >
          <RecordingPanel
            participant={participant({ consentState: 'granted' })}
          />
        </RecordingActivityContext.Provider>,
      ),
    );
  }

  const main = () =>
    container.querySelector<HTMLButtonElement>('.recorder-main-action')!;
  const state = () =>
    container.querySelector('.recorder-state[role="status"]')?.textContent;
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    );

  const scope = { meetingId, participantId };
  const granted = async () =>
    act(async () => enable.resolve({ ok: true, value: null }));

  it('starts recording by itself, with no click and focus on one button (FR-040)', async () => {
    render();
    // The Host's start is the only press: the room asks main at once.
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(1);
    expect(bridge.enableMicrophone).toHaveBeenCalledWith(scope);
    const first = main();
    expect(first.dataset.action).toBe('privacy-stop');
    expect(state()).toContain('TraceMate is checking your recording consent.');
    // Nothing opens the microphone before main allows it.
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    first.focus();

    await granted();
    expect(container.querySelector('#microphone-title')).not.toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledWith(participantId, 'usb');
    expect(main()).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(first.dataset.action).toBe('privacy-stop');
    for (const label of [
      'Enable microphone',
      'Start recording',
      'Disable microphone',
      'Pause',
    ])
      expect(button(label)).toBeUndefined();
  });

  it('says why, offers Try again and retries on the next signal when the consent check fails', async () => {
    render();
    await act(async () =>
      enable.resolve({
        ok: false,
        error: {
          kind: 'forbidden',
          message: 'TraceMate could not confirm your recording consent.',
        },
      } as DesktopResult<null>),
    );
    expect(state()).toContain('Recording unavailable');
    expect(state()).toContain(
      'TraceMate could not confirm your recording consent. Nothing is being recorded.',
    );
    expect(main().dataset.action).toBe('retry');
    expect(main().getAttribute('aria-disabled')).toBeNull();

    // A realtime signal, such as the resync after a reconnect, tries again.
    enable = deferred<DesktopResult<null>>();
    act(() => signals.forEach((listener) => listener()));
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(2);
    await granted();
    expect(mocks.start).toHaveBeenCalledWith(participantId, 'usb');
    expect(signals.size).toBe(0);

    // Try again does the same by hand.
    enable = deferred<DesktopResult<null>>();
    act(() => lost.forEach((listener) => listener('Lost.')));
    act(() => main().click());
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(3);
  });

  it('tries again by itself after a lost connection, quietly and with growing waits', async () => {
    vi.useFakeTimers();
    try {
      render();
      await granted();
      mocks.view = capture('recording', { status: 'recording' });
      render();
      bridge.enableMicrophone.mockClear();
      bridge.enableMicrophone.mockImplementation(async () => {
        // Main reports the loss first, then answers the request.
        lost.forEach((listener) => listener('No server.'));
        return {
          ok: false,
          error: { kind: 'forbidden', message: 'No server.' },
        };
      });

      // Main is still saving the old recording: nothing may start yet.
      act(() => lost.forEach((listener) => listener('No server.')));
      mocks.view = capture('stopping', {
        status: 'stopping',
        stopReason: 'authorization-lost',
      });
      render();
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(bridge.enableMicrophone).not.toHaveBeenCalled();

      mocks.view = capture('idle', {
        stopReason: 'authorization-lost',
        error: { kind: 'authorization', message: 'No server.' },
      });
      render();
      const waits = [1_000, 2_000, 4_000, 5_000, 5_000];
      for (const [index, wait] of waits.entries()) {
        await act(async () => vi.advanceTimersByTimeAsync(wait - 1));
        expect(bridge.enableMicrophone).toHaveBeenCalledTimes(index);
        await act(async () => vi.advanceTimersByTimeAsync(1));
        expect(bridge.enableMicrophone).toHaveBeenCalledTimes(index + 1);
        expect(state()).not.toContain('checking your recording consent');
      }

      // The server is back: recording starts with no click.
      mocks.start.mockClear();
      bridge.enableMicrophone.mockImplementation(async () => ({
        ok: true,
        value: null,
      }));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(mocks.start).toHaveBeenCalledTimes(1);
      const calls = bridge.enableMicrophone.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      expect(bridge.enableMicrophone).toHaveBeenCalledTimes(calls);
    } finally {
      bridge.enableMicrophone.mockImplementation(() => enable.promise);
      vi.useRealTimers();
    }
  });

  it('never tries by itself while Privacy stop holds', async () => {
    vi.useFakeTimers();
    try {
      render();
      await act(async () =>
        enable.resolve({
          ok: false,
          error: { kind: 'forbidden', message: 'No server.' },
        }),
      );
      act(() => main().click());
      enable = deferred<DesktopResult<null>>();
      act(() =>
        [...container.querySelectorAll('button')]
          .find((item) => item.dataset.action === 'privacy-stop')
          ?.click(),
      );
      expect(bridge.privacyStop).toHaveBeenCalled();
      bridge.enableMicrophone.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      expect(bridge.enableMicrophone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['blocked', 'Microphone access is blocked for TraceMate.'],
    ['no-device', 'No microphone is connected.'],
    ['error', 'The microphone could not be opened.'],
  ] as const)(
    'shows recording as unavailable when the microphone is %s',
    async (picker, problem) => {
      mocks.picker = picker;
      render();
      await granted();
      expect(state()).toContain('Recording unavailable');
      expect(state()).toContain(problem);
      expect(mocks.start).not.toHaveBeenCalled();
      // The Microphone section says what to do; Privacy stop still holds.
      expect(button('Check Again')).toBeDefined();
      if (picker === 'blocked') expect(button('Open Settings')).toBeDefined();
      expect(main().dataset.action).toBe('privacy-stop');
      expect(
        container.querySelector<HTMLElement>('.recorder-console')!.dataset
          .recorder,
      ).toBe('unavailable');
    },
  );

  it('treats a bridge that throws at once as a refused check, with no unhandled rejection', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => void rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      bridge.enableMicrophone.mockImplementationOnce(() => {
        throw new TypeError('enableMicrophone is not a function');
      });
      render();
      await act(async () => undefined);
      expect(state()).toContain('Recording unavailable');
      expect(state()).toContain(
        'TraceMate could not verify recording authorization.',
      );
      expect(main().dataset.action).toBe('retry');
      expect(mocks.start).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('asks for access while the picker needs it', async () => {
    mocks.picker = 'needs-access';
    render();
    await granted();
    expect(state()).toContain('Allow microphone access under Microphone');
    expect(button('Allow Microphone')).toBeDefined();
  });

  it('Privacy stop holds until Record again, which lifts it and records again', async () => {
    render();
    await granted();
    mocks.view = capture('recording', { status: 'recording', chunksSaved: 1 });
    render();
    act(() => main().click());
    expect(bridge.privacyStop).toHaveBeenCalledWith(scope);
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#microphone-title')).toBeNull();

    mocks.view = capture('idle', { chunksSaved: 1, stopReason: 'user' });
    render();
    expect(state()).toContain('Recording stopped');
    expect(state()).toContain('until you select Record again');
    expect(main().dataset.action).toBe('record-again');
    // Nothing restarts by itself, whatever arrives.
    act(() => signals.forEach((listener) => listener()));
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(1);

    enable = deferred<DesktopResult<null>>();
    act(() => main().click());
    expect(bridge.recordAgain).toHaveBeenCalledWith(scope);
    expect(main().dataset.action).toBe('privacy-stop');
    await granted();
    expect(container.querySelector('#microphone-title')).not.toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(2);
  });

  it('Privacy stop before capture starts invalidates the running consent check', async () => {
    render();
    act(() => main().click());
    expect(bridge.privacyStop).toHaveBeenCalledWith(scope);
    await granted();
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(main().dataset.action).toBe('record-again');
  });

  it('offers Record again when main still holds this meeting’s Privacy stop', async () => {
    render();
    await act(async () =>
      enable.resolve({
        ok: false,
        error: {
          kind: 'conflict',
          code: 'privacy_hold',
          message: 'Privacy stop is on for this meeting.',
        },
      }),
    );
    expect(state()).toContain('Not recording');
    expect(state()).toContain('until you select Record again');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(main().dataset.action).toBe('record-again');
    expect(signals.size).toBe(0);
  });

  it('reports a lost authorization in the console and offers Try again', async () => {
    render();
    await granted();
    act(() =>
      lost.forEach((listener) =>
        listener(
          'TraceMate could not reach the server to verify recording consent. TraceMate tries again when it reconnects.',
        ),
      ),
    );
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(state()).toContain('Recording unavailable');
    expect(state()).toContain(
      'TraceMate could not reach the server to verify recording consent.',
    );
    expect(main().dataset.action).toBe('retry');
    expect(main().getAttribute('aria-disabled')).toBeNull();
    // Trying again clears the message.
    enable = deferred<DesktopResult<null>>();
    act(() => main().click());
    expect(state()).not.toContain('could not reach the server');
  });

  it('switches to another microphone by saving this recording and starting a new one', async () => {
    render();
    await granted();
    expect(mocks.start).toHaveBeenLastCalledWith(participantId, 'usb');
    enable = deferred<DesktopResult<null>>();
    mocks.selected = 'desk';
    mocks.view = capture('recording', { status: 'recording', chunksSaved: 1 });
    render();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    // The choice waits while the old recording is saved.
    expect(container.textContent).toContain('Switching to this microphone…');
    expect(
      container.querySelector<HTMLSelectElement>('#microphone-select')!
        .disabled,
    ).toBe(true);
    expect(bridge.privacyStop).not.toHaveBeenCalled();

    mocks.view = capture('idle', { chunksSaved: 1, stopReason: 'user' });
    render();
    // No Privacy stop: the room starts again at once with the new device.
    expect(bridge.disableMicrophone).not.toHaveBeenCalled();
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(2);
    expect(main().dataset.action).toBe('privacy-stop');
    await granted();
    expect(mocks.start).toHaveBeenLastCalledWith(participantId, 'desk');
  });

  it('keeps Privacy stop in the sticky console and reports the phase to the shell guard', async () => {
    render();
    await granted();
    mocks.view = capture('recording', { status: 'recording', chunksSaved: 1 });
    render();
    const panel = container.querySelector<HTMLElement>(
      'section[aria-label="Local recording"]',
    )!;
    expect(panel.dataset.capture).toBe('open');
    expect(panel.dataset.recorderPhase).toBe('recording');
    const sticky = panel.querySelector('.recorder-sticky')!;
    expect(sticky.contains(main())).toBe(true);
    expect(main().textContent).toBe('Privacy stop');
    // The workspace's navigation guard still hears the recorder phase.
    expect(phases.at(-1)).toBe('recording');
    // The member can change the microphone while recording.
    expect(
      container.querySelector<HTMLSelectElement>('#microphone-select')!
        .disabled,
    ).toBe(false);
    expect(container.textContent).toContain(
      'If you choose another microphone, TraceMate saves what it recorded',
    );

    act(() => main().click());
    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });

  it('re-renders only the console for the snapshot sent with each audio batch (FIX-02)', async () => {
    render();
    await granted();
    mocks.view = capture('recording', { status: 'recording', chunksSaved: 1 });
    render();
    const uploads = mocks.uploadRenders;
    const pickers = mocks.pickerRenders;
    expect(container.querySelector('#microphone-title')).not.toBeNull();

    // Main sends a snapshot with every 100 ms batch: 30 of them is 3 s.
    for (let batch = 1; batch <= 30; batch += 1) {
      mocks.view = capture('recording', {
        status: 'recording',
        chunksSaved: 1,
        recordedMs: batch * 100,
        elapsedMs: batch * 100,
      });
      render();
    }
    expect(mocks.uploadRenders).toBe(uploads);
    expect(mocks.pickerRenders).toBe(pickers);
    // The clocks still follow every report.
    expect(container.querySelector('.recorder-clocks')?.textContent).toContain(
      formatRecordedTime(3_000),
    );
    expect(main().textContent).toBe('Privacy stop');
  });

  it('says the microphone is off while paused', async () => {
    render();
    await granted();
    mocks.view = capture('paused', {
      status: 'paused',
      pauseReason: 'mute_detected',
      chunksSaved: 1,
    });
    render();
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(
      container.querySelector('#microphone-released-title')?.closest('section')
        ?.textContent,
    ).toContain('Microphone off while paused');
    expect(state()).toContain('Smart Mute found your microphone muted.');
    expect(phases.at(-1)).toBe('paused');
  });

  it('opens the capture state only while a session runs', () => {
    render();
    expect(
      container.querySelector<HTMLElement>('.recorder-panel')!.dataset.capture,
    ).toBeUndefined();
    expect(phases.at(-1)).toBe('idle');
  });

  it('explains Smart Mute before a session and shows the checks during one', () => {
    mocks.policy = policy();
    render();
    // One Smart Mute behaviour, so no mode is named (ADR 042).
    expect(container.querySelector('.recorder-panel-mode')).toBeNull();
    const section = container.querySelector<HTMLElement>('.smart-mute')!;
    expect(section.dataset.mode).toBeUndefined();
    expect(section.textContent).not.toMatch(/Strict|Default mode/u);
    expect(section.textContent).toContain(
      'If a check cannot tell, recording continues',
    );
    expect(section.textContent).toContain('The checks run while you record.');
    expect(section.textContent).toContain(
      'Smart Mute never restarts a recording you ended with Privacy stop.',
    );
    expect(section.querySelector('.smart-mute-summary')).toBeNull();

    mocks.policy = policy({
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
    });
    mocks.view = capture('paused', {
      status: 'paused',
      pauseReason: 'mute_detected',
    });
    render();
    expect(container.querySelector('.smart-mute-summary')?.textContent).toMatch(
      /Mute status\s*Muted/u,
    );
    expect(container.querySelector('#mute-checks-title')?.tagName).toBe('H4');
    expect(state()).toContain('(macOS input volume)');
  });
});
