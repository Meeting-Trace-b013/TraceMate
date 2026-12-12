import type { Meeting } from '@tracemate/contracts';
import { useState, type ReactNode } from 'react';
import type { ProjectSummary, SessionSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useAuth } from '../hooks/useAuth';
import { JoinPage } from './JoinPage';
import { LiveStatusPage } from './LiveStatusPage';
import { MeetingsPage } from './MeetingsPage';
import { ProjectsPage } from './ProjectsPage';
import { SignInPage } from './SignInPage';

type Screen =
  | { name: 'projects' }
  | { name: 'meetings'; summary: ProjectSummary }
  | { name: 'join'; summary: ProjectSummary; meeting: Meeting }
  | { name: 'live-status'; summary: ProjectSummary; meeting: Meeting };

export function App() {
  const { state, controller } = useAuth();

  if (state.status === 'signed-in') {
    return (
      <Workspace
        key={state.generation}
        user={state.session.user}
        controller={controller}
      />
    );
  }

  return (
    <AppShell>
      {state.status === 'signed-out' ? (
        <SignInPage controller={controller} notice={state.notice} />
      ) : (
        <p className="detail" role="status">
          {state.status === 'signing-out'
            ? 'Signing out…'
            : 'Checking your session…'}
        </p>
      )}
    </AppShell>
  );
}

function AppShell({
  wide = false,
  account,
  children,
}: {
  wide?: boolean;
  account?: { user: SessionSummary['user']; signOut: () => void };
  children: ReactNode;
}) {
  return (
    <main className={wide ? 'app-shell wide' : 'app-shell'}>
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <h1>TraceMate</h1>
        </div>
        <div className="header-actions">
          {import.meta.env.DEV && (
            <span className="environment">Development</span>
          )}
          {account && (
            <>
              <span className="account" title={account.user.email}>
                {account.user.displayName}
              </span>
              <button type="button" onClick={account.signOut}>
                Sign out
              </button>
            </>
          )}
        </div>
      </header>
      {children}
    </main>
  );
}

function Workspace({
  user,
  controller,
}: {
  user: SessionSummary['user'];
  controller: AuthController;
}) {
  const [screen, setScreen] = useState<Screen>({ name: 'projects' });

  return (
    <AppShell
      wide={screen.name === 'live-status'}
      account={{ user, signOut: () => void controller.signOut() }}
    >
      {screen.name === 'projects' && (
        <ProjectsPage
          controller={controller}
          onOpen={(summary) => setScreen({ name: 'meetings', summary })}
        />
      )}
      {screen.name === 'meetings' && (
        <MeetingsPage
          controller={controller}
          summary={screen.summary}
          onBack={() => setScreen({ name: 'projects' })}
          onJoin={(meeting) =>
            setScreen({ name: 'join', summary: screen.summary, meeting })
          }
          onLiveStatus={(meeting) =>
            setScreen({ name: 'live-status', summary: screen.summary, meeting })
          }
        />
      )}
      {screen.name === 'live-status' && (
        <LiveStatusPage
          key={screen.meeting.id}
          controller={controller}
          summary={screen.summary}
          meeting={screen.meeting}
          onBack={() =>
            setScreen({ name: 'meetings', summary: screen.summary })
          }
        />
      )}
      {screen.name === 'join' && (
        <JoinPage
          key={screen.meeting.id}
          controller={controller}
          summary={screen.summary}
          meeting={screen.meeting}
          onBack={() =>
            setScreen({ name: 'meetings', summary: screen.summary })
          }
        />
      )}
    </AppShell>
  );
}
