import type { Meeting } from '@tracemate/contracts';
import { useState } from 'react';
import type { ProjectSummary } from '../../bridge';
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
  const [screen, setScreen] = useState<Screen>({ name: 'projects' });
  const [signingOut, setSigningOut] = useState(false);

  async function signOut(): Promise<void> {
    setSigningOut(true);
    await controller.signOut();
    setSigningOut(false);
    setScreen({ name: 'projects' });
  }

  return (
    <main
      className={
        state.status === 'signed-in' && screen.name === 'live-status'
          ? 'app-shell wide'
          : 'app-shell'
      }
    >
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
          {state.status === 'signed-in' && (
            <>
              <span className="account" title={state.session.user.email}>
                {state.session.user.displayName}
              </span>
              <button
                type="button"
                onClick={() => void signOut()}
                disabled={signingOut}
              >
                Sign out
              </button>
            </>
          )}
        </div>
      </header>

      {state.status === 'loading' && (
        <p className="detail" role="status">
          Checking your session…
        </p>
      )}
      {state.status === 'signed-out' && (
        <SignInPage controller={controller} notice={state.notice} />
      )}
      {state.status === 'signed-in' && screen.name === 'projects' && (
        <ProjectsPage
          controller={controller}
          onOpen={(summary) => setScreen({ name: 'meetings', summary })}
        />
      )}
      {state.status === 'signed-in' && screen.name === 'meetings' && (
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
      {state.status === 'signed-in' && screen.name === 'live-status' && (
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
      {state.status === 'signed-in' && screen.name === 'join' && (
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
    </main>
  );
}
