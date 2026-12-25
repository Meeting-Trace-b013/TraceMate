// @vitest-environment happy-dom

import type { ProjectMember, ProjectMemberPage } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  ProjectSummaryPage,
} from '../src/bridge';
import { App } from '../src/renderer/pages/App';
import { parseVocabulary } from '../src/renderer/projects/project-fields';
import {
  meeting,
  otherUserId,
  project,
  projectId,
  user,
  answeredAgreements,
} from './fakes/api';
import { deferred } from './fakes/deferred';

const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const fail = (
  kind: DesktopError['kind'],
  message: string,
  code?: string,
): DesktopResult<never> => ({
  ok: false,
  error: { kind, message, code },
});
const first = project();
const second = project({
  id: '34567890-1234-4234-8234-123456789abc',
  name: 'Second project',
});
const owner: ProjectMember = {
  projectId,
  userId: user.id,
  displayName: user.displayName,
  roleKey: 'leader',
  canReview: false,
  joinedAt: first.createdAt,
};
const member: ProjectMember = {
  ...owner,
  userId: otherUserId,
  displayName: 'سارة أحمد',
  roleKey: 'member',
};

function page<T>(items: T[], nextCursor: string | null = null) {
  return ok({ items, nextCursor });
}

function makeBridge(role: 'leader' | 'co_leader' | 'member' = 'leader') {
  return {
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    getSession: vi.fn<AccountBridge['getSession']>(async () => ({
      status: 'signed-in',
      session: {
        user,
        expiresAt: '2090-01-01T00:00:00.000Z',
        remembered: true,
      },
    })),
    listProjects: vi.fn<AccountBridge['listProjects']>(async () =>
      page([{ project: first, role }]),
    ),
    listMeetings: vi.fn<AccountBridge['listMeetings']>(async () => page([])),
    getProject: vi.fn<AccountBridge['getProject']>(async () => ok(first)),
    listProjectMembers: vi.fn<AccountBridge['listProjectMembers']>(async () =>
      page(role === 'leader' ? [owner, member] : [{ ...owner, roleKey: role }]),
    ),
    createProject: vi.fn<AccountBridge['createProject']>(async () =>
      ok({ project: second, role: 'leader' }),
    ),
    addProjectMember: vi.fn<AccountBridge['addProjectMember']>(async () =>
      ok({ ...member, userId: second.id, displayName: 'Added Person' }),
    ),
    updateProjectMemberRole: vi.fn<AccountBridge['updateProjectMemberRole']>(
      async (_projectId, _userId, roleKey) => ok({ ...member, roleKey }),
    ),
    updateProjectSettings: vi.fn<AccountBridge['updateProjectSettings']>(
      async (_id, settings) => ok(settings),
    ),
  };
}

