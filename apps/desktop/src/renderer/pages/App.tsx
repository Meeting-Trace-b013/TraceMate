import '../auth/auth.css';
import { AgreementGate } from '../auth/AgreementGate';
import { AuthLine } from '../auth/AuthLine';
import { CompanionProvider } from '../companion';
import { useAuth } from '../hooks/useAuth';
import { TraceMateBrand } from '../shell/TraceMateBrand';
import { Workspace } from '../shell/Workspace';
import { LoadingState } from '../ui';
import { SignInPage } from './SignInPage';

export function App() {
  const { state, controller } = useAuth();

  if (state.status === 'signed-in') {
    return (
      // The Terms, Privacy Policy and recording consent come before the
      // workspace, once, for an account that has not answered (ADR 037).
      <AgreementGate key={state.generation} controller={controller}>
        <CompanionProvider>
          <Workspace user={state.session.user} controller={controller} />
        </CompanionProvider>
      </AgreementGate>
    );
  }

  // Sign-in, session restore and sign-out stay outside the workspace shell.
  return (
    <main className="auth-screen">
      <header className="auth-brand">
        <TraceMateBrand />
        {import.meta.env.DEV && (
          <span className="environment">Development</span>
        )}
      </header>
      <AuthLine />
      <div className="auth-column">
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
