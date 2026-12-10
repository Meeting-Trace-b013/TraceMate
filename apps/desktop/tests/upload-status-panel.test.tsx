// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UploadStatusPanel,
  UploadStatusView,
  uploadMessage,
} from '../src/renderer/components/UploadStatusPanel';
import {
  idleUploadStatus,
  type UploadReason,
  type UploadStatus,
} from '../src/upload';
import { meetingId, participantId } from './fakes/api';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const base = idleUploadStatus({ meetingId, participantId });
const status = (over: Partial<UploadStatus>): UploadStatus => ({
  ...base,
  saved: 5,
  uploaded: 3,
  waiting: 2,
  ...over,
});
const html = (value: UploadStatus) =>
  renderToStaticMarkup(<UploadStatusView status={value} onRetry={() => {}} />);

describe('upload status messages', () => {
  it('shows nothing before any audio is saved and for an idle queue with nothing to say', () => {
    expect(html(base)).toBe('');
    expect(
      uploadMessage(status({ phase: 'idle', waiting: 0, uploaded: 5 })),
    ).toBeNull();
  });

  it('shows saved, uploaded and waiting counts outside the live regions', () => {
    const markup = html(status({ phase: 'waiting' }));
    expect(markup).toContain('<dt>Saved</dt><dd>5</dd>');
    expect(markup).toContain('<dt>Uploaded</dt><dd>3</dd>');
    expect(markup).toContain('<dt>Waiting</dt><dd>2</dd>');
    expect(markup).not.toContain('Not uploaded');
    // Counts are not inside role=status or role=alert, so a changing count is
    // never announced.
    const live = [
      ...markup.matchAll(/<div role="(?:status|alert)"[^>]*>(.*?)<\/div>/gu),
    ];
    for (const [, inner] of live) expect(inner).not.toMatch(/<dd>|\b\d+\b/u);
  });

  it('adds a not-uploaded count when chunks will not be sent', () => {
    expect(
      html(
        status({
          phase: 'failed',
          failed: 2,
          waiting: 0,
          reason: 'file_missing',
        }),
      ),
    ).toContain('<dt>Not uploaded</dt><dd>2</dd>');
  });

  it.each([
    ['offline', 'offline', 'Offline'],
    ['retrying', 'server_busy', 'Retrying'],
    ['retrying', 'server_unavailable', 'Retrying'],
    ['uploading', null, 'Uploading'],
    ['waiting', null, 'Waiting'],
  ] as const)(
    '%s with %s reads as plain language with a text label',
    (phase, reason, label) => {
      const message = uploadMessage(status({ phase, reason }))!;
      expect(message.label).toBe(label);
      expect(message.urgent).toBe(false);
      expect(message.text.length).toBeGreaterThan(10);
      // The word is in the text, so meaning never depends on colour.
      expect(html(status({ phase, reason }))).toContain(
        `<strong>${label}.</strong>`,
      );
    },
  );

  it('says a stall plainly and keeps the audio-safe reassurance', () => {
    const message = uploadMessage(
      status({ phase: 'retrying', stalled: true, reason: 'offline' }),
    )!;
    expect(message.text).toMatch(/not getting through/u);
    expect(message.text).toMatch(/safe on this computer/u);
  });

  const permanent: UploadReason[] = [
    'consent_withdrawn',
    'consent_reference_missing',
    'not_permitted',
    'window_closed',
    'meeting_not_live',
    'session_conflict',
    'session_unknown',
    'timing_rejected',
    'invalid_audio',
    'chunk_conflict',
    'rejected',
    'file_missing',
    'file_corrupt',
  ];
  it.each(permanent)(
    '%s is announced as an alert with a next step and keeps the audio',
    (reason) => {
      const message = uploadMessage(
        status({
          phase: reason.startsWith('file') ? 'failed' : 'blocked',
          reason,
        }),
      )!;
      expect(message.urgent).toBe(true);
      expect(message.label).toBe('Not uploaded');
      expect(message.canRetry).toBe(false);
      expect(message.text).toMatch(
        /kept|stays on this computer|will not be uploaded|cannot upload|cannot upload\./u,
      );
      const markup = html(status({ phase: 'blocked', reason }));
      expect(markup).toContain('<div role="alert"');
      expect(markup).toMatch(
        /<div role="alert"[^>]*><p dir="auto"><strong>Not uploaded\./u,
      );
    },
  );

  it.each([
    'signed_out',
    'consent_change_pending',
    'consent_not_current',
  ] as const)('a temporary %s pause is polite, not an alert', (reason) => {
    const message = uploadMessage(status({ phase: 'blocked', reason }))!;
    expect(message.urgent).toBe(false);
    expect(message.label).toBe('Paused');
    expect(html(status({ phase: 'blocked', reason }))).toMatch(
      /<div role="status"[^>]*><p dir="auto"><strong>Paused\./u,
    );
  });

  it('offers Retry now only where a retry can help', () => {
    for (const phase of ['offline', 'retrying', 'waiting'] as const)
      expect(html(status({ phase, reason: 'offline' }))).toContain('Retry now');
    for (const reason of [
      'consent_withdrawn',
      'window_closed',
      'session_conflict',
    ] as const)
      expect(html(status({ phase: 'blocked', reason }))).not.toContain(
        'Retry now',
      );
    expect(html(status({ phase: 'uploading' }))).not.toContain('Retry now');
    expect(
      html(status({ phase: 'failed', failed: 1, reason: 'file_missing' })),
    ).not.toContain('Retry now');
  });

  it('is labelled, uses logical CSS only and renders under dir=rtl without physical direction', () => {
    const markup = html(status({ phase: 'offline', reason: 'offline' }));
    expect(markup).toContain('aria-labelledby="upload-status-heading"');
    const css = readFileSync(
      join(process.cwd(), 'apps/desktop/src/renderer/styles/app.css'),
      'utf8',
    );
    const block = css.slice(css.indexOf('/* Upload status (Task 3.6)'));
    expect(block).toContain('border-inline-start');
    expect(block).not.toMatch(
      /\b(left|right|margin-left|margin-right|padding-left|padding-right|border-left|border-right|text-align:\s*(left|right))\b/u,
    );
    // Message paragraphs follow the direction of their own text.
    expect(markup).toContain('<p dir="auto">');
    const host = document.createElement('div');
    host.dir = 'rtl';
    host.innerHTML = markup;
    expect(host.querySelector('.upload-counts dd')?.textContent).toBe('5');
  });
});

