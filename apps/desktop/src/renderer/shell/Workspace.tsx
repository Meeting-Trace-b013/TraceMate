import type { Meeting } from '@tracemate/contracts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ProjectSummary, SessionSummary } from '../../bridge';
import type { RecorderStatus } from '../../recorder';
import type { AuthController } from '../auth/auth-controller';
import {
  reviewAnchor,
  useCompanionAnchor,
  useCompanionCondition,
  useCompanionPage,
} from '../companion';
import { useBackendConnection } from '../hooks/useBackendConnection';
import { roleLabels } from '../meetings/labels';
import { AppSettingsPage } from '../pages/AppSettingsPage';
import { FinalizePage } from '../pages/FinalizePage';
import { JoinPage } from '../pages/JoinPage';
import { ResultsPage } from '../pages/ResultsPage';
import { MembersPage } from '../pages/MembersPage';
import { ProjectSettingsPage } from '../pages/ProjectSettingsPage';
import { MeetingsPage } from '../pages/MeetingsPage';
import { TasksPage } from '../pages/TasksPage';
import { InsightsPage } from '../pages/InsightsPage';
import { PrivacyPage } from '../pages/PrivacyPage';
import { ProjectsPage } from '../pages/ProjectsPage';
import { ArchivedProjectsPage } from '../pages/ArchivedProjectsPage';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';
import { useReviewAccess } from '../review/useReviewAccess';
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  StatusIndicator,
  type IconName,
} from '../ui';
import { NavSlider } from './NavSlider';
import { PageStripContext } from './page-strip';
import { RecordingActivityContext } from './recording-activity';
import { useLocalRemovals, useMeetingGone } from './useGoneNotices';
import { TraceMateBrand } from './TraceMateBrand';
import { connectionSummary, WorkspaceConnection } from './WorkspaceConnection';
import { WorkspaceMenu } from './WorkspaceMenu';
import './workspace.css';

export type Screen =
  | { name: 'projects' }
  /** The archived projects the account leads (FR-050). */
  | { name: 'archived-projects' }
  /** This computer's own settings, such as the companion. */
  | { name: 'app-settings' }
  /**
   * The account's Privacy & recording settings (ADR 037, FEAT-03). Opened
   * from a meeting room, it offers the way back to that room.
   */
  | {
      name: 'privacy';
      back?: { summary: ProjectSummary; meeting: Meeting };
    }
  | {
      name: 'meetings';
      summary: ProjectSummary;
      created?: boolean;
      /** Why the person was brought back, such as a deleted meeting. */
      notice?: string;
    }
  | {
      name: 'members' | 'project-settings' | 'tasks' | 'insights';
      summary: ProjectSummary;
    }
  | {
      name: 'join' | 'finalize' | 'results';
      summary: ProjectSummary;
      meeting: Meeting;
    };

const projectsScreen: Screen = { name: 'projects' };

/** What a meeting screen is called in the navigation and breadcrumbs. */
const meetingScreenLabels: Record<'join' | 'finalize' | 'results', string> = {
  join: 'Meeting room',
  finalize: 'Finalize & process',
  results: 'Results',
};

/** The page's short name, written along the sidebar's strip. */
const pageNames: Record<Screen['name'], string> = {
  projects: 'Projects',
  'archived-projects': 'Archived',
  'app-settings': 'App settings',
  privacy: 'Privacy',
  meetings: 'Meetings',
  tasks: 'Tasks',
  insights: 'Insights',
  members: 'Members',
  'project-settings': 'Settings',
  ...meetingScreenLabels,
  finalize: 'Processing',
};

/** A screen that belongs to no project. */
function outsideProject(
  screen: Screen,
): screen is Extract<
  Screen,
  { name: 'projects' | 'archived-projects' | 'app-settings' | 'privacy' }
> {
  return (
    screen.name === 'projects' ||
    screen.name === 'archived-projects' ||
    screen.name === 'app-settings' ||
    screen.name === 'privacy'
  );
}

