// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackendHealth,
  DesktopResult,
  SessionState,
  SessionSummary,
} from '../src/bridge';
import { App } from '../src/renderer/pages/App';
import { answeredAgreements, policySet, user } from './fakes/api';
import { deferred } from './fakes/deferred';

const session: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};
const connected: BackendHealth = { status: 'connected', version: '0.1.0' };
const unreachable =
  'TraceMate cannot reach the server. Check your network connection and that the API is running, then try again.';

type Bridge = {
  getSession: () => Promise<SessionState>;
  checkBackend: ReturnType<typeof vi.fn>;
  signIn: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
  getPolicies: ReturnType<typeof vi.fn>;
  getAgreements: ReturnType<typeof vi.fn>;
  listProjects: () => Promise<DesktopResult<unknown>>;
};

describe('sign-in screen (FE-04)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let bridge: Bridge;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(Date, 'now').mockReturnValue(
      Date.parse(session.expiresAt) - 60_000,
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    bridge = {
      getSession: async () => ({ status: 'signed-out' }),
      checkBackend: vi.fn(async () => connected),
      signIn: vi.fn(),
      register: vi.fn(),
      getPolicies: vi.fn(async () => ({ ok: true, value: policySet })),
      getAgreements: vi.fn(async () => ({
        ok: true,
        value: answeredAgreements,
      })),
      listProjects: async () => ({
        ok: true,
        value: { items: [], nextCursor: null },
      }),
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
  const input = (name: string) => {
    const field = query<HTMLInputElement>(`input[name="${name}"]`);
    if (!field) throw new Error(`Missing field ${name}`);
    return field;
  };
  const button = (label: string) => {
    const found = [...container.querySelectorAll('button')].find(
      (item) =>
        item.textContent?.trim() === label ||
        item.getAttribute('aria-label') === label,
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  };
  const submitButton = () => {
    const found = query<HTMLButtonElement>('button[type="submit"]');
    if (!found) throw new Error('Missing submit button');
    return found;
  };
  const describedText = (field: HTMLElement) =>
    (field.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');

  function type(field: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function render() {
    await act(() => root.render(<App />));
  }

  const tickbox = (key: string) => {
    const box = query<HTMLInputElement>(`input[data-agreement="${key}"]`);
    if (!box) throw new Error(`Missing agreement ${key}`);
    return box;
  };

  async function tickAll() {
    for (const key of ['terms', 'privacy', 'recording']) {
      await act(() => tickbox(key).click());
    }
  }

  async function fillRegistration() {
    await render();
    await act(() => button('Create an account').click());
    await act(() => {
      type(input('name'), 'Mona Member');
      type(input('email'), 'mona@example.test');
      type(input('password'), 'correct horse battery');
      type(input('confirm-password'), 'correct horse battery');
    });
  }

  async function fillAndSubmit(email: string, password: string) {
    await act(() => {
      type(input('email'), email);
      type(input('password'), password);
    });
    // A pointer click focuses the button before activating it.
    submitButton().focus();
    await act(() => submitButton().click());
  }

  it('renders one focused form outside the workspace with persistent labels', async () => {
    await render();

    expect(query('.workspace')).toBeNull();
    expect(query('h1')?.textContent).toBe('Sign in to TraceMate');
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    const email = input('email');
    expect(email.type).toBe('email');
    expect(email.autocomplete).toBe('username');
    expect(email.getAttribute('spellcheck')).toBe('false');
    expect(email.labels?.[0]?.textContent).toBe('Email');
    const password = input('password');
    expect(password.type).toBe('password');
    expect(password.autocomplete).toBe('current-password');
    expect(password.labels?.[0]?.textContent).toBe('Password');
    expect(submitButton().textContent).toBe('Sign in');
  });

  it('reports reachability separately from sign-in and rechecks on request', async () => {
    await render();
    const server = query('.auth-server');
    expect(server?.textContent).toContain('Server reachable');
    expect(server?.textContent).not.toContain('Backend connected');

    bridge.checkBackend.mockResolvedValueOnce({
      status: 'unavailable',
      message: 'Check that the TraceMate API is running, then retry.',
    });
    await act(() => button('Check again').click());
    expect(server?.textContent).toContain('Server unavailable');
    expect(server?.textContent).toContain(
      'Check that the TraceMate API is running',
    );
    expect(bridge.checkBackend).toHaveBeenCalledTimes(2);
  });

  it('focuses the first invalid field on an empty submit and clears an error once edited', async () => {
    await render();
    await act(() => submitButton().click());

    const email = input('email');
    const password = input('password');
    expect(document.activeElement).toBe(email);
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(email)).toContain('Enter your email address.');
    expect(describedText(password)).toContain('Enter your password.');
    expect(bridge.signIn).not.toHaveBeenCalled();

    await act(() => type(email, 'mona@example.test'));
    expect(email.hasAttribute('aria-invalid')).toBe(false);
    expect(container.textContent).not.toContain('Enter your email address.');
    expect(container.textContent).toContain('Enter your password.');

    await act(() => submitButton().click());
    expect(document.activeElement).toBe(password);
  });

  it('shows and hides the password with one pressed toggle and hides it again on submit', async () => {
    const pending = deferred<DesktopResult<SessionSummary>>();
    bridge.signIn.mockReturnValue(pending.promise);
    await render();
    const toggle = button('Show password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(input('password').id);
    expect(toggle.type).toBe('button');

    await act(() => toggle.click());
    expect(input('password').type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Show password');

    await fillAndSubmit('mona@example.test', 'correct horse battery');
    expect(input('password').type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await act(() => pending.resolve({ ok: true, value: session }));
  });

  it('says when Caps Lock is on in the password field', async () => {
    await render();
    const password = input('password');
    const keyEvent = (capsLock: boolean) => {
      const event = new KeyboardEvent('keyup', { key: 'a', bubbles: true });
      Object.defineProperty(event, 'getModifierState', {
        value: (key: string) => key === 'CapsLock' && capsLock,
      });
      return event;
    };

    await act(() => password.dispatchEvent(keyEvent(true)));
    expect(describedText(password)).toContain('Caps Lock is on.');
    await act(() => password.dispatchEvent(keyEvent(false)));
    expect(describedText(password)).not.toContain('Caps Lock');
  });

  it('keeps focus on a busy submit, locks the fields and sends one request', async () => {
    const pending = deferred<DesktopResult<SessionSummary>>();
    bridge.signIn.mockReturnValue(pending.promise);
    await render();
    await act(() => {
      type(input('email'), ' mona@example.test ');
      type(input('password'), 'correct horse battery');
    });
    const submit = submitButton();
    submit.focus();
    await act(() => submit.click());

    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(submit.disabled).toBe(false);
    expect(submit.textContent).toBe('Signing in…');
    expect(document.activeElement).toBe(submit);
    expect(input('email').readOnly).toBe(true);
    expect(input('password').readOnly).toBe(true);
    expect(button('Create an account').disabled).toBe(true);

    // Enter in a field submits the form again; the request is not repeated.
    await act(() =>
      query<HTMLFormElement>('form')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await act(() => submit.click());
    expect(bridge.signIn).toHaveBeenCalledTimes(1);
    expect(bridge.signIn).toHaveBeenCalledWith({
      email: 'mona@example.test',
      password: 'correct horse battery',
    });

    await act(() => pending.resolve({ ok: true, value: session }));
    expect(query('.workspace')).not.toBeNull();
    expect(query('.auth-screen')).toBeNull();
  });

  it('keeps the email, clears the rejected password and focuses it after invalid credentials', async () => {
    bridge.signIn.mockResolvedValue({
      ok: false,
      error: {
        kind: 'invalid-credentials',
        message: 'The email or password is incorrect.',
      },
    });
    await render();
    await fillAndSubmit('mona@example.test', 'wrong password');

    const alert = query('[role="alert"]');
    expect(alert?.textContent).toBe('The email or password is incorrect.');
    expect(query('form')?.getAttribute('aria-describedby')).toBe(alert?.id);
    // FE-08: the message sits right under the action it is about.
    expect(
      alert &&
        submitButton().compareDocumentPosition(alert) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(input('email').value).toBe('mona@example.test');
    expect(input('password').value).toBe('');
    expect(document.activeElement).toBe(input('password'));
    expect(submitButton().textContent).toBe('Sign in');
    expect(input('password').readOnly).toBe(false);
    // Reachability is not rechecked for a credential failure.
    expect(bridge.checkBackend).toHaveBeenCalledTimes(1);
  });

  it('explains an unreachable server next to the action and rechecks reachability', async () => {
    bridge.signIn.mockResolvedValue({
      ok: false,
      error: { kind: 'network', message: unreachable },
    });
    bridge.checkBackend.mockResolvedValueOnce(connected).mockResolvedValueOnce({
      status: 'unavailable',
      message: 'Check that the TraceMate API is running, then retry.',
    });
    await render();
    await fillAndSubmit('mona@example.test', 'correct horse battery');

    const alert = query('[role="alert"]');
    // One statement of the problem, not a heading that repeats it.
    expect(alert?.textContent).toBe(unreachable);
    expect(input('password').value).toBe('correct horse battery');
    expect(document.activeElement).toBe(submitButton());
    expect(bridge.checkBackend).toHaveBeenCalledTimes(2);
    expect(query('.auth-server')?.textContent).toContain('Server unavailable');
  });

  it('unlocks the form with a message when the desktop bridge throws', async () => {
    bridge.signIn.mockRejectedValueOnce(new Error('IPC channel closed'));
    await render();
    await fillAndSubmit('mona@example.test', 'correct horse battery');

    expect(query('[role="alert"]')?.textContent).toBe(
      'TraceMate could not complete the request. Try again.',
    );
    expect(container.textContent).not.toContain('IPC channel closed');
    expect(submitButton().getAttribute('aria-busy')).toBeNull();
    expect(input('password').readOnly).toBe(false);

    bridge.signIn.mockResolvedValueOnce({ ok: true, value: session });
    await act(() => submitButton().click());
    expect(bridge.signIn).toHaveBeenCalledTimes(2);
    expect(query('.workspace')).not.toBeNull();
  });

  it('puts an existing-account error on the email field in registration', async () => {
    bridge.register.mockResolvedValue({
      ok: false,
      error: {
        kind: 'email-in-use',
        message: 'An account with this email already exists. Sign in instead.',
      },
    });
    await render();
    await act(() => button('Create an account').click());
    expect(query('h1')?.textContent).toBe('Create your account');
    expect(document.activeElement).toBe(query('h1'));

    await act(() => submitButton().click());
    expect(document.activeElement).toBe(input('name'));

    await act(() => {
      type(input('name'), 'Mona Member');
      type(input('email'), 'mona@example.test');
      type(input('password'), 'correct horse battery');
      type(input('confirm-password'), 'correct horse battery');
    });
    await tickAll();
    await act(() => submitButton().click());

    expect(bridge.register).toHaveBeenCalledTimes(1);
    expect(query('[role="alert"]')).toBeNull();
    expect(describedText(input('email'))).toContain(
      'An account with this email already exists.',
    );
    expect(document.activeElement).toBe(input('email'));
  });

  it('asks for the Terms, Privacy Policy and recording as three separate un-ticked choices', async () => {
    await render();
    await act(() => button('Create an account').click());

    const keys = ['terms', 'privacy', 'recording'];
    expect(
      [...container.querySelectorAll('input[data-agreement]')].map((box) =>
        box.getAttribute('data-agreement'),
      ),
    ).toEqual(keys);
    for (const key of keys) {
      expect(tickbox(key).type).toBe('checkbox');
      expect(tickbox(key).checked).toBe(false);
    }
    expect(container.textContent).toContain('I accept the Terms of Service');
    expect(container.textContent).toContain('I accept the Privacy Policy');
    expect(container.textContent).toContain('record my own microphone');
    // Nothing about agreements is asked when signing in.
    await act(() => button('Sign in').click());
    expect(query('input[data-agreement]')).toBeNull();
  });

  it('refuses to register until every agreement is ticked and names the missing one', async () => {
    await fillRegistration();
    await act(() => tickbox('terms').click());
    await act(() => tickbox('privacy').click());
    await act(() => submitButton().click());

    expect(bridge.register).not.toHaveBeenCalled();
    const recording = tickbox('recording');
    expect(recording.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById(
        recording.getAttribute('aria-describedby')?.split(' ').pop() ?? '',
      )?.textContent,
    ).toContain('Agree to recording');
    expect(document.activeElement).toBe(recording);
    expect(tickbox('terms').getAttribute('aria-invalid')).toBeNull();
  });

  it('sends the versions of the three texts that were shown', async () => {
    bridge.register.mockResolvedValue({ ok: true, value: session });
    await fillRegistration();
    await tickAll();
    await act(() => submitButton().click());

    expect(bridge.getPolicies).toHaveBeenCalledTimes(1);
    expect(bridge.register).toHaveBeenCalledWith({
      email: 'mona@example.test',
      password: 'correct horse battery',
      displayName: 'Mona Member',
      agreements: {
        termsVersion: 'terms-v1',
        privacyVersion: 'privacy-v1',
        recordingVersion: 'recording-v2',
      },
    });
  });

  it('opens the exact text in a reader and keeps the tick unchanged', async () => {
    await render();
    await act(() => button('Create an account').click());
    await act(() => button('Read Privacy Policy').click());

    const dialog = query<HTMLDialogElement>('dialog');
    expect(dialog?.textContent).toContain('We keep your audio.');
    expect(dialog?.querySelector('li')?.textContent).toBe(
      'We keep your audio.',
    );
    expect(tickbox('privacy').checked).toBe(false);
    // A link to another document opens it here; nothing is navigated to.
    const link = dialog?.querySelector<HTMLButtonElement>('.auth-link');
    expect(link?.textContent).toBe('Terms');
    await act(() => link?.click());
    expect(dialog?.textContent).toContain('You agree to');
    expect(dialog?.querySelector('strong')?.textContent).toBe('these terms');
  });

  it('shows the new text and asks again when the texts changed during registration', async () => {
    bridge.register.mockResolvedValue({
      ok: false,
      error: {
        kind: 'conflict',
        code: 'policy_version_stale',
        message: 'The Terms, Privacy Policy or recording consent changed.',
      },
    });
    await fillRegistration();
    await tickAll();
    await act(() => submitButton().click());

    expect(bridge.getPolicies).toHaveBeenCalledTimes(2);
    expect(query('[role="alert"]')?.textContent).toContain('changed');
    // Nothing is carried over: the person agrees to the new text again.
    for (const key of ['terms', 'privacy', 'recording']) {
      expect(tickbox(key).checked).toBe(false);
    }
    // And this is not reported as an email problem.
    expect(describedText(input('email'))).not.toContain('already exists');
  });

  it('explains a text that did not load and loads it again on request', async () => {
    bridge.getPolicies.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'network', message: 'No connection.' },
    });
    await render();
    await act(() => button('Create an account').click());

    expect(query('[role="alert"]')?.textContent).toContain('No connection.');
    expect(query('input[data-agreement]')).toBeNull();
    await act(() => submitButton().click());
    expect(bridge.register).not.toHaveBeenCalled();

    await act(() => button('Try again').click());
    expect(tickbox('terms')).not.toBeNull();
  });

  it('shows both registration passwords with the toggle and clears them when switching modes', async () => {
    await render();
    await act(() => type(input('password'), 'typed before switching'));
    await act(() => button('Create an account').click());
    expect(input('password').value).toBe('');
    expect(input('password').autocomplete).toBe('new-password');
    expect(describedText(input('password'))).toContain(
      'Use at least 12 characters.',
    );

    const toggle = button('Show password');
    expect(toggle.getAttribute('aria-controls')?.split(' ')).toEqual([
      input('password').id,
      input('confirm-password').id,
    ]);
    await act(() => toggle.click());
    expect(input('password').type).toBe('text');
    expect(input('confirm-password').type).toBe('text');

    await act(() => button('Sign in').click());
    expect(query('h1')?.textContent).toBe('Sign in to TraceMate');
    expect(input('password').type).toBe('password');
    expect(query('input[name="confirm-password"]')).toBeNull();
  });

  it('shows session restoration as a status and never the form or workspace meanwhile', async () => {
    const restore = deferred<SessionState>();
    bridge.getSession = () => restore.promise;
    await render();

    const status = query('[role="status"]');
    expect(status?.textContent).toContain('Checking your session…');
    expect(query('form')).toBeNull();
    expect(query('.workspace')).toBeNull();
    expect(query('.auth-brand')?.textContent).toContain('TraceMate');
    // FE-08: the account screens show the wordmark alone.
    expect(query('.auth-brand .brand-mark')).toBeNull();

    await act(() => restore.resolve({ status: 'signed-in', session }));
    expect(query('.workspace')).not.toBeNull();
    expect(query('.auth-screen')).toBeNull();
  });

  it('returns to the form without a notice when there is no saved session', async () => {
    const restore = deferred<SessionState>();
    bridge.getSession = () => restore.promise;
    await render();
    await act(() => restore.resolve({ status: 'signed-out' }));

    expect(query('form')).not.toBeNull();
    expect(query('.auth-notice')).toBeNull();
  });
});
