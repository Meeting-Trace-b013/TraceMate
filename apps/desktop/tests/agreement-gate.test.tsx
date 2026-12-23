// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../src/bridge';
import { App } from '../src/renderer/pages/App';
import { answeredAgreements, policySet, user } from './fakes/api';

const session: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};

const everythingPending = {
  terms: { version: 'terms-v1', accepted: false },
  privacy: { version: 'privacy-v1', accepted: false },
  recording: { version: 'recording-v2', state: 'never_asked' },
  pending: ['terms', 'privacy', 'recording'],
};

const ok = <T,>(value: T) => ({ ok: true as const, value });

describe('agreement prompt for an existing account (ADR 037)', () => {
  let container: HTMLElement;
  let root: Root;
  let bridge: {
    getSession: ReturnType<typeof vi.fn>;
    checkBackend: ReturnType<typeof vi.fn>;
    signOut: ReturnType<typeof vi.fn>;
    getPolicies: ReturnType<typeof vi.fn>;
    getAgreements: ReturnType<typeof vi.fn>;
    acceptAgreements: ReturnType<typeof vi.fn>;
    listProjects: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    bridge = {
      getSession: vi.fn(async () => ({ status: 'signed-in', session })),
      checkBackend: vi.fn(async () => ({ status: 'connected', version: '1' })),
      signOut: vi.fn(async () => ok(null)),
      getPolicies: vi.fn(async () => ok(policySet)),
      getAgreements: vi.fn(async () => ok(everythingPending)),
      acceptAgreements: vi.fn(async () => ok(answeredAgreements)),
      listProjects: vi.fn(async () => ok({ items: [], nextCursor: null })),
    };
    vi.stubGlobal('traceMate', bridge);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  const query = <T extends Element = HTMLElement>(selector: string) =>
    container.querySelector<T>(selector);
  const tickbox = (key: string) => {
    const box = query<HTMLInputElement>(`input[data-agreement="${key}"]`);
    if (!box) throw new Error(`Missing agreement ${key}`);
    return box;
  };
  const button = (label: string) => {
    const found = [...container.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  };
  const render = () => act(() => root.render(<App />));

  it('shows the workspace straight away when nothing is left to answer', async () => {
    bridge.getAgreements.mockResolvedValue(ok(answeredAgreements));
    await render();

    expect(query('.workspace')).not.toBeNull();
    expect(query('input[data-agreement]')).toBeNull();
    // The text is not even fetched for an account with nothing to answer.
    expect(bridge.getPolicies).not.toHaveBeenCalled();
  });

  it('blocks the workspace behind the prompt and starts with nothing ticked', async () => {
    await render();

    expect(query('.workspace')).toBeNull();
    expect(query('h1')?.textContent).toBe(
      'Review the Terms, the Privacy Policy and your recording choice',
    );
    expect(query('.auth-heading p')?.textContent).toBe(
      'TraceMate needs your answer to the Terms of Service, the Privacy Policy and the recording consent. Read them and answer once. TraceMate asks again only if a text changes.',
    );
    expect(document.activeElement).toBe(query('h1'));
    for (const key of ['terms', 'privacy', 'recording']) {
      expect(tickbox(key).checked).toBe(false);
    }
    expect(container.textContent).toContain('(optional)');
    expect(container.textContent).toContain('You will not be recorded');
  });

  it('requires the Terms and Privacy Policy but not recording', async () => {
    await render();
    await act(() => button('Continue').click());

    expect(bridge.acceptAgreements).not.toHaveBeenCalled();
    expect(tickbox('terms').getAttribute('aria-invalid')).toBe('true');
    expect(tickbox('privacy').getAttribute('aria-invalid')).toBe('true');
    expect(tickbox('recording').getAttribute('aria-invalid')).toBeNull();
    expect(document.activeElement).toBe(tickbox('terms'));
  });

  it('records a decline when recording is left un-ticked and opens the workspace', async () => {
    await render();
    await act(() => tickbox('terms').click());
    await act(() => tickbox('privacy').click());
    await act(() => button('Continue').click());

    expect(bridge.acceptAgreements).toHaveBeenCalledWith({
      termsVersion: 'terms-v1',
      privacyVersion: 'privacy-v1',
      recording: { version: 'recording-v2', decision: 'declined' },
    });
    expect(query('.workspace')).not.toBeNull();
  });

  it('records a grant when recording is ticked', async () => {
    await render();
    for (const key of ['terms', 'privacy', 'recording']) {
      await act(() => tickbox(key).click());
    }
    await act(() => button('Continue').click());

    expect(bridge.acceptAgreements).toHaveBeenCalledWith(
      expect.objectContaining({
        recording: { version: 'recording-v2', decision: 'granted' },
      }),
    );
  });

  it('asks only about the text that changed', async () => {
    bridge.getAgreements.mockResolvedValue(
      ok({
        terms: { version: 'terms-v1', accepted: true },
        privacy: { version: 'privacy-v2', accepted: false },
        recording: { version: 'recording-v2', state: 'declined' },
        pending: ['privacy'],
      }),
    );
    await render();

    expect(tickbox('privacy')).not.toBeNull();
    expect(query('input[data-agreement="terms"]')).toBeNull();
    expect(query('input[data-agreement="recording"]')).toBeNull();
    expect(container.textContent).not.toContain('You will not be recorded');
    // The heading names only the changed text (DOC-22).
    expect(query('h1')?.textContent).toBe('Review the Privacy Policy');
    expect(query('.auth-heading p')?.textContent).toBe(
      'TraceMate needs your answer to the Privacy Policy. Read it and answer once. TraceMate asks again only if a text changes.',
    );
  });

  it('names the Terms and the recording choice when only those changed (DOC-22)', async () => {
    bridge.getAgreements.mockResolvedValue(
      ok({
        terms: { version: 'terms-v2', accepted: false },
        privacy: { version: 'privacy-v1', accepted: true },
        recording: { version: 'recording-v3', state: 'out_of_date' },
        pending: ['terms', 'recording'],
      }),
    );
    await render();

    expect(query('h1')?.textContent).toBe(
      'Review the Terms and your recording choice',
    );
    expect(query('.auth-heading p')?.textContent).toBe(
      'TraceMate needs your answer to the Terms of Service and the recording consent. Read them and answer once. TraceMate asks again only if a text changes.',
    );
    expect(tickbox('terms')).not.toBeNull();
    expect(tickbox('recording')).not.toBeNull();
    expect(query('input[data-agreement="privacy"]')).toBeNull();
  });

  it('keeps the prompt and shows the reason when saving fails', async () => {
    bridge.acceptAgreements.mockResolvedValue({
      ok: false,
      error: { kind: 'network', message: 'TraceMate cannot reach the server.' },
    });
    await render();
    await act(() => tickbox('terms').click());
    await act(() => tickbox('privacy').click());
    await act(() => button('Continue').click());

    expect(query('[role="alert"]')?.textContent).toContain('cannot reach');
    expect(query('.workspace')).toBeNull();
    expect(tickbox('terms').checked).toBe(true);
  });

  it('loads the new text and starts again when the text changed meanwhile', async () => {
    bridge.acceptAgreements.mockResolvedValue({
      ok: false,
      error: {
        kind: 'conflict',
        code: 'policy_version_stale',
        message: 'The text changed.',
      },
    });
    await render();
    await act(() => tickbox('terms').click());
    await act(() => tickbox('privacy').click());
    await act(() => button('Continue').click());

    expect(bridge.getAgreements).toHaveBeenCalledTimes(2);
    expect(query('[role="alert"]')?.textContent).toContain('changed');
    expect(tickbox('terms').checked).toBe(false);
  });

  it('offers a retry and a sign-out when the status cannot be read', async () => {
    bridge.getAgreements.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'network', message: 'No connection.' },
    });
    await render();

    expect(query('.workspace')).toBeNull();
    expect(query('[role="alert"]')?.textContent).toContain('No connection.');
    await act(() => button('Try again').click());
    expect(tickbox('terms')).not.toBeNull();

    await act(() => button('Sign out instead').click());
    expect(bridge.signOut).toHaveBeenCalledTimes(1);
  });

  it('lets a person read each text before answering', async () => {
    await render();
    await act(() => button('Read').click());

    expect(query('dialog')?.textContent).toContain('You agree to');
    expect(tickbox('terms').checked).toBe(false);
  });
});
