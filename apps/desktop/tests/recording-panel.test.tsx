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
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => ({
      state: mocks.view ?? initialRecorderViewState,
      start: mocks.start,
      pause: mocks.pause,
      resume: mocks.resume,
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
          : [{ deviceId: 'usb', label: 'USB headset', isSystemDefault: true }],
      selectedId: mocks.picker === 'live' ? 'usb' : null,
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
    mode: 'default',
    consent: 'granted',
    manual: 'active',
    checks: [],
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
    ...over,
  }) as RecordingPolicySnapshot;

describe('recording panel (FE-07)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let enable: ReturnType<typeof deferred<DesktopResult<null>>>;
  const phases: RecorderStatus[] = [];
  const lost = new Set<(message: string) => void>();
  const bridge = {
    enableMicrophone: vi.fn(() => enable.promise),
    disableMicrophone: vi.fn(async () => undefined),
    onMicrophoneAuthorizationLost: vi.fn(
      (listener: (message: string) => void) => {
        lost.add(listener);
        return () => lost.delete(listener);
      },
    ),
    requestUnknownOverride: vi.fn(),
    copyExtensionPairingCode: vi.fn(),
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    mocks.view = null;
    mocks.policy = policy();
    mocks.picker = 'live';
    phases.length = 0;
    lost.clear();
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

  async function enableMicrophone() {
    act(() => main().click());
    await act(async () => enable.resolve({ ok: true, value: null }));
  }

  it('enables the microphone, then starts capture on its own, with focus on one button (ADR 040)', async () => {
    render();
    const first = main();
    expect(first.dataset.action).toBe('enable-microphone');
    expect(container.querySelector('#microphone-title')).toBeNull();
    first.focus();

    act(() => first.click());
    expect(bridge.enableMicrophone).toHaveBeenCalledWith({
      meetingId,
      participantId,
    });
    expect(main()).toBe(first);
    expect(first.textContent).toBe('Checking consent…');
    expect(first.getAttribute('aria-disabled')).toBe('true');
    act(() => first.click());
    expect(bridge.enableMicrophone).toHaveBeenCalledTimes(1);

    await act(async () => enable.resolve({ ok: true, value: null }));
    expect(container.querySelector('#microphone-title')).not.toBeNull();
    expect(main()).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(first.dataset.action).toBe('start-recording');
    expect(state()).toContain('Ready to record');
    // The group window is open, so capture starts without a manual Start.
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledWith(participantId, 'usb');
    expect(first.textContent).toBe('Preparing microphone…');

    // There is no manual Start: the button cannot open a second capture.
    act(() => first.click());
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it('keeps Enable available and says why when the consent check fails', async () => {
    render();
    act(() => main().click());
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
    expect(main().dataset.action).toBe('enable-microphone');
    expect(main().getAttribute('aria-disabled')).toBeNull();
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
      await enableMicrophone();
      expect(state()).toContain('Recording unavailable');
      expect(state()).toContain(problem);
      expect(main().dataset.action).toBe('start-recording');
      expect(main().getAttribute('aria-disabled')).toBe('true');
      expect(
        container.querySelector<HTMLElement>('.recorder-console')!.dataset
          .recorder,
      ).toBe('unavailable');
    },
  );

  it('asks for access while the picker needs it', async () => {
    mocks.picker = 'needs-access';
    render();
    await enableMicrophone();
    expect(state()).toContain('Allow microphone access under Microphone');
    expect(button('Allow Microphone')).toBeDefined();
  });

  it('closes the preview again with Disable microphone', async () => {
    render();
    await enableMicrophone();
    act(() => button('Disable microphone')!.click());
    expect(bridge.disableMicrophone).toHaveBeenCalledWith({
      meetingId,
      participantId,
    });
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(main().dataset.action).toBe('enable-microphone');
  });

  it('reports a lost authorization in the console and offers Enable again', async () => {
    render();
    await enableMicrophone();
    expect(main().dataset.action).toBe('start-recording');
    act(() =>
      lost.forEach((listener) =>
        listener(
          'TraceMate could not reach the server to verify recording consent. Reconnect and enable the microphone again.',
        ),
      ),
    );
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(state()).toContain('Recording unavailable');
    expect(state()).toContain(
      'TraceMate could not reach the server to verify recording consent.',
    );
    expect(main().dataset.action).toBe('enable-microphone');
    expect(main().getAttribute('aria-disabled')).toBeNull();
    // Enabling again clears the message.
    act(() => main().click());
    expect(state()).not.toContain('could not reach the server');
  });

  it('keeps Privacy stop in the sticky console and reports the phase to the shell guard', async () => {
    render();
    await enableMicrophone();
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
    // The device is locked while recording.
    expect(
      container.querySelector<HTMLSelectElement>('#microphone-select')!
        .disabled,
    ).toBe(true);

    act(() => main().click());
    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });

  it('re-renders only the console for the snapshot sent with each audio batch (FIX-02)', async () => {
    render();
    await enableMicrophone();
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
    await enableMicrophone();
    mocks.view = capture('paused', {
      status: 'paused',
      pauseReason: 'manual',
      chunksSaved: 1,
    });
    render();
    expect(container.querySelector('#microphone-title')).toBeNull();
    expect(
      container.querySelector('#microphone-released-title')?.closest('section')
        ?.textContent,
    ).toContain('Microphone off while paused');
    expect(state()).toContain('Paused by you.');
    expect(phases.at(-1)).toBe('paused');
  });

  it('opens the capture state only while a session runs', () => {
    render();
    expect(
      container.querySelector<HTMLElement>('.recorder-panel')!.dataset.capture,
    ).toBeUndefined();
    expect(phases.at(-1)).toBe('idle');
  });

  it('shows the Smart Mute mode before a session and the checks during one', () => {
    mocks.policy = policy({ mode: 'strict' });
    render();
    expect(container.querySelector('.recorder-panel-mode')?.textContent).toBe(
      'Smart Mute: Strict',
    );
    const section = container.querySelector<HTMLElement>('.smart-mute')!;
    expect(section.dataset.mode).toBe('strict');
    expect(section.textContent).toContain('Strict mode');
    expect(section.textContent).toContain('The checks run while you record.');
    expect(section.textContent).toContain(
      'Smart Mute never resumes a recording you paused yourself.',
    );
    expect(section.querySelector('.smart-mute-summary')).toBeNull();

    mocks.policy = policy({
      mode: 'strict',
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