describe('project workspace', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  function button(text: string, within: ParentNode = container) {
    const found = [
      ...within.querySelectorAll<HTMLButtonElement>('button'),
    ].find(
      (element) =>
        element.textContent?.trim() === text ||
        element.getAttribute('aria-label') === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  }

  async function click(text: string, within?: ParentNode) {
    await act(() => button(text, within).click());
  }

  const nav = () => container.querySelector('nav[aria-label="Workspace"]')!;
  const dialog = () =>
    container.querySelector<HTMLDialogElement>('dialog[open]')!;
  const main = () => container.querySelector('main')!;
  const text = () => main().textContent ?? '';
  const section = () => main().querySelector('section')!;

  async function start(bridge = makeBridge()) {
    vi.stubGlobal('traceMate', bridge);
    await act(() => root.render(<App />));
    return bridge;
  }

  async function open(name = first.name) {
    const row = [
      ...main().querySelectorAll<HTMLButtonElement>('.project-open'),
    ].find((item) => item.querySelector('strong')?.textContent === name);
    if (!row) throw new Error(`Missing project: ${name}`);
    await act(() => row.click());
  }

  async function enter(selector: string, value: string) {
    const field = container.querySelector<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >(selector)!;
    const control = Object.getPrototypeOf(field);
    await act(() => {
      Object.getOwnPropertyDescriptor(control, 'value')?.set?.call(
        field,
        value,
      );
      field.dispatchEvent(
        new Event(field instanceof HTMLSelectElement ? 'change' : 'input', {
          bubbles: true,
        }),
      );
    });
  }

  async function submit(within: ParentNode) {
    await act(() =>
      within
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
  }

  it.each(['co_leader', 'member'] as const)(
    'keeps role editing and settings Leader-only for %s',
    async (role) => {
      const bridge = await start(makeBridge(role));
      await open();
      await click('Members', nav());
      expect(document.activeElement?.textContent).toBe('Members');
      expect(button('Members', nav()).getAttribute('aria-current')).toBe(
        'page',
      );
      expect(text()).toContain(role === 'co_leader' ? 'Co-Leader' : 'Member');
      expect(main().querySelector('.project-identity')?.textContent).toContain(
        user.displayName,
      );
      expect(
        [...container.querySelectorAll('button')].some((item) =>
          ['Change role', 'Settings'].includes(item.textContent ?? ''),
        ),
      ).toBe(false);
      expect(text().includes('Add member')).toBe(role === 'co_leader');
      expect(bridge.listProjectMembers).toHaveBeenCalledWith(projectId, null);
      expect(bridge.getProject).not.toHaveBeenCalled();
    },
  );

  it('shows member names instead of account IDs, including Arabic, long and shared names (FIX-01)', async () => {
    const longName = 'Abdelrahman Mohamed Abdelaziz Elsayed '.repeat(3).trim();
    const twinA: ProjectMember = {
      ...member,
      userId: '22222222-2222-4222-8222-222222222222',
      displayName: 'Omar Ali',
      roleKey: 'co_leader',
    };
    const twinB: ProjectMember = {
      ...member,
      userId: '33333333-3333-4333-8333-333333333333',
      displayName: ' omar ali ',
      roleKey: 'member',
    };
    const long: ProjectMember = {
      ...member,
      userId: '44444444-4444-4444-8444-444444444444',
      displayName: longName,
    };
    const bridge = makeBridge();
    bridge.listProjectMembers.mockResolvedValueOnce(
      page([owner, member, twinA, twinB, long]),
    );
    await start(bridge);
    await open();
    await click('Members', nav());
    const roster = section().textContent ?? '';
    for (const shown of [member, twinA, long]) {
      expect(roster).toContain(shown.displayName);
      expect(roster).not.toContain(shown.userId);
    }
    expect(roster).not.toContain(twinB.userId);
    const arabic = [...section().querySelectorAll('bdi')].find(
      (node) => node.textContent === member.displayName,
    );
    expect(arabic?.getAttribute('dir')).toBe('auto');
    expect(
      roster.match(/Another member has the same name/g) ?? [],
    ).toHaveLength(2);
    const labels = [
      ...main().querySelectorAll('button[aria-label^="Change role for"]'),
    ].map((node) => node.getAttribute('aria-label'));
    expect(labels).toContain(`Change role for ${member.displayName}`);
    expect(labels).toContain(`Change role for ${longName}`);
    const twins = labels.filter((label) => /omar ali/i.test(label ?? ''));
    expect(twins).toHaveLength(2);
    expect(new Set(twins).size).toBe(2);
    expect(twins.join(' ')).toContain('Co-Leader');
    expect(twins.join(' ')).toContain('Member');

    await act(() =>
      main()
        .querySelector<HTMLButtonElement>(`button[aria-label="${twins[0]}"]`)!
        .click(),
    );
    expect(dialog().textContent).toMatch(/omar ali/i);
    expect(dialog().textContent).not.toContain(twinA.userId);
    expect(dialog().textContent).not.toContain(twinB.userId);
  });

  it('adds by registered email, keeps retries idempotent and changes an assignable role', async () => {
    const bridge = makeBridge();
    bridge.addProjectMember
      .mockResolvedValueOnce(
        fail('not-found', 'Not found', 'account_not_found'),
      )
      .mockResolvedValueOnce(fail('conflict', 'Duplicate', 'already_member'))
      .mockResolvedValueOnce(fail('network', 'Check the connection.'));
    await start(bridge);
    await open();
    await click('Members', nav());
    expect(
      main().querySelectorAll('button[aria-label^="Change role for"]'),
    ).toHaveLength(1);
    button('Add member', main()).focus();
    await click('Add member', main());
    expect(document.activeElement?.getAttribute('name')).toBe('email');
    await submit(dialog());
    expect(dialog().textContent).toContain(
      'Enter the email address of a registered account.',
    );
    expect(bridge.addProjectMember).not.toHaveBeenCalled();

    await enter('dialog[open] input', ' unknown@EXAMPLE.test ');
    await submit(dialog());
    expect(dialog().textContent).toContain('No registered account');
    await enter('dialog[open] input', 'member@example.test');
    await submit(dialog());
    expect(dialog().textContent).toContain('already a member');
    await enter('dialog[open] input', 'addition@example.test');
    await submit(dialog());
    expect(dialog().textContent).toContain('Check the connection.');
    await submit(dialog());
    expect(bridge.addProjectMember.mock.calls[0]?.[1].email).toBe(
      'unknown@example.test',
    );
    expect(bridge.addProjectMember.mock.calls[2]).toEqual(
      bridge.addProjectMember.mock.calls[3],
    );
    expect(text()).toContain('Member added.');
    expect(document.activeElement).toBe(button('Add member', main()));

    await click(`Change role for ${member.displayName}`);
    expect(dialog().textContent).toContain(member.displayName);
    expect(dialog().textContent).not.toContain(member.userId);
    expect(
      [...dialog().querySelectorAll('option')].map((option) => option.value),
    ).toEqual(['member', 'co_leader', 'leader']);
    await enter('dialog[open] select', 'leader');
    expect(dialog().textContent).toContain('You will become a Member');
    expect(dialog().textContent).toContain('Transfer leadership');
    await submit(dialog());
    expect(bridge.updateProjectMemberRole).toHaveBeenCalledWith(
      projectId,
      member.userId,
      'leader',
    );
    expect(section().textContent).toContain('Leadership transferred.');
    expect(section().textContent).toContain('Leader');
  });

  it('keeps the loaded rows on refresh and pagination failure, retries and deduplicates', async () => {
    const bridge = makeBridge();
    const waiting = deferred<DesktopResult<ProjectSummaryPage>>();
    bridge.listProjects
      .mockResolvedValueOnce(page([{ project: first, role: 'leader' }], 'p2'))
      .mockImplementationOnce(() => waiting.promise)
      .mockResolvedValueOnce(
        page([
          { project: first, role: 'leader' },
          { project: second, role: 'leader' },
        ]),
      )
      .mockResolvedValueOnce(fail('network', 'Refresh failed.'));
    await start(bridge);
    await click('Load more projects');
    expect(text()).toContain(first.name);
    expect(text()).toContain('Loading projects…');
    await act(() =>
      waiting.resolve(fail('server-unavailable', 'Try again shortly.')),
    );
    expect(text()).toContain('Could not load more projects');
    expect(text()).toContain(first.name);
    await click('Try again');
    expect(bridge.listProjects.mock.calls).toEqual([[null], ['p2'], ['p2']]);
    expect(section().querySelectorAll('.project-open')).toHaveLength(2);
    await click('Refresh', main());
    expect(text()).toContain('Refresh failed.');
    expect(text()).toContain(second.name);
  });

  it('clears inaccessible roster data and retries from the first page', async () => {
    const bridge = makeBridge();
    bridge.listProjectMembers
      .mockResolvedValueOnce(page([owner, member], 'p2'))
      .mockResolvedValueOnce(
        fail('not-found', 'Project unavailable.', 'project_not_found'),
      )
      .mockResolvedValueOnce(page([owner]));
    await start(bridge);
    await open();
    await click('Members', nav());
    await click('Load more members');
    expect(section().textContent).not.toContain(member.displayName);
    expect(section().textContent).toContain('Project unavailable.');
    expect(main().textContent).not.toContain('Add member');
    await click('Try again');
    expect(bridge.listProjectMembers.mock.calls).toEqual([
      [projectId, null],
      [projectId, 'p2'],
      [projectId, null],
    ]);
    expect(section().textContent).toContain(user.displayName);
  });

  it('opens the created project and keeps the creation key on a failed request', async () => {
    const bridge = makeBridge();
    bridge.createProject.mockResolvedValueOnce(fail('network', 'Try again.'));
    await start(bridge);
    await click('New project');
    await submit(dialog());
    expect(dialog().textContent).toContain('Enter a project name.');
    await enter('dialog[open] input', ' Second project ');
    await submit(dialog());
    expect(dialog().textContent).toContain('Try again.');
    await submit(dialog());
    expect(bridge.createProject.mock.calls[0]).toEqual(
      bridge.createProject.mock.calls[1],
    );
    expect(main().querySelector('h1')?.textContent).toBe(second.name);
    expect(text()).toContain('Project created.');
  });

  it('ignores a roster response after switching projects and removes the workspace on revocation', async () => {
    const bridge = makeBridge();
    const late = deferred<DesktopResult<ProjectMemberPage>>();
    bridge.listProjects.mockResolvedValue(
      page([
        { project: first, role: 'leader' },
        { project: second, role: 'member' },
      ]),
    );
    bridge.listProjectMembers
      .mockImplementationOnce(() => late.promise)
      .mockResolvedValueOnce(
        page([{ ...member, projectId: second.id, userId: user.id }], 'next'),
      )
      .mockResolvedValueOnce(fail('network', 'Roster page unavailable.'))
      .mockResolvedValueOnce(fail('signed-out', 'Session revoked.'));
    await start(bridge);
    await open();
    await click('Members', nav());
    expect(text()).toContain('Loading members…');
    await click('Projects', nav());
    await open(second.name);
    await click('Members', nav());
    await act(() => late.resolve(page([owner, member])));
    expect(section().textContent).not.toContain(member.displayName);
    expect(section().textContent).toContain('Member');
    await click('Load more members');
    expect(section().textContent).toContain('Roster page unavailable.');
    expect(section().textContent).toContain(user.displayName);
    await click('Try again');
    expect(bridge.listProjectMembers.mock.calls).toEqual([
      [projectId, null],
      [second.id, null],
      [second.id, 'next'],
      [second.id, 'next'],
    ]);
    expect(container.textContent).toContain('Your session has ended.');
    expect(container.textContent).not.toContain(second.name);
  });

  it('loads, validates and saves project settings and clears the form on access failure', async () => {
    const bridge = makeBridge();
    await start(bridge);
    await open();
    await click('Settings', nav());
    await enter('textarea', 'TraceMate\nTraceMate');
    await submit(main());
    expect(text()).toContain('Entry 2 is a duplicate.');
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    expect(bridge.updateProjectSettings).not.toHaveBeenCalled();
    await enter('select[name="speechLanguage"]', 'mixed');
    await enter('select[name="summaryLanguage"]', 'english');
    await enter('textarea', '  TraceMate  \nفريق');
    bridge.updateProjectSettings.mockResolvedValueOnce(
      fail('network', 'Try saving again.'),
    );
    await submit(main());
    expect(text()).toContain('Try saving again.');
    await submit(main());
    expect(bridge.updateProjectSettings).toHaveBeenLastCalledWith(projectId, {
      speechLanguage: 'mixed',
      summaryLanguage: 'english',
      vocabulary: ['TraceMate', 'فريق'],
    });
    expect(text()).toContain('Settings saved.');
    await enter('textarea', 'changed');
    bridge.updateProjectSettings.mockResolvedValueOnce(
      fail('not-found', 'Project unavailable.', 'project_not_found'),
    );
    await submit(main());
    expect(main().querySelector('textarea')).toBeNull();
    expect(text()).toContain('Project unavailable.');
  });

  describe('archive and delete (FR-050)', () => {
    const archivedAt = '2026-12-25T10:00:00.000Z';
    const archived = project({ archivedAt });

    function closingBridge() {
      return {
        ...makeBridge(),
        archiveProject: vi.fn<AccountBridge['archiveProject']>(async () =>
          ok(archived),
        ),
        reopenProject: vi.fn<AccountBridge['reopenProject']>(async () =>
          ok(first),
        ),
        deleteProject: vi.fn<AccountBridge['deleteProject']>(async () =>
          ok(null),
        ),
        listArchivedProjects: vi.fn<AccountBridge['listArchivedProjects']>(
          async () => page([]),
        ),
      };
    }

    it('archives the project, then finds and reopens it under Archived projects', async () => {
      const bridge = closingBridge();
      await start(bridge);
      expect(text()).not.toContain('Archived projects');
      await open();
      await click('Settings', nav());
      await click('Archive project');
      expect(dialog().textContent).toContain('Every meeting, recording');
      expect(document.activeElement?.textContent).toBe('Keep open');
      bridge.listProjects.mockResolvedValue(page([]));
      bridge.listArchivedProjects.mockResolvedValue(
        page([{ project: archived, role: 'leader' }]),
      );
      await click('Archive project', dialog());
      expect(bridge.archiveProject).toHaveBeenCalledWith(projectId);
      expect(text()).toContain(
        `Archived ${first.name}. Find it under Archived projects.`,
      );

      await click('Archived projects');
      expect(text()).toContain('Only you see these');
      expect(text()).toContain('Read-only');
      bridge.listProjects.mockResolvedValue(
        page([{ project: first, role: 'leader' }]),
      );
      await click('Reopen');
      expect(bridge.reopenProject).toHaveBeenCalledWith(projectId);
      expect(button('Meetings', nav()).getAttribute('aria-current')).toBe(
        'page',
      );
      expect(text()).not.toContain('This project is archived');
    });

    it('shows an archived project read-only to its Leader', async () => {
      const bridge = closingBridge();
      bridge.listProjects.mockResolvedValue(page([]));
      bridge.listArchivedProjects.mockResolvedValue(
        page([{ project: archived, role: 'leader' }]),
      );
      bridge.getProject.mockResolvedValue(ok(archived));
      const ended = meeting({
        status: 'ended',
        endedAt: '2026-12-06T12:00:00.000Z',
      });
      bridge.listMeetings.mockResolvedValue(page([ended]));
      await start(bridge);
      await click('Archived projects');
      await open();
      expect(text()).toContain('This project is archived. It is read-only');
      expect(text()).not.toContain('New meeting');
      // The ended meeting this Leader hosted can be read, not finalized.
      expect(text()).toContain('Results');
      expect(text()).not.toContain('Finalize & process');
      expect(text()).not.toContain('Delete');
      await click('Members', nav());
      expect(text()).not.toContain('Add member');
      expect(text()).not.toContain('Change role');
      await click('Settings', nav());
      expect(
        container.querySelector<HTMLTextAreaElement>('textarea')?.readOnly,
      ).toBe(true);
      expect(text()).not.toContain('Save settings');
      expect(text()).not.toContain('Archive project');
      await click('Reopen project');
      expect(bridge.reopenProject).toHaveBeenCalledWith(projectId);
      expect(text()).toContain('Archive project');
      expect(text()).not.toContain('This project is archived');
    });

    it('deletes the project only after its exact name is typed', async () => {
      const bridge = closingBridge();
      await start(bridge);
      await open();
      await click('Settings', nav());
      await click('Delete project');
      const confirm = () => button('Delete project', dialog());
      expect(document.activeElement?.getAttribute('name')).toBe('confirmName');
      expect(confirm().disabled).toBe(true);
      await enter('input[name="confirmName"]', first.name.toUpperCase());
      expect(confirm().disabled).toBe(true);
      await submit(dialog());
      expect(bridge.deleteProject).not.toHaveBeenCalled();

      await enter('input[name="confirmName"]', ` ${first.name} `);
      expect(confirm().disabled).toBe(false);
      bridge.deleteProject.mockResolvedValueOnce(
        fail(
          'conflict',
          'A meeting in this project is live. End it first, then try again.',
          'project_has_live_meeting',
        ),
      );
      await act(() => confirm().click());
      expect(dialog().textContent).toContain(
        'A meeting in this project is live',
      );

      bridge.listProjects.mockResolvedValue(page([]));
      await act(() => confirm().click());
      expect(bridge.deleteProject).toHaveBeenCalledTimes(2);
      expect(dialog()).toBeNull();
      expect(text()).toContain(`Deleted ${first.name}.`);
    });

    it.each([
      ['project_archived', 'forbidden', 'was archived by the project Leader.'],
      ['project_deleted', 'gone', 'was deleted by the project Leader.'],
    ] as const)(
      'returns a member to the project list when the Leader closes the project (%s)',
      async (code, kind, notice) => {
        const bridge = {
          ...makeBridge('member'),
          getProjectSummary: vi.fn<AccountBridge['getProjectSummary']>(
            async () => ok({ project: first, role: 'member' }),
          ),
        };
        await start(bridge);
        await open();
        bridge.getProjectSummary.mockResolvedValue(fail(kind, 'Closed.', code));
        bridge.listProjects.mockResolvedValue(page([]));
        await click('Members', nav());
        expect(text()).toContain(`${first.name} ${notice}`);
        expect(container.querySelector('h1')?.textContent).toBe('Projects');
      },
    );
  });
});

describe('vocabulary input', () => {
  it('accepts supplementary characters and trims lines', () => {
    expect(parseVocabulary('  فريق \r\n\r\n' + '𐐀'.repeat(100))).toEqual({
      entries: ['فريق', '𐐀'.repeat(100)],
    });
  });

  it('rejects too many entries, overlong entries, control characters and unpaired surrogates', () => {
    expect(
      parseVocabulary(
        Array.from({ length: 201 }, (_, i) => String(i)).join('\n'),
      ),
    ).toHaveProperty('error');
    for (const word of ['x'.repeat(101), 'a\tword', '\uD800']) {
      expect(parseVocabulary(word)).toHaveProperty('error');
    }
  });
});
