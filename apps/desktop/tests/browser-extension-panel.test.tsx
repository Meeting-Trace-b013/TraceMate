// @vitest-environment happy-dom
import type { MeetingParticipant } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopResult } from '../src/bridge';
import {
  pairingCodeClipboardMs,
  type BrowserExtensionStatus,
} from '../src/browser-extension';
import {
  BrowserExtensionPanel,
  extensionStatusView,
} from '../src/renderer/components/BrowserExtensionPanel';
import { RecordingPanel } from '../src/renderer/components/RecordingPanel';
import { useBrowserExtension } from '../src/renderer/hooks/useBrowserExtension';

declare global {
  // React reads this to allow act() outside a test renderer.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const running: BrowserExtensionStatus = {
  link: 'running',
  connected: false,
  meeting: 'none',
  lastSeenAt: null,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, 'traceMate');
});

function button(): HTMLButtonElement {
  const found = container.querySelector('button');
  if (!found) throw new Error('No button rendered.');
  return found;
}

async function click(target: HTMLElement) {
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
}

describe('browser extension status text', () => {
  it('describes each link and connection state in plain words', () => {
    expect(extensionStatusView(null).title).toBe('Starting the browser link…');
    expect(extensionStatusView({ ...running, link: 'starting' }).status).toBe(
      'checking',
    );
    expect(extensionStatusView({ ...running, link: 'unavailable' })).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        title: 'Browser link unavailable',
      }),
    );
    expect(extensionStatusView(running)).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        title: 'Extension not connected',
      }),
    );
    const connected = { ...running, connected: true, lastSeenAt: 1 };
    expect(extensionStatusView(connected)).toEqual({
      status: 'connected',
      title: 'Extension connected',
      detail:
        'No Google Meet tab is reporting. Open your call in Chrome or Edge.',
    });
    expect(
      extensionStatusView({ ...connected, meeting: 'not-in-call' }).detail,
    ).toBe('Google Meet is open, but you have not joined a call.');
    expect(
      extensionStatusView({ ...connected, meeting: 'in-call' }).detail,
    ).toBe('Reading your microphone button in Google Meet.');
  });
});

describe('browser extension panel', () => {
  it('shows the status, what the extension reads and the copy action, never a code', () => {
    const markup = renderToStaticMarkup(
      <BrowserExtensionPanel status={running} onCopy={vi.fn()} />,
    );
    expect(markup).toContain('Google Meet browser check');
    expect(markup).toContain('data-status="extension-unavailable"');
    expect(markup).toContain('Extension not connected');
    expect(markup).toContain('reads only your own microphone button');
    expect(markup).toContain('Copy pairing code');
    expect(markup).not.toContain('TM1.');
  });

  it('copies through main and confirms without showing the code', async () => {
    const onCopy = vi.fn(async (): Promise<DesktopResult<null>> => ({
      ok: true,
      value: null,
    }));
    act(() =>
      root.render(<BrowserExtensionPanel status={running} onCopy={onCopy} />),
    );
    await click(button());
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(
      'Pairing code copied. Paste it into the extension. TraceMate removes it from the clipboard after one minute.',
    );
    expect(container.textContent).not.toContain('TM1.');
  });

  it('drops the confirmation when main clears the clipboard', async () => {
    vi.useFakeTimers();
    try {
      const onCopy = vi.fn(async (): Promise<DesktopResult<null>> => ({
        ok: true,
        value: null,
      }));
      act(() =>
        root.render(<BrowserExtensionPanel status={running} onCopy={onCopy} />),
      );
      await click(button());
      expect(container.textContent).toContain('Pairing code copied.');
      act(() => vi.advanceTimersByTime(pairingCodeClipboardMs - 1));
      expect(container.textContent).toContain('Pairing code copied.');
      act(() => vi.advanceTimersByTime(1));
      expect(container.textContent).not.toContain('Pairing code copied.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows main’s error next to the action when copying fails', async () => {
    const onCopy = vi.fn(async (): Promise<DesktopResult<null>> => ({
      ok: false,
      error: {
        kind: 'configuration',
        message:
          'The browser extension link is not running, so there is no pairing code.',
      },
    }));
    act(() =>
      root.render(<BrowserExtensionPanel status={running} onCopy={onCopy} />),
    );
    await click(button());
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(
      'The browser extension link is not running, so there is no pairing code.',
    );
    expect(container.textContent).not.toContain('Pairing code copied');
  });

  it('keeps the action focusable but inert while the link is not running', async () => {
    const onCopy = vi.fn();
    act(() =>
      root.render(
        <BrowserExtensionPanel
          status={{ ...running, link: 'unavailable' }}
          onCopy={onCopy}
        />,
      ),
    );
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().disabled).toBe(false);
    await click(button());
    expect(onCopy).not.toHaveBeenCalled();
  });
});

function StatusProbe({ enabled }: { enabled: boolean }) {
  const status = useBrowserExtension(enabled);
  return (
    <output>{status ? `${status.link}:${status.connected}` : 'none'}</output>
  );
}

describe('useBrowserExtension', () => {
  function fakeBridge() {
    let listener: ((status: BrowserExtensionStatus) => void) | null = null;
    const bridge = {
      getBrowserExtension: vi.fn(async () => running),
      onBrowserExtensionChanged: vi.fn(
        (next: (status: BrowserExtensionStatus) => void) => {
          listener = next;
          return () => {
            listener = null;
          };
        },
      ),
      copyExtensionPairingCode: vi.fn(),
    };
    Object.defineProperty(window, 'traceMate', {
      value: bridge,
      configurable: true,
    });
    return {
      bridge,
      push: (status: BrowserExtensionStatus) => listener?.(status),
      listening: () => listener !== null,
    };
  }

  it('reads the first status, follows changes and unsubscribes on unmount', async () => {
    const { bridge, push, listening } = fakeBridge();
    await act(async () => {
      root.render(<StatusProbe enabled />);
      await Promise.resolve();
    });
    expect(container.textContent).toBe('running:false');
    act(() => push({ ...running, connected: true, lastSeenAt: 2 }));
    expect(container.textContent).toBe('running:true');
    expect(bridge.getBrowserExtension).toHaveBeenCalledTimes(1);
    act(() => root.render(<StatusProbe enabled={false} />));
    expect(container.textContent).toBe('none');
    expect(listening()).toBe(false);
  });

  it('does not subscribe for other meeting apps', () => {
    const { bridge } = fakeBridge();
    act(() => root.render(<StatusProbe enabled={false} />));
    expect(bridge.getBrowserExtension).not.toHaveBeenCalled();
    expect(bridge.onBrowserExtensionChanged).not.toHaveBeenCalled();
  });
});

describe('recording panel', () => {
  function participant(
    conferenceApp: MeetingParticipant['conferenceApp'],
  ): MeetingParticipant {
    return {
      id: '0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a',
      meetingId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
      userId: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e',
      displayName: 'Mona Adel',
      joinedAt: '2026-12-10T10:00:00.000Z',
      consentState: 'granted',
      conferenceApp,
      recorderPresence: null,
    };
  }

  it('shows the Google Meet browser check only to Meet participants', () => {
    expect(
      renderToStaticMarkup(
        <RecordingPanel participant={participant('google_meet')} />,
      ),
    ).toContain('Google Meet browser check');
    for (const app of ['zoom', 'teams', 'discord', 'other', null] as const) {
      expect(
        renderToStaticMarkup(<RecordingPanel participant={participant(app)} />),
      ).not.toContain('Google Meet browser check');
    }
  });
});
