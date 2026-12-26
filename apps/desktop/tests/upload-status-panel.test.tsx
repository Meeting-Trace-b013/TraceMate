// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isFullyUploaded,
  sealMessage,
  reasonCopy,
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

describe('refused uploads (REC-05, REC-06)', () => {
  const blocked = (over: Partial<UploadStatus>) =>
    uploadMessage(
      status({ phase: 'blocked', waiting: 0, failed: 2, ...over }),
    )!;

  it('blames the project role only when the server refused the role', () => {
    const reasons = Object.keys(reasonCopy) as UploadReason[];
    expect(
      reasons.filter((reason) =>
        /\brole\b/iu.test(
          `${reasonCopy[reason].text} ${reasonCopy[reason].next}`,
        ),
      ),
    ).toEqual(['not_permitted']);
  });

  it('says that the recording time did not match the Host’s recording', () => {
    const message = blocked({
      reason: 'recording_window_mismatch',
      recovery: 'available',
    });
    expect(message.text).toMatch(/outside the time the Host was recording/u);
    expect(message.next).toMatch(/Retry now/u);
    expect(message.canRetry).toBe(true);
  });

  it('offers Retry now only when a check can change the answer', () => {
    expect(
      blocked({ reason: 'timing_rejected', recovery: 'available' }).canRetry,
    ).toBe(true);
    expect(blocked({ reason: 'timing_unverified' }).canRetry).toBe(false);
    expect(blocked({ reason: 'window_closed' }).canRetry).toBe(false);
    expect(
      uploadMessage(
        status({
          phase: 'failed',
          failed: 1,
          reason: 'timing_rejected',
          recovery: 'available',
        }),
      )!.canRetry,
    ).toBe(true);
  });

  it.each([
    ['unreachable', /could not reach the server/u, true],
    ['recording', /after this recording stops/iu, true],
    ['refused', /still refuses/u, true],
  ] as const)('explains a check that was %s', (recovery, next, canRetry) => {
    const message = blocked({ reason: 'timing_rejected', recovery });
    expect(message.next).toMatch(next);
    expect(message.canRetry).toBe(canRetry);
  });

  it('does not call a time the server has not reached yet a busy server', () => {
    const message = uploadMessage(
      status({ phase: 'retrying', reason: 'timing_check' }),
    )!;
    expect(message.urgent).toBe(false);
    expect(message.text).not.toMatch(/busy/u);
    expect(message.text).toMatch(/recording time/u);
  });
});

