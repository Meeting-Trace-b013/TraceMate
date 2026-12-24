import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AgreementStatus, PolicySet } from '@tracemate/contracts';
import type { AuthController } from './auth-controller';
import {
  AgreementTicks,
  nothingTicked,
  type AgreementKey,
  type AgreementTicked,
} from './AgreementTicks';
import { TraceMateBrand } from '../shell/TraceMateBrand';
import { Button, ErrorState, LoadingState } from '../ui';

type GateState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  /** Nothing is left to answer: show the workspace. */
  | { phase: 'done' }
  | { phase: 'ask'; status: AgreementStatus; policies: PolicySet };

const unavailable =
  'TraceMate could not check the Terms and Privacy Policy. Try again.';

const order: readonly AgreementKey[] = ['terms', 'privacy', 'recording'];

/** How the heading names each pending text. */
const headingName: Record<AgreementKey, string> = {
  terms: 'the Terms',
  privacy: 'the Privacy Policy',
  recording: 'your recording choice',
};

/** How the introduction names each pending text. */
const introName: Record<AgreementKey, string> = {
  terms: 'the Terms of Service',
  privacy: 'the Privacy Policy',
  recording: 'the recording consent',
};

/** "a", "a and b", "a, b and c". */
function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The heading and introduction name only the texts this account still has to
 * answer, so a person asked again for one changed text is not told to review
 * all three (DOC-22).
 */
export function agreementCopy(pending: readonly AgreementKey[]): {
  heading: string;
  intro: string;
} {
  const keys = order.filter((key) => pending.includes(key));
  return {
    heading: `Review ${list(keys.map((key) => headingName[key]))}`,
    intro: `TraceMate needs your answer to ${list(
      keys.map((key) => introName[key]),
    )}. Read ${keys.length === 1 ? 'it' : 'them'} and answer once. TraceMate asks again only if a text changes.`,
  };
}

const requiredMissing: Partial<Record<AgreementKey, string>> = {
  terms: 'Accept the Terms of Service to continue.',
  privacy: 'Accept the Privacy Policy to continue.',
};

/**
 * Shows the Terms, Privacy Policy and recording consent once to an account
 * that has not answered for the current text (ADR 037), then the workspace.
 * It never asks again until a new version of a text is published.
 */
export function AgreementGate({
  controller,
  children,
}: {
  controller: AuthController;
  children: ReactNode;
}) {
  const [state, setState] = useState<GateState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [ticked, setTicked] = useState<AgreementTicked>(nothingTicked);
  const [errors, setErrors] = useState<Partial<Record<AgreementKey, string>>>(
    {},
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const group = useRef<HTMLDivElement>(null);

  const load = useCallback(async (): Promise<GateState> => {
    try {
      const status = await controller.run((bridge) => bridge.getAgreements());
      if (!status.ok) return { phase: 'error', message: status.error.message };
      // An account with nothing to answer never needs the text.
      if (status.value.pending.length === 0) {
        return { phase: 'done' };
      }
      const policies = await controller.getPolicies();
      if (!policies.ok) {
        return { phase: 'error', message: policies.error.message };
      }
      return { phase: 'ask', status: status.value, policies: policies.value };
    } catch {
      return { phase: 'error', message: unavailable };
    }
  }, [controller]);

  useEffect(() => {
    let current = true;
    setState({ phase: 'loading' });
    void load().then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [load, attempt]);

  if (state.phase === 'done') return <>{children}</>;

  async function submit(): Promise<void> {
    if (submitting.current || state.phase !== 'ask') return;
    const { status } = state;
    const missing: Partial<Record<AgreementKey, string>> = {};
    for (const key of status.pending) {
      if (key !== 'recording' && !ticked[key])
        missing[key] = requiredMissing[key];
    }
    setErrors(missing);
    setFormError(null);
    const first = (['terms', 'privacy'] as const).find((key) => missing[key]);
    if (first) {
      group.current
        ?.querySelector<HTMLInputElement>(`input[data-agreement="${first}"]`)
        ?.focus();
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      const result = await controller.run((bridge) =>
        bridge.acceptAgreements({
          termsVersion: status.terms.version,
          privacyVersion: status.privacy.version,
          recording: {
            version: status.recording.version,
            // Declining recording is allowed: the account is simply not recorded.
            decision: ticked.recording ? 'granted' : 'declined',
          },
        }),
      );
      if (result.ok) {
        setState(
          result.value.pending.length === 0
            ? { phase: 'done' }
            : { phase: 'ask', status: result.value, policies: state.policies },
        );
        return;
      }
      setFormError(result.error.message);
      if (result.error.code === 'policy_version_stale') {
        setTicked(nothingTicked);
        setAttempt((value) => value + 1);
      }
    } catch {
      setFormError('TraceMate could not save your answer. Try again.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="auth-screen">
      <header className="auth-brand">
        <TraceMateBrand mark={false} />
      </header>
      <div className="auth-column">
        {state.phase === 'loading' ? (
          <LoadingState title="Checking the Terms and Privacy Policy…" />
        ) : state.phase === 'error' ? (
          <ErrorState
            title="Terms and Privacy Policy did not load"
            description={state.message}
            action={
              <>
                <Button
                  icon="refresh"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  Try again
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => void controller.signOut()}
                >
                  Sign out
                </Button>
              </>
            }
          />
        ) : (
          <section className="auth" aria-labelledby="agreement-title">
            <header className="auth-heading">
              <h1 id="agreement-title" tabIndex={-1} ref={focusOnMount}>
                {agreementCopy(state.status.pending).heading}
              </h1>
              <p>{agreementCopy(state.status.pending).intro}</p>
            </header>
            <form
              className="auth-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div ref={group} className="agreement-group">
                <AgreementTicks
                  policies={state.policies}
                  keys={state.status.pending}
                  ticked={ticked}
                  errors={errors}
                  disabled={busy}
                  recordingOptional
                  onChange={(key, value) =>
                    setTicked((previous) => ({ ...previous, [key]: value }))
                  }
                />
              </div>
              {state.status.pending.includes('recording') && (
                <p className="agreement-hint">
                  If you do not agree to recording you can still use TraceMate.
                  You will not be recorded.
                </p>
              )}
              {formError && (
                <div className="auth-error" role="alert">
                  <p>{formError}</p>
                </div>
              )}
              <Button
                type="submit"
                variant="primary"
                className="auth-submit"
                loading={busy}
              >
                {busy ? 'Saving…' : 'Continue'}
              </Button>
            </form>
            <p className="auth-switch">
              <button
                type="button"
                className="auth-link"
                disabled={busy}
                onClick={() => void controller.signOut()}
              >
                Sign out instead
              </button>
            </p>
          </section>
        )}
      </div>
    </main>
  );
}

function focusOnMount(element: HTMLHeadingElement | null): void {
  element?.focus();
}
