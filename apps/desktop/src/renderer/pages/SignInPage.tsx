import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  AgreementTicks,
  nothingTicked,
  type AgreementKey,
  type AgreementTicked,
} from '../auth/AgreementTicks';
import type { AuthController } from '../auth/auth-controller';
import {
  hasErrors,
  validateRegister,
  validateSignIn,
  type FieldErrors,
  type RegisterFields,
} from '../auth/validation';
import { useBackendConnection } from '../hooks/useBackendConnection';
import { usePolicies } from '../hooks/usePolicies';
import { connectionSummary } from '../shell/WorkspaceConnection';
import {
  Button,
  ErrorState,
  FormField,
  Icon,
  IconButton,
  Input,
  LoadingState,
  StatusIndicator,
} from '../ui';

type Mode = 'sign-in' | 'register';
type Field = keyof RegisterFields;

const emptyFields: RegisterFields = {
  displayName: '',
  email: '',
  password: '',
  confirmPassword: '',
};

const registerAgreements: readonly AgreementKey[] = [
  'terms',
  'privacy',
  'recording',
];

const agreementMissing: Record<AgreementKey, string> = {
  terms: 'Accept the Terms of Service to create an account.',
  privacy: 'Accept the Privacy Policy to create an account.',
  recording:
    'Agree to recording to create an account. TraceMate records your own microphone in meetings.',
};

/** The order a person reads the fields in, so the first error gets focus. */
const fieldOrder: Field[] = [
  'displayName',
  'email',
  'password',
  'confirmPassword',
];

const copy = {
  'sign-in': {
    title: 'Sign in to TraceMate',
    lead: 'Continue to your projects and meetings.',
    submit: 'Sign in',
    busy: 'Signing in…',
    switchPrompt: 'New to TraceMate?',
    switchAction: 'Create an account',
  },
  register: {
    title: 'Create your account',
    lead: 'Leaders and Co-Leaders add you to their projects by this email address.',
    submit: 'Create account',
    busy: 'Creating account…',
    switchPrompt: 'Already have an account?',
    switchAction: 'Sign in',
  },
} as const;