describe('upload status messages', () => {
  it('shows nothing before any audio is saved', () => {
    expect(html(base)).toBe('');
    // Task 3.8: an idle queue with chunks still unsent says nothing new.
    expect(
      uploadMessage(status({ phase: 'idle', waiting: 0, uploaded: 4 })),
    ).toBeNull();
  });

  it('shows saved, uploaded and waiting counts outside the live regions', () => {
    const markup = html(status({ phase: 'waiting' }));
    expect(markup).toContain('<dt>Saved</dt><dd>5</dd>');
    expect(markup).toContain('<dt>Uploaded</dt><dd>3</dd>');
    expect(markup).toContain('<dt>Waiting</dt><dd>2</dd>');
    // Task 3.8 shows the not-uploaded count at zero too.
    expect(markup).toContain('<dt>Not uploaded</dt><dd>0</dd>');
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
    // A chunk captured between two consent windows (ADR 037, FEAT-03).
    'outside_consent_window',
    'not_permitted',
    'window_closed',
    'meeting_not_live',
    'session_conflict',
    'session_unknown',
    'timing_rejected',
    'timing_unverified',
    'recording_window_mismatch',
    'consent_not_covered',
    'left_meeting',
    'project_archived',
    'refused',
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

  it.each(['signed_out', 'consent_not_current'] as const)(
    'a temporary %s pause is polite, not an alert',
    (reason) => {
      const message = uploadMessage(status({ phase: 'blocked', reason }))!;
      expect(message.urgent).toBe(false);
      expect(message.label).toBe('Paused');
      expect(html(status({ phase: 'blocked', reason }))).toMatch(
        /<div role="status"[^>]*><p dir="auto"><strong>Paused\./u,
      );
    },
  );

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
    expect(block).toContain('margin-block');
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

describe('richer upload status (Task 3.8)', () => {
  const allReasons = Object.keys(reasonCopy) as UploadReason[];

  it('has what happened and a plain next step for every reason code', () => {
    expect(allReasons.sort()).toEqual(
      [
        'offline',
        'server_unavailable',
        'server_busy',
        'signed_out',
        'consent_not_current',
        'consent_withdrawn',
        'consent_reference_missing',
        'outside_consent_window',
        'not_permitted',
        'window_closed',
        'meeting_not_live',
        'session_conflict',
        'session_unknown',
        'timing_check',
        'timing_rejected',
        'timing_unverified',
        'recording_window_mismatch',
        'consent_not_covered',
        'left_meeting',
        'project_archived',
        'refused',
        'invalid_audio',
        'chunk_conflict',
        'rejected',
        'file_missing',
        'file_corrupt',
        'outside_recording_manifest',
        'manifest_conflict',
      ].sort(),
    );
    for (const reason of allReasons) {
      const { text, next } = reasonCopy[reason];
      expect(text.length).toBeGreaterThan(20);
      expect(next.length).toBeGreaterThan(10);
      // No number reaches the live region, so a count is never announced.
      expect(next).not.toMatch(/\d/u);
      expect(text).not.toMatch(/\d/u);
    }
  });

  it.each([
    ['offline', 'offline', /Check your network connection/u],
    ['blocked', 'signed_out', /Sign in with the same account/u],
    ['blocked', 'consent_withdrawn', /Your choice is respected/u],
    ['blocked', 'timing_rejected', /clock to update automatically/u],
    ['blocked', 'session_conflict', /Ask the meeting Host or project Leader/u],
    [
      'blocked',
      'consent_reference_missing',
      /Ask the meeting Host or project Leader/u,
    ],
    ['failed', 'file_missing', /Do not move or delete files/u],
  ] as const)('%s with %s shows its next step', (phase, reason, step) => {
    const markup = html(status({ phase, reason, failed: 1 }));
    expect(markup).toMatch(step);
    expect(markup).toContain('Next step:');
  });

  it('gives a stall its own next step', () => {
    const message = uploadMessage(
      status({
        phase: 'retrying',
        stalled: true,
        reason: 'server_unavailable',
      }),
    )!;
    expect(message.next).toMatch(/Retry now/u);
  });

  it('says clearly when everything on this computer is uploaded', () => {
    const done = status({ phase: 'idle', saved: 6, uploaded: 6, waiting: 0 });
    expect(isFullyUploaded(done)).toBe(true);
    const message = uploadMessage(done)!;
    expect(message).toMatchObject({
      label: 'All uploaded',
      urgent: false,
      canRetry: false,
    });
    expect(message.text).toBe(
      'Everything recorded on this computer for this meeting is uploaded.',
    );
    expect(html(done)).toMatch(
      /<div role="status"[^>]*><p dir="auto"><strong>All uploaded\./u,
    );
    // Not while anything is waiting or failed, and not before anything saved.
    for (const over of [
      { waiting: 1, uploaded: 5 },
      { failed: 1, uploaded: 5 },
      { saved: 0, uploaded: 0 },
    ])
      expect(
        isFullyUploaded({
          ...status({ phase: 'idle', saved: 6, uploaded: 6, waiting: 0 }),
          ...over,
        }),
      ).toBe(false);
  });

  it('shows the last successful upload and the next try outside the live regions', () => {
    const lastUploadedAt = '2026-12-11T10:00:00.000Z';
    const receivedAt = Date.parse('2026-12-11T10:01:00.000Z');
    const markup = renderToStaticMarkup(
      <UploadStatusView
        status={status({
          phase: 'retrying',
          reason: 'server_busy',
          retryInMs: 8_000,
          lastUploadedAt,
        })}
        onRetry={() => {}}
        receivedAt={receivedAt}
      />,
    );
    expect(markup).toContain('<dt>Last upload</dt>');
    expect(markup).toContain(`<time dateTime="${lastUploadedAt}">`);
    expect(markup).toContain('<dt>Next try</dt>');
    expect(markup).toContain('<time dateTime="2026-12-11T10:01:08.000Z">');
    const live = [
      ...markup.matchAll(/<div role="(?:status|alert)"[^>]*>(.*?)<\/div>/gu),
    ];
    for (const [, inner] of live) expect(inner).not.toMatch(/<time|\d/u);
  });

  it('says None yet before any upload and hides the next try when nothing waits', () => {
    const markup = html(
      status({
        phase: 'blocked',
        reason: 'window_closed',
        waiting: 0,
        failed: 2,
        retryInMs: null,
      }),
    );
    expect(markup).toContain('<dt>Last upload</dt><dd>None yet</dd>');
    expect(markup).not.toContain('Next try');
  });

  it('gives the renderer counts, times and a reason code only', () => {
    expect(Object.keys(base).sort()).toEqual([
      'failed',
      'lastUploadedAt',
      'meetingId',
      'participantId',
      'phase',
      'reason',
      'recovery',
      'retryInMs',
      'saved',
      'seal',
      'sealReason',
      'stalled',
      'uploaded',
      'waiting',
    ]);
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

describe('closing a recording (manifest sealing)', () => {
  const done = { phase: 'idle', uploaded: 5, waiting: 0 } as const;

  it('says nothing while there is nothing to close', () => {
    expect(sealMessage(status({ ...done, seal: 'none' }))).toBeNull();
    expect(html(status({ ...done, seal: 'none' }))).not.toContain(
      'tm-status-indicator',
    );
  });

  it('says a stopped recording waits for the meeting to end, with a next step', () => {
    const markup = html(status({ ...done, seal: 'waiting' }));
    expect(markup).toContain('Waiting to close');
    expect(markup).toContain('after the meeting ends');
    expect(markup).toContain('Next step:');
    expect(markup).toContain('All uploaded');
  });

  it.each([
    'signed_out',
    'consent_not_current',
    'consent_withdrawn',
    'consent_reference_missing',
  ] as const)('promises nothing while the queue is held by %s', (reason) => {
    expect(
      sealMessage(status({ phase: 'blocked', reason, seal: 'waiting' })),
    ).toBeNull();
  });

  it('confirms a closed recording in words, not by colour alone', () => {
    const markup = html(status({ ...done, seal: 'sealed' }));
    expect(markup).toContain('Recording closed');
    expect(markup).toContain('data-tone="success"');
    expect(markup).toContain('<p dir="auto">');
  });

  it.each([
    'consent_not_current',
    'not_permitted',
    'session_unknown',
    'manifest_conflict',
    'rejected',
  ] as const)('raises an alert with a next step for %s', (sealReason) => {
    const host = document.createElement('div');
    host.innerHTML = html(status({ ...done, seal: 'blocked', sealReason }));
    const alert = host.querySelector('.upload-seal [role="alert"]');
    expect(alert?.textContent).toContain('Could not close');
    expect(alert?.textContent).toMatch(
      /Next step: Tell the meeting Host or project Leader\.$/u,
    );
    expect(alert?.textContent).not.toMatch(/\d/u);
    expect(
      host.querySelector('.upload-seal [role="status"]')?.textContent,
    ).toBe('');
  });

  it('offers Retry now when closing was refused for a reason that can end', () => {
    const refused = status({
      ...done,
      seal: 'blocked',
      sealReason: 'project_archived',
      recovery: 'available',
    });
    expect(html(refused)).toContain('Retry now</button>');
    expect(sealMessage(refused)?.next).toBe(
      'Ask your project Leader to reopen the project, then choose Retry now.',
    );
    // A manifest the server refuses for its content stays refused.
    const conflict = status({ ...refused, sealReason: 'manifest_conflict' });
    expect(html(conflict)).not.toContain('Retry now</button>');
  });
});
