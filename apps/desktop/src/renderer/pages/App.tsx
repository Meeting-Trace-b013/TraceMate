import { useAuth } from '../hooks/useAuth';
import { TraceMateBrand } from '../shell/TraceMateBrand';
import { Workspace } from '../shell/Workspace';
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

  return (
    <main className="app-shell">
      <header className="app-header">
        <TraceMateBrand heading />
        {import.meta.env.DEV && (
          <span className="environment">Development</span>
        )}
      </header>
      {state.status === 'signed-out' ? (
        <SignInPage controller={controller} notice={state.notice} />
      ) : (
        <p className="detail" role="status">
          {state.status === 'signing-out'
            ? 'Signing out…'
            : 'Checking your session…'}
        </p>
      )}
    </main>
  );
}