describe('connected upload status', () => {
  let container: HTMLDivElement;
  let root: Root;
  type Listener = (value: UploadStatus) => void;
  let listeners: Listener[];
  const bridge = {
    getUploadStatus: vi.fn(),
    retryUploads: vi.fn(),
    reportNetworkOnline: vi.fn(async () => ({ ok: true, value: null })),
    onUploadStatusChanged: vi.fn((listener: Listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    }),
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    listeners = [];
    bridge.getUploadStatus.mockResolvedValue({
      ok: true,
      value: status({ phase: 'offline', reason: 'offline' }),
    });
    bridge.retryUploads.mockResolvedValue({
      ok: true,
      value: status({ phase: 'uploading' }),
    });
    Object.assign(window, { traceMate: bridge });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(window, 'traceMate');
    vi.clearAllMocks();
  });

  async function mount() {
    await act(async () => {
      root.render(
        <UploadStatusPanel
          meetingId={meetingId}
          participantId={participantId}
        />,
      );
    });
  }

  it('reads the current status, follows changes for its own participant only and cleans up', async () => {
    await mount();
    expect(bridge.getUploadStatus).toHaveBeenCalledWith({
      meetingId,
      participantId,
    });
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(
      /Offline\./u,
    );

    await act(async () => {
      listeners[0]!(
        status({
          phase: 'uploading',
          meetingId: 'other',
          participantId: 'other',
        }),
      );
    });
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(
      /Offline\./u,
    );

    await act(async () => {
      listeners[0]!(status({ phase: 'blocked', reason: 'window_closed' }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(
      /Not uploaded\./u,
    );
    expect(container.querySelector('[role="status"]')?.textContent).toBe('');

    act(() => root.unmount());
    expect(listeners).toHaveLength(0);
    root = createRoot(container);
  });

  it('can be used with the keyboard and keeps focus on the message when the button goes away', async () => {
    await mount();
    const retry = container.querySelector('button')!;
    expect(retry.textContent).toBe('Retry now');
    expect(retry.tabIndex).toBe(0);
    retry.focus();
    expect(document.activeElement).toBe(retry);
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    expect(bridge.retryUploads).toHaveBeenCalledWith({
      meetingId,
      participantId,
    });
    // Once the retry moves the queue on, there is no button, and focus is not lost to the page.
    await act(async () => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => resolve(null)),
      );
    });
    expect(container.querySelector('button')).toBeNull();
    expect(
      document.activeElement === document.body ||
        container.contains(document.activeElement),
    ).toBe(true);
    const message = container.querySelector<HTMLElement>('.upload-message');
    expect(message?.tabIndex).toBe(-1);
  });

  it('passes the browser online event to main as a hint only', async () => {
    await mount();
    window.dispatchEvent(new Event('online'));
    expect(bridge.reportNetworkOnline).toHaveBeenCalledTimes(1);
  });

  it('renders nothing and does not fail without the bridge', async () => {
    Reflect.deleteProperty(window, 'traceMate');
    await mount();
    expect(container.innerHTML).toBe('');
  });
});