export function SignInPage({
  controller,
  notice,
}: {
  controller: AuthController;
  notice: string | null;
}) {
  const [mode, setMode] = useState<Mode>('sign-in');
  const [fields, setFields] = useState<RegisterFields>(emptyFields);
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [ticked, setTicked] = useState<AgreementTicked>(nothingTicked);
  const [tickErrors, setTickErrors] = useState<
    Partial<Record<AgreementKey, string>>
  >({});
  const { connection, retry } = useBackendConnection();
  const server = connectionSummary(connection);

  // Enter can submit again before React re-renders with `busy`.
  const submitting = useRef(false);
  const inputs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);

  const registering = mode === 'register';
  const text = copy[mode];
  const { state: policies, reload: reloadPolicies } = usePolicies(
    () => controller.getPolicies(),
    registering,
  );
  const ticks = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    heading.current?.focus();
  }, [mode]);

  function focusField(field: Field): void {
    inputs.current[field]?.focus();
  }

  function update(field: Field, value: string): void {
    setFields((previous) => ({ ...previous, [field]: value }));
    // An edited field is no longer known to be wrong.
    setErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function switchMode(next: Mode): void {
    focusHeading.current = true;
    setMode(next);
    setErrors({});
    setFormError(null);
    setTickErrors({});
    setPasswordVisible(false);
    setFields((previous) => ({
      ...previous,
      password: '',
      confirmPassword: '',
    }));
  }

  function tick(key: AgreementKey, value: boolean): void {
    setTicked((previous) => ({ ...previous, [key]: value }));
    setTickErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }

  function trackCapsLock(event: KeyboardEvent<HTMLInputElement>): void {
    setCapsLock(event.getModifierState('CapsLock'));
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting.current) return;
    const found: FieldErrors<Field> = registering
      ? validateRegister(fields)
      : validateSignIn(fields);
    // The three agreements are separate, un-pre-ticked and all required.
    const missing: Partial<Record<AgreementKey, string>> = {};
    if (registering) {
      for (const key of registerAgreements) {
        if (!ticked[key]) missing[key] = agreementMissing[key];
      }
    }
    setErrors(found);
    setTickErrors(missing);
    setFormError(null);
    if (hasErrors(found)) {
      const first = fieldOrder.find((field) => found[field]);
      if (first) focusField(first);
      return;
    }
    if (registering) {
      const firstMissing = registerAgreements.find((key) => missing[key]);
      if (firstMissing) {
        ticks.current
          ?.querySelector<HTMLInputElement>(
            `input[data-agreement="${firstMissing}"]`,
          )
          ?.focus();
        return;
      }
      if (policies.status !== 'ready') {
        setFormError('Wait for the Terms and Privacy Policy to load.');
        return;
      }
    }

    submitting.current = true;
    setBusy(true);
    setPasswordVisible(false);
    const email = fields.email.trim();
    let result: Awaited<ReturnType<AuthController['signIn']>>;
    try {
      result =
        registering && policies.status === 'ready'
          ? await controller.register({
              email,
              password: fields.password,
              displayName: fields.displayName.trim(),
              agreements: {
                termsVersion: policies.policies.terms.version,
                privacyVersion: policies.policies.privacy.version,
                recordingVersion: policies.policies.recording.version,
              },
            })
          : await controller.signIn({ email, password: fields.password });
    } catch {
      // The bridge failed outright; keep the form usable.
      result = {
        ok: false,
        error: {
          kind: 'configuration',
          message: 'TraceMate could not complete the request. Try again.',
        },
      };
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    if (result.ok) return;

    const { error } = result;
    if (error.kind === 'invalid-credentials') {
      // Keep the email, clear the rejected password and put the cursor there.
      setFields((previous) => ({ ...previous, password: '' }));
      setFormError(error.message);
      focusField('password');
      return;
    }
    if (error.code === 'policy_version_stale') {
      // The text changed while the form was open: show the new text and ask again.
      setTicked(nothingTicked);
      reloadPolicies();
      setFormError(error.message);
      return;
    }
    if (error.kind === 'email-in-use') {
      setErrors({ email: error.message });
      focusField('email');
      return;
    }
    // Main's messages already say what happened and what to do next.
    setFormError(error.message);
    if (error.kind === 'server-unavailable' || error.kind === 'network') {
      retry();
    }
  }

  function control(field: Field) {
    return {
      ref: (element: HTMLInputElement | null) => {
        inputs.current[field] = element;
      },
      value: fields[field],
      readOnly: busy,
      onChange: (event: { target: HTMLInputElement }) =>
        update(field, event.target.value),
    };
  }

  const passwordIds = registering
    ? 'auth-password auth-confirm-password'
    : 'auth-password';
  const passwordType = passwordVisible ? 'text' : 'password';

  return (
    <section className="auth auth-entry" aria-labelledby="auth-title">
      <header className="auth-heading">
        <h1 id="auth-title" ref={heading} tabIndex={-1}>
          {text.title}
        </h1>
        <p>{text.lead}</p>
      </header>

      {notice && (
        <p className="auth-notice" role="status">
          <Icon name="alert" />
          <span>{notice}</span>
        </p>
      )}

      <form
        className="auth-form"
        onSubmit={(event) => void submit(event)}
        aria-describedby={formError ? 'auth-error' : undefined}
        noValidate
      >
        {registering && (
          <FormField id="auth-name" label="Name" error={errors.displayName}>
            {(props) => (
              <Input
                {...props}
                {...control('displayName')}
                name="name"
                type="text"
                autoComplete="name"
              />
            )}
          </FormField>
        )}

        <FormField id="auth-email" label="Email" error={errors.email}>
          {(props) => (
            <Input
              {...props}
              {...control('email')}
              name="email"
              type="email"
              inputMode="email"
              autoComplete={registering ? 'email' : 'username'}
              autoCapitalize="off"
              spellCheck={false}
            />
          )}
        </FormField>

        <FormField
          id="auth-password"
          label="Password"
          description={
            [
              registering && 'Use at least 12 characters.',
              capsLock && 'Caps Lock is on.',
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
          error={errors.password}
        >
          {(props) => (
            <div className="auth-password">
              <Input
                {...props}
                {...control('password')}
                name="password"
                type={passwordType}
                autoComplete={registering ? 'new-password' : 'current-password'}
                autoCapitalize="off"
                spellCheck={false}
                onKeyDown={trackCapsLock}
                onKeyUp={trackCapsLock}
                onBlur={() => setCapsLock(false)}
              />
              <IconButton
                variant="ghost"
                className="auth-password-toggle"
                icon={passwordVisible ? 'eye-off' : 'eye'}
                label="Show password"
                aria-pressed={passwordVisible}
                aria-controls={passwordIds}
                onClick={() => setPasswordVisible((visible) => !visible)}
              />
            </div>
          )}
        </FormField>

        {registering && (
          <FormField
            id="auth-confirm-password"
            label="Confirm password"
            error={errors.confirmPassword}
          >
            {(props) => (
              <Input
                {...props}
                {...control('confirmPassword')}
                name="confirm-password"
                type={passwordType}
                autoComplete="new-password"
                autoCapitalize="off"
                spellCheck={false}
              />
            )}
          </FormField>
        )}

        {registering && (
          <div ref={ticks} className="agreement-group">
            {policies.status === 'ready' ? (
              <AgreementTicks
                policies={policies.policies}
                keys={registerAgreements}
                ticked={ticked}
                errors={tickErrors}
                disabled={busy}
                onChange={tick}
              />
            ) : policies.status === 'error' ? (
              <ErrorState
                title="Terms and Privacy Policy did not load"
                description={policies.message}
                action={
                  <Button icon="refresh" onClick={reloadPolicies}>
                    Try again
                  </Button>
                }
              />
            ) : (
              <LoadingState title="Loading the Terms and Privacy Policy…" />
            )}
          </div>
        )}

        <Button
          type="submit"
          variant="primary"
          className="auth-submit"
          loading={busy}
          aria-disabled={registering && policies.status !== 'ready'}
        >
          {busy ? text.busy : text.submit}
        </Button>

        {/* Right under the action, in space kept for it so nothing jumps. */}
        <div className="auth-message">
          {formError && (
            <div className="auth-error" id="auth-error" role="alert">
              <p>{formError}</p>
            </div>
          )}
        </div>
      </form>

      <p className="auth-switch">
        {text.switchPrompt}{' '}
        <button
          type="button"
          className="auth-link"
          disabled={busy}
          onClick={() => switchMode(registering ? 'sign-in' : 'register')}
        >
          {text.switchAction}
        </button>
      </p>

      <footer className="auth-server">
        <StatusIndicator tone={server.tone} announce>
          {server.label}
        </StatusIndicator>
        <Button
          variant="ghost"
          icon="refresh"
          className="auth-server-retry"
          loading={connection.status === 'checking'}
          onClick={retry}
        >
          Check again
        </Button>
        {connection.status === 'unavailable' && <p>{connection.message}</p>}
      </footer>
    </section>
  );
}