function sameScreen(a: Screen, b: Screen): boolean {
  if (a.name !== b.name) return false;
  if (outsideProject(a) || outsideProject(b)) return true;
  if (a.summary.project.id !== b.summary.project.id) return false;
  return (
    !('meeting' in a) || !('meeting' in b) || a.meeting.id === b.meeting.id
  );
}

const capturePhaseLabels: Record<
  Exclude<RecorderStatus, 'idle'>,
  { tone: 'recording' | 'warning' | 'neutral'; label: string }
> = {
  starting: { tone: 'neutral', label: 'Starting recording…' },
  recording: { tone: 'recording', label: 'Recording' },
  paused: { tone: 'warning', label: 'Recording paused' },
  stopping: { tone: 'neutral', label: 'Stopping recording…' },
};

/**
 * The signed-in workspace. `App` keys it by session generation, so a new
 * session starts with fresh navigation and no previous account's titles.
 */
export function Workspace({
  user,
  controller,
}: {
  user: SessionSummary['user'];
  controller: AuthController;
}) {
  const [screen, setScreen] = useState<Screen>(projectsScreen);
  // The compact window's menu, and the wide window's sidebar with labels.
  const [navOpen, setNavOpen] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [strip, setStrip] = useState<HTMLElement | null>(null);
  // The meeting room widens while it shows the member panel (FR-039).
  const [panelShown, setPanelShown] = useState(false);
  const [blocked, setBlocked] = useState<'navigate' | 'sign-out' | null>(null);
  const [recorderPhase, setRecorderPhase] = useState<RecorderStatus>('idle');
  const { connection, retry } = useBackendConnection({ monitor: true });
  const viewport = useRef<HTMLElement>(null);
  const navToggle = useRef<HTMLButtonElement>(null);
  const stayButton = useRef<HTMLButtonElement>(null);

  const capturing = screen.name === 'join' && recorderPhase !== 'idle';
  const summary = outsideProject(screen) ? null : screen.summary;
  const projectDestination =
    screen.name === 'members'
      ? 'Members'
      : screen.name === 'tasks'
        ? 'Tasks'
        : screen.name === 'insights'
          ? 'Insights'
          : screen.name === 'project-settings'
            ? 'Settings'
            : null;
  const meeting = 'meeting' in screen ? screen.meeting : null;
  const meetingLabel =
    'meeting' in screen ? meetingScreenLabels[screen.name] : null;
  const server = connectionSummary(connection);
  const projectId = summary?.project.id ?? null;
  // The name to use in a notice once the project itself can no longer be read.
  const projectNameRef = useRef('');
  if (summary) projectNameRef.current = summary.project.name;
  const meetingId = meeting?.id ?? null;
  // Which page is open. A role read again below keeps the same page.
  const page = `${screen.name}:${projectId ?? ''}:${meetingId ?? ''}`;
  const [roleCheck, setRoleCheck] = useState(0);
  const review = useReviewAccess(controller, summary);
  // BLIP follows what the workspace already knows. Nothing comes back.
  useCompanionPage(page, screen.name);
  useCompanionCondition(
    'recording',
    capturing && recorderPhase === 'recording',
  );
  useCompanionCondition(
    'recording-paused',
    capturing && recorderPhase === 'paused',
  );
  useCompanionCondition(
    'review-pending',
    review.shown && review.count !== null && review.count > 0,
  );
  const sidebarAnchor = useCompanionAnchor('wall:sidebar');
  const recheckRole = useCallback(() => setRoleCheck((count) => count + 1), []);
  // Shown on the project list after a project that was open stops being yours.
  const [notice, setNotice] = useState<string | null>(null);

  // A change to this project's members, or to the account's own projects, makes
  // the role and the name be read again at once (ADR 038).
  useRealtime(['members', 'projects'], { projectId }, () => {
    if (projectId) recheckRole();
  });

  // A meeting the Leader deletes while it is open returns the person to the
  // project's meetings with a notice (FR-048).
  useMeetingGone(controller, meeting, (gone) => {
    setNavOpen(false);
    setBlocked(null);
    setScreen((now) =>
      'meeting' in now && now.meeting.id === gone.id
        ? {
            name: 'meetings',
            summary: now.summary,
            notice: `${gone.title} was deleted by the project Leader.`,
          }
        : now,
    );
  });
  const localRemovals = useLocalRemovals();

  const [meetingConsentNotice, setMeetingConsentNotice] =
    useState<Meeting | null>(null);
  const consentSignalVersion = useRef(0);
  useRealtime(['meetings', 'projects', 'meeting-consent'], {}, (signal) => {
    if (signal.kind === 'resync' || signal.topic !== 'meeting-consent') {
      if (
        signal.kind === 'resync' ||
        !signal.meetingId ||
        signal.meetingId === meetingConsentNotice?.id
      ) {
        consentSignalVersion.current += 1;
        setMeetingConsentNotice(null);
      }
      return;
    }
    const id = signal.meetingId;
    if (!id) return;
    const version = ++consentSignalVersion.current;
    void runProjectRequest(controller, (bridge) => bridge.getMeeting(id)).then(
      (result) => {
        if (
          version === consentSignalVersion.current &&
          result.ok &&
          result.value.hostUserId === user.id
        ) {
          setMeetingConsentNotice(result.value);
        }
      },
    );
  });

  // Each page starts at the top with focus on its title.
  useLayoutEffect(() => {
    const content = viewport.current;
    if (!content) return;
    content.scrollTop = 0;
    content.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [page]);

  // The project list's role can be out of date: the Leader may have changed it
  // since. Each project page, and each refused Live status read, asks the
  // server again, so a lost role hides what it no longer allows (FIX-06).
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    const projectName = projectNameRef.current;
    void runProjectRequest(controller, (bridge) =>
      bridge.getProjectSummary(projectId),
    ).then((result) => {
      if (!current) return;
      if (!result.ok) {
        // The project is gone or no longer open to this account: go back to
        // the project list instead of leaving a page the server refuses.
        const { error } = result;
        if (
          error.kind === 'forbidden' ||
          error.kind === 'not-found' ||
          error.kind === 'gone' ||
          error.code === 'project_not_found'
        ) {
          // Say why when the Leader archived or deleted it (FR-050).
          setNotice(
            error.code === 'project_archived'
              ? `${projectName} was archived by the project Leader.`
              : error.code === 'project_deleted'
                ? `${projectName} was deleted by the project Leader.`
                : 'You no longer have access to that project.',
          );
          setNavOpen(false);
          setBlocked(null);
          setScreen(projectsScreen);
        }
        return;
      }
      const fresh = result.value;
      setScreen((now) =>
        outsideProject(now) ||
        now.summary.project.id !== projectId ||
        (now.summary.role === fresh.role &&
          now.summary.project.name === fresh.project.name &&
          now.summary.project.archivedAt === fresh.project.archivedAt)
          ? now
          : now.name === 'project-settings' && fresh.role !== 'leader'
            ? { name: 'meetings', summary: fresh }
            : { ...now, summary: fresh },
      );
    });
    return () => {
      current = false;
    };
  }, [controller, projectId, page, roleCheck]);

  function navigate(next: Screen): void {
    if (next.name === 'projects' || !sameScreen(screen, next)) setNotice(null);
    if (sameScreen(screen, next)) {
      setNavOpen(false);
      return;
    }
    // Leaving the meeting room unmounts its recorder, which stops capture.
    if (capturing) {
      setBlocked('navigate');
      return;
    }
    setNavOpen(false);
    setScreen(next);
  }

  function signOut(): void {
    if (capturing) {
      setBlocked('sign-out');
      return;
    }
    void controller.signOut();
  }

  const openProject = (project: ProjectSummary) =>
    navigate({ name: 'meetings', summary: project });

  const back = !summary
    ? null
    : meeting
      ? { label: 'All meetings', onSelect: () => openProject(summary) }
      : { label: 'All projects', onSelect: () => navigate(projectsScreen) };

  return (
    <div
      className="workspace"
      data-nav-open={navOpen}
      data-sidebar={sideOpen ? 'open' : 'closed'}
    >
      <div
        ref={sidebarAnchor}
        className="workspace-sidebar"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !navOpen) return;
          setNavOpen(false);
          navToggle.current?.focus();
        }}
      >
        <div className="workspace-bar">
          <TraceMateBrand />
          <IconButton
            className="workspace-side-toggle"
            label={sideOpen ? 'Close the sidebar' : 'Open the sidebar'}
            title={sideOpen ? 'Close the sidebar' : 'Open the sidebar'}
            icon="sidebar"
            variant="ghost"
            onClick={() => setSideOpen((open) => !open)}
          />
          {connection.status === 'unavailable' && (
            <span className="workspace-bar-status">
              <StatusIndicator tone="warning">{server.label}</StatusIndicator>
            </span>
          )}
          <IconButton
            ref={navToggle}
            className="workspace-nav-toggle"
            label="Navigation"
            icon="menu"
            variant="ghost"
            aria-controls="workspace-panel"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((open) => !open)}
          />
        </div>

        <div id="workspace-panel" className="workspace-panel">
          <NavSlider
            closed={!sideOpen}
            rows={(copy) => (
              <>
                <NavItem
                  copy={copy}
                  icon="projects"
                  name="Projects"
                  current={
                    screen.name === 'projects' ||
                    screen.name === 'archived-projects'
                  }
                  onSelect={() => navigate(projectsScreen)}
                />
                <NavItem
                  copy={copy}
                  icon="microphone"
                  name="Privacy & recording"
                  current={screen.name === 'privacy'}
                  onSelect={() => navigate({ name: 'privacy' })}
                />
                {summary && (
                  <div
                    className="workspace-project"
                    role={copy ? undefined : 'group'}
                    aria-labelledby={
                      copy ? undefined : 'workspace-project-name'
                    }
                  >
                    <div className="workspace-project-head">
                      <div>
                        <p className="workspace-project-label">
                          Current project
                        </p>
                        <p
                          id={copy ? undefined : 'workspace-project-name'}
                          className="workspace-project-name"
                          title={summary.project.name}
                        >
                          <bdi dir="auto">{summary.project.name}</bdi>
                        </p>
                        <p className="workspace-project-role">
                          {summary.role
                            ? roleLabels[summary.role]
                            : 'Role unavailable'}
                        </p>
                      </div>
                    </div>
                    <NavItem
                      copy={copy}
                      icon="calendar"
                      name="Meetings"
                      current={screen.name === 'meetings'}
                      onSelect={() => openProject(summary)}
                    />
                    <NavItem
                      copy={copy}
                      icon="check"
                      name="Tasks"
                      current={screen.name === 'tasks'}
                      onSelect={() => navigate({ name: 'tasks', summary })}
                    />
                    <NavItem
                      copy={copy}
                      icon="eye"
                      name="Insights"
                      anchor={reviewAnchor}
                      current={screen.name === 'insights'}
                      onSelect={() => navigate({ name: 'insights', summary })}
                      count={
                        review.shown &&
                        review.count !== null &&
                        review.count > 0
                          ? `${review.count}${review.more ? '+' : ''}`
                          : undefined
                      }
                    />
                    <NavItem
                      copy={copy}
                      icon="members"
                      name="Members"
                      current={screen.name === 'members'}
                      onSelect={() => navigate({ name: 'members', summary })}
                    />
                    {summary.role === 'leader' && (
                      <NavItem
                        copy={copy}
                        icon="settings"
                        name="Settings"
                        current={screen.name === 'project-settings'}
                        onSelect={() =>
                          navigate({ name: 'project-settings', summary })
                        }
                      />
                    )}
                    {meeting && (
                      <NavItem
                        copy={copy}
                        icon="wave"
                        name={meeting.title}
                        current
                        onSelect={() => setNavOpen(false)}
                      >
                        <span
                          className="workspace-nav-title"
                          dir="auto"
                          title={meeting.title}
                        >
                          {meeting.title}
                        </span>
                        <span className="workspace-nav-detail">
                          {meetingLabel}
                        </span>
                        {capturing && (
                          <StatusIndicator
                            tone={capturePhaseLabels[recorderPhase].tone}
                          >
                            {capturePhaseLabels[recorderPhase].label}
                          </StatusIndicator>
                        )}
                      </NavItem>
                    )}
                  </div>
                )}
              </>
            )}
          />

          <div className="workspace-footer">
            {import.meta.env.DEV && (
              <span className="environment">Development</span>
            )}
            <WorkspaceConnection connection={connection} onRetry={retry} />
            <WorkspaceMenu
              className="workspace-account"
              label={
                <span className="workspace-account-label">
                  <Icon name="user" />
                  <span className="workspace-visually-hidden">Account: </span>
                  <bdi dir="auto">{user.displayName}</bdi>
                </span>
              }
            >
              <p className="workspace-menu-text">
                <strong>
                  <bdi dir="auto">{user.displayName}</bdi>
                </strong>
                <br />
                <bdi dir="auto">{user.email}</bdi>
              </p>
              <p className="workspace-menu-hint">
                To use another account, sign out and sign in again.
              </p>
              <Button
                variant="ghost"
                icon="settings"
                onClick={(event) => {
                  event.currentTarget.closest('details')!.open = false;
                  navigate({ name: 'app-settings' });
                }}
              >
                App settings
              </Button>
              <Button onClick={signOut}>Sign out</Button>
            </WorkspaceMenu>
          </div>
        </div>

        {/* The open page's own actions. Closed and in a narrow window it is
            hidden, and the page header offers the same actions. */}
        <div className="workspace-strip">
          <div
            ref={setStrip}
            className="workspace-strip-actions"
            role="group"
            aria-label="Page shortcuts"
          />
          {back && (
            <IconButton
              label={back.label}
              title={back.label}
              icon="back"
              variant="secondary"
              onClick={back.onSelect}
            />
          )}
          <span className="workspace-strip-name" aria-hidden="true">
            {pageNames[screen.name]}
          </span>
        </div>
      </div>

      <main
        ref={viewport}
        className="workspace-main"
        onPointerDown={() => {
          if (navOpen) setNavOpen(false);
        }}
      >
        <div
          className="workspace-content"
          data-width={
            (screen.name === 'join' && panelShown) ||
            screen.name === 'finalize' ||
            screen.name === 'results'
              ? 'wide'
              : 'reading'
          }
        >
          {summary && (
            <nav className="workspace-breadcrumbs" aria-label="Breadcrumb">
              {/* Each truncated name sets dir="auto" on its own box, which also
                  isolates it. A nested <bdi> would hide the text from that
                  detection and leave the box LTR, so an Arabic-first name
                  would lose its beginning to the ellipsis. */}
              <ol>
                <li>
                  <button
                    type="button"
                    onClick={() => navigate(projectsScreen)}
                  >
                    Projects
                  </button>
                </li>
                <li>
                  {meeting || projectDestination ? (
                    <button
                      type="button"
                      dir="auto"
                      title={summary.project.name}
                      onClick={() => openProject(summary)}
                    >
                      {summary.project.name}
                    </button>
                  ) : (
                    <span
                      aria-current="page"
                      dir="auto"
                      title={summary.project.name}
                    >
                      {summary.project.name}
                    </span>
                  )}
                </li>
                {projectDestination && (
                  <li>
                    <span aria-current="page">{projectDestination}</span>
                  </li>
                )}
                {meeting && (
                  <li>
                    <span aria-current="page" dir="auto" title={meeting.title}>
                      {screen.name === 'join' ? meeting.title : meetingLabel}
                    </span>
                  </li>
                )}
              </ol>
            </nav>
          )}

          {meetingConsentNotice && (
            <section
              className="meeting-note"
              aria-label="Meeting consent update"
            >
              <p role="status" key={consentSignalVersion.current}>
                Recording consent changed in{' '}
                <bdi>{meetingConsentNotice.title}</bdi>.
              </p>
              <Button
                variant="ghost"
                onClick={() => setMeetingConsentNotice(null)}
              >
                Dismiss
              </Button>
            </section>
          )}
          {localRemovals.removals.length > 0 && (
            <section
              className="meeting-note"
              aria-label="Recordings removed from this computer"
            >
              <p role="status">
                {localRemovals.removals.length === 1
                  ? 'A meeting you recorded was deleted by the project Leader. Its recording on this computer was removed.'
                  : `${localRemovals.removals.length} meetings you recorded were deleted by their project Leader. Their recordings on this computer were removed.`}
              </p>
              <Button
                variant="ghost"
                onClick={() => void localRemovals.dismiss()}
              >
                Dismiss
              </Button>
            </section>
          )}
          {summary?.project.archivedAt && (
            <section className="meeting-note" aria-label="Archived project">
              <p role="status">
                This project is archived. It is read-only until you reopen it in
                Settings.
              </p>
            </section>
          )}
          <PageStripContext value={strip}>
            {screen.name === 'projects' && (
              <ProjectsPage
                controller={controller}
                notice={notice}
                onOpen={openProject}
                onOpenArchived={() => navigate({ name: 'archived-projects' })}
                onCreated={(project) =>
                  navigate({
                    name: 'meetings',
                    summary: project,
                    created: true,
                  })
                }
              />
            )}
            {screen.name === 'meetings' && (
              <MeetingsPage
                key={screen.summary.project.id}
                controller={controller}
                summary={screen.summary}
                created={screen.created}
                notice={screen.notice}
                onOpen={(next) =>
                  navigate({
                    name: 'join',
                    summary: screen.summary,
                    meeting: next,
                  })
                }
                onFinalize={(next) =>
                  navigate({
                    name: 'finalize',
                    summary: screen.summary,
                    meeting: next,
                  })
                }
                onResults={(next) =>
                  navigate({
                    name: 'results',
                    summary: screen.summary,
                    meeting: next,
                  })
                }
              />
            )}
            {screen.name === 'archived-projects' && (
              <ArchivedProjectsPage
                controller={controller}
                onOpen={openProject}
                onReopened={openProject}
              />
            )}
            {screen.name === 'app-settings' && <AppSettingsPage />}
            {screen.name === 'privacy' && (
              <PrivacyPage
                controller={controller}
                backTo={
                  screen.back && {
                    title: screen.back.meeting.title,
                    onSelect: () => navigate({ name: 'join', ...screen.back! }),
                  }
                }
              />
            )}
            {screen.name === 'tasks' && (
              <TasksPage
                key={screen.summary.project.id}
                controller={controller}
                summary={screen.summary}
                user={user}
              />
            )}
            {screen.name === 'insights' && (
              <InsightsPage
                key={screen.summary.project.id}
                controller={controller}
                summary={screen.summary}
                review={review}
                onOpenTasks={() =>
                  navigate({ name: 'tasks', summary: screen.summary })
                }
              />
            )}
            {screen.name === 'members' && (
              <MembersPage
                key={screen.summary.project.id}
                controller={controller}
                summary={screen.summary}
                user={user}
              />
            )}
            {screen.name === 'project-settings' &&
              screen.summary.role === 'leader' && (
                <ProjectSettingsPage
                  key={screen.summary.project.id}
                  projectId={screen.summary.project.id}
                  controller={controller}
                  onDeleted={(gone) => {
                    navigate(projectsScreen);
                    setNotice(`Deleted ${gone.name}.`);
                  }}
                  onArchived={(project) => {
                    navigate(projectsScreen);
                    setNotice(
                      `Archived ${project.name}. Find it under Archived projects.`,
                    );
                  }}
                  onReopened={(project) =>
                    setScreen((now) =>
                      outsideProject(now) ||
                      now.summary.project.id !== project.id
                        ? now
                        : { ...now, summary: { ...now.summary, project } },
                    )
                  }
                />
              )}
            {screen.name === 'join' && (
              <RecordingActivityContext value={setRecorderPhase}>
                <JoinPage
                  key={screen.meeting.id}
                  controller={controller}
                  meeting={screen.meeting}
                  role={screen.summary.role}
                  onPanelChange={setPanelShown}
                  onAccessLost={recheckRole}
                  onFinalize={(next) =>
                    navigate({
                      name: 'finalize',
                      summary: screen.summary,
                      meeting: next,
                    })
                  }
                  onResults={(next) =>
                    navigate({
                      name: 'results',
                      summary: screen.summary,
                      meeting: next,
                    })
                  }
                  onBack={() => openProject(screen.summary)}
                  onPrivacy={() =>
                    navigate({
                      name: 'privacy',
                      back: {
                        summary: screen.summary,
                        meeting: screen.meeting,
                      },
                    })
                  }
                />
              </RecordingActivityContext>
            )}
            {screen.name === 'finalize' && (
              <FinalizePage
                key={screen.meeting.id}
                controller={controller}
                summary={screen.summary}
                meeting={screen.meeting}
                onResults={(next) =>
                  navigate({
                    name: 'results',
                    summary: screen.summary,
                    meeting: next,
                  })
                }
              />
            )}
            {screen.name === 'results' && (
              <ResultsPage
                key={screen.meeting.id}
                controller={controller}
                summary={screen.summary}
                meeting={screen.meeting}
                onFinalize={(next) =>
                  navigate({
                    name: 'finalize',
                    summary: screen.summary,
                    meeting: next,
                  })
                }
              />
            )}
          </PageStripContext>
        </div>
      </main>

      <Dialog
        open={blocked !== null}
        title={
          blocked === 'sign-out'
            ? 'Sign out while recording?'
            : 'Recording is still on'
        }
        description={
          blocked === 'sign-out'
            ? 'Signing out stops recording on this computer. Chunks already saved stay on this computer.'
            : 'Leaving the meeting room stops recording on this computer. Use Privacy stop first, then open another page.'
        }
        initialFocus={stayButton}
        onDismiss={() => setBlocked(null)}
      >
        <div className="workspace-dialog-actions">
          <Button ref={stayButton} onClick={() => setBlocked(null)}>
            Stay in meeting
          </Button>
          {blocked === 'sign-out' && (
            <Button
              variant="danger"
              onClick={() => {
                setBlocked(null);
                void controller.signOut();
              }}
            >
              Sign out and stop recording
            </Button>
          )}
        </div>
      </Dialog>
    </div>
  );
}

/**
 * One destination. `copy` draws the same row as plain text for the sliding
 * tab, which is hidden from assistive technology and cannot be focused.
 */
function NavItem({
  icon,
  name,
  current,
  copy,
  count,
  anchor = null,
  onSelect,
  children,
}: {
  icon: IconName;
  name: string;
  current: boolean;
  copy: boolean;
  /** How many items wait there, such as suggestions to review (FR-015). */
  count?: string;
  /** Lets BLIP point at this row. */
  anchor?: string | null;
  onSelect: () => void;
  children?: ReactNode;
}) {
  const companionAnchor = useCompanionAnchor(copy ? null : anchor);
  const content = (
    <>
      <Icon name={icon} />
      <span className="workspace-nav-label">{children ?? name}</span>
      {count && (
        <span className="workspace-nav-count">
          {count}
          <span className="workspace-visually-hidden"> waiting</span>
        </span>
      )}
    </>
  );
  if (copy) return <span className="workspace-nav-item">{content}</span>;
  return (
    <button
      ref={companionAnchor}
      type="button"
      className="workspace-nav-item"
      data-name={name}
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
    >
      {content}
    </button>
  );
}
