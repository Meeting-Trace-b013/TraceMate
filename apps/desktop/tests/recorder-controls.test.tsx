import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { idleRecorderSnapshot, type RecorderSnapshot } from '../src/recorder';
import { silentReading } from '../src/renderer/audio/level-meter';
import {
  initialRecorderViewState,
  type RecorderViewState,
} from '../src/renderer/audio/recorder-controller';
import {
  MicrophonePanel,
  type MicrophonePickerView,
} from '../src/renderer/components/MicrophonePanel';
import {
  RecorderControls,
  recorderDisplay,
} from '../src/renderer/components/RecorderControls';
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

type Element = ReactElement<{ children?: ReactNode; onClick?: unknown }>;

/** The first button in a rendered element tree. */
function findButton(node: ReactNode): Element | null {
  if (!isValidElement(node)) {
    if (Array.isArray(node)) {
      for (const child of node as ReactNode[]) {
        const found = findButton(child);
        if (found) return found;
      }
    }
    return null;
  }
  const element = node as Element;
  if (element.type === 'button') return element;
  return findButton(element.props.children);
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
    const ready = render(initialRecorderViewState);
    expect(ready).toContain('Not recording');
    expect(ready).toContain('Nothing is recorded until you start.');
    expect(ready).toMatch(
      /data-action="start-recording"[^>]*>Start recording/u,
    );
    expect(ready).not.toContain('disabled');
    expect(ready).not.toContain('Stop recording');

    expect(render(initialRecorderViewState, false)).toMatch(
      /data-action="start-recording" disabled=""/u,
    );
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
    const starting = render(view('starting'));
    expect(starting).toMatch(
      /data-action="start-recording" aria-disabled="true" aria-busy="true"/u,
    );
    expect(starting).not.toContain('disabled=""');
    const stopping = render(
      view('stopping', { status: 'stopping', session, chunksSaved: 1 }),
    );
    expect(stopping).toMatch(
      /data-action="stop-recording" aria-disabled="true" aria-busy="true"/u,
    );
    expect(stopping).not.toContain('disabled=""');

    const onStart = vi.fn();
    const onStop = vi.fn();
    const button = (state: RecorderViewState) =>
      findButton(
        RecorderControls({
          view: state,
          participantId,
          canStart: true,
          onStart,
          onStop,
          onPause: vi.fn(),
          onResume: vi.fn(),
        }),
      );
    expect(button(view('starting'))?.props.onClick).toBeUndefined();
    expect(
      button(view('stopping', { status: 'stopping', session }))?.props.onClick,
    ).toBeUndefined();
    expect(button(initialRecorderViewState)?.props.onClick).toBe(onStart);
    expect(
      button(view('recording', { status: 'recording', session }))?.props
        .onClick,
    ).toBe(onStop);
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
    expect(markup).toContain('>Reconnecting<');
    expect(markup).toContain(
      'Audio is paused while TraceMate verifies recording consent.',
    );
    expect(markup).toContain('>Stop recording</button>');
    expect(markup).toContain('>Keep paused</button>');
    expect(markup).not.toContain('>Start recording</button>');
    expect(
      render(view('paused', { ...recovery, pauseReason: 'manual' }), false),
    ).toContain('aria-disabled="true">Resume</button>');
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
    expect(markup).toContain(`role="alert">${message}`);
    expect(markup).toContain('2 chunks saved on this computer.');
  });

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
    const markup = renderToStaticMarkup(
      <ParticipantRecorder
        participant={participant({ consentState: 'granted' })}
      />,
    );
    expect(markup).not.toContain('id="microphone-title"');
    expect(markup).toContain('Enable microphone');
    expect(markup).toContain('Captured');
    expect(markup).toContain('Elapsed');
    expect(markup).toContain('Start recording');
  });
});
