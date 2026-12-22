// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopResult, SessionSummary } from '../src/bridge';
import { App } from '../src/renderer/pages/App';
import {
  meeting,
  otherUserId,
  project,
  user,
  answeredAgreements,
} from './fakes/api';
import { deferred } from './fakes/deferred';

const firstAccount: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};
const secondAccount: SessionSummary = {
  ...firstAccount,
  user: {
    id: otherUserId,
    email: 'other@example.test',
    displayName: 'Second account',
  },
};

const privateProject = project({ name: 'First account private project' });
const privateMeeting = meeting({ title: 'First account private meeting' });
const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });

describe('account-scoped desktop workspace', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // Keep fixture sessions within the timer's supported delay.
    vi.spyOn(Date, 'now').mockReturnValue(
      Date.parse(firstAccount.expiresAt) - 60_000,
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  function findButton(label: string): HTMLButtonElement {
    const button = [...container.querySelectorAll('button')].find((item) =>
      item.textContent?.startsWith(label),
    );
    if (!button) throw new Error(`Missing button ${label}`);
    return button;
  }

  async function click(label: string) {
    await act(() => findButton(label).click());
  }

  function type(selector: string, value: string) {
    const field = container.querySelector<HTMLInputElement>(selector);
    if (!field) throw new Error(`Missing field ${selector}`);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('opens only the new account projects after the API rejects the old session', async () => {
    const listProjects = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          items: [{ project: privateProject, role: 'leader' }],
          nextCursor: null,
        }),
      )
      .mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    const listMeetings = vi
      .fn()
      .mockResolvedValueOnce(ok({ items: [privateMeeting], nextCursor: null }))
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: 'signed-out', message: 'Session revoked' },
      });
    vi.stubGlobal('traceMate', {
      getSession: async () => ({ status: 'signed-in', session: firstAccount }),
      getAgreements: async () => ok(answeredAgreements),
      signIn: async () => ok(secondAccount),
      listProjects,
      listMeetings,
    });

    await act(() => root.render(<App />));
    await click(privateProject.name);
    expect(container.textContent).toContain(privateMeeting.title);
    await click('Refresh');
    expect(container.textContent).toContain('Your session has ended.');
    expect(container.textContent).not.toContain(privateProject.name);

    await act(() => {
      type('input[type="email"]', secondAccount.user.email);
      type('input[type="password"]', 'test-password');
    });
    await click('Sign in');
    expect(container.textContent).toContain('Second account');
    expect(container.textContent).toContain('No projects yet');
    expect(container.textContent).not.toContain(privateProject.name);
    expect(container.textContent).not.toContain(privateMeeting.title);
    expect(listMeetings).toHaveBeenCalledTimes(2);
  });

  it('unmounts the meeting panel while sign-out is still in flight (FR-039)', async () => {
    const revocation = deferred<DesktopResult<null>>();
    const unsubscribe = vi.fn();
    const unwatchLiveStatus = vi.fn(async () => ok(null));
    vi.stubGlobal('traceMate', {
      getSession: async () => ({ status: 'signed-in', session: firstAccount }),
      getAgreements: async () => ok(answeredAgreements),
      signOut: () => revocation.promise,
      listProjects: async () =>
        ok({
          items: [{ project: privateProject, role: 'leader' }],
          nextCursor: null,
        }),
      listMeetings: async () =>
        ok({ items: [privateMeeting], nextCursor: null }),
      // The room reads the meeting, so it knows this account is the Host.
      getMeeting: async () => ok(privateMeeting),
      getOwnAttendance: async () =>
        ok({
          participant: null,
          meetingStatus: privateMeeting.status,
          recordingStartedAt: privateMeeting.recordingStartedAt,
        }),
      // The rest of the meeting room, which this test does not use.
      onMicrophoneAuthorizationLost: () => () => undefined,
      onRecordingPolicyChanged: () => () => undefined,
      getRecordingPolicy: async () => null,
      getUploadStatus: async () => ({ ok: false }),
      onUploadStatusChanged: () => () => undefined,
      reportNetworkOnline: async () => undefined,
      getInterruptedRecordings: async () => ok([]),
      watchLiveStatus: async () => ok(null),
      unwatchLiveStatus,
      onLiveStatusChanged: () => unsubscribe,
    });

    await act(() => root.render(<App />));
    await click(privateProject.name);
    await click(privateMeeting.title);
    expect(container.querySelector('.meeting-panel')).not.toBeNull();
    expect(container.textContent).toContain(privateMeeting.title);
    await click('Sign out');

    expect(container.textContent).toContain('Signing out…');
    expect(container.textContent).not.toContain(privateMeeting.title);
    expect(container.textContent).not.toContain(privateProject.name);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(unwatchLiveStatus).toHaveBeenCalledTimes(1);

    await act(() => revocation.resolve(ok(null)));
    expect(container.textContent).toContain('Sign in to TraceMate');
  });
});
