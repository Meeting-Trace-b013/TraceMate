import '../auth/auth.css';
import { useAuth } from '../hooks/useAuth';
import { TraceMateBrand } from '../shell/TraceMateBrand';
import { Workspace } from '../shell/Workspace';
import { LoadingState } from '../ui';
import { SignInPage } from './SignInPage';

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

  // Sign-in, session restore and sign-out stay outside the workspace shell.
  return (
    <main className="auth-screen">
      <div className="auth-column">
        <header className="auth-brand">
          <TraceMateBrand />
          {import.meta.env.DEV && (
            <span className="environment">Development</span>
          )}
        </header>
        {state.status === 'signed-out' ? (
          <SignInPage controller={controller} notice={state.notice} />
        ) : state.status === 'signing-out' ? (
          <LoadingState title="Signing out…" />
        ) : (
          <LoadingState
            title="Checking your session…"
            description="TraceMate is confirming a saved sign-in with the server."
          />
        )}
      </div>
    </main>
  );
}
