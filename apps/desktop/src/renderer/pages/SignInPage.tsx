import { useState, type FormEvent } from 'react';
import type { AuthController } from '../auth/auth-controller';
import {
  hasErrors,
  validateRegister,
  validateSignIn,
  type FieldErrors,
  type RegisterFields,
} from '../auth/validation';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { useBackendConnection } from '../hooks/useBackendConnection';

type Mode = 'sign-in' | 'register';

const emptyFields: RegisterFields = {
  displayName: '',
  email: '',
  password: '',
  confirmPassword: '',
};

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p className="field-error" id={id}>
      {message}
    </p>
  ) : null;
}

export function SignInPage({
  controller,
  notice,
}: {
  controller: AuthController;
  notice: string | null;
}) {
  const [mode, setMode] = useState<Mode>('sign-in');
  const [fields, setFields] = useState<RegisterFields>(emptyFields);
  const [errors, setErrors] = useState<FieldErrors<keyof RegisterFields>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { connection, retry } = useBackendConnection();

  const registering = mode === 'register';

  function update(field: keyof RegisterFields, value: string): void {
    setFields((previous) => ({ ...previous, [field]: value }));
  }

  function switchMode(next: Mode): void {
    setMode(next);
    setErrors({});
    setFormError(null);
    setFields((previous) => ({
      ...previous,
      password: '',
      confirmPassword: '',
    }));
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const found = registering
      ? validateRegister(fields)
      : validateSignIn(fields);
    setErrors(found);
    setFormError(null);
    if (hasErrors(found)) return;

    setBusy(true);
    const email = fields.email.trim();
    const result = registering
      ? await controller.register({
          email,
          password: fields.password,
          displayName: fields.displayName.trim(),
        })
      : await controller.signIn({ email, password: fields.password });
    setBusy(false);
    if (!result.ok) {
      setFormError(result.error.message);
      if (
        result.error.kind === 'server-unavailable' ||
        result.error.kind === 'network'
      ) {
        retry();
      }
    }
  }

  const describedBy = (field: keyof RegisterFields) =>
    errors[field] ? `${field}-error` : undefined;

  return (
    <div className="auth-layout">
      <section className="panel auth" aria-labelledby="auth-title">
        <h2 id="auth-title">
          {registering ? 'Create your account' : 'Sign in to TraceMate'}
        </h2>
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        <form
          className="form"
          onSubmit={(event) => void submit(event)}
          noValidate
        >
          {registering && (
            <label className="field">
              <span>Name</span>
              <input
                type="text"
                autoComplete="name"
                value={fields.displayName}
                onChange={(event) => update('displayName', event.target.value)}
                aria-invalid={Boolean(errors.displayName)}
                aria-describedby={describedBy('displayName')}
              />
              <FieldError id="displayName-error" message={errors.displayName} />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              autoComplete="email"
              value={fields.email}
              onChange={(event) => update('email', event.target.value)}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={describedBy('email')}
            />
            <FieldError id="email-error" message={errors.email} />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete={registering ? 'new-password' : 'current-password'}
              value={fields.password}
              onChange={(event) => update('password', event.target.value)}
              aria-invalid={Boolean(errors.password)}
              aria-describedby={describedBy('password')}
            />
            <FieldError id="password-error" message={errors.password} />
          </label>
          {registering && (
            <label className="field">
              <span>Confirm password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={fields.confirmPassword}
                onChange={(event) =>
                  update('confirmPassword', event.target.value)
                }
                aria-invalid={Boolean(errors.confirmPassword)}
                aria-describedby={describedBy('confirmPassword')}
              />
              <FieldError
                id="confirmPassword-error"
                message={errors.confirmPassword}
              />
            </label>
          )}
          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Please wait…' : registering ? 'Create account' : 'Sign in'}
          </button>
        </form>
        <p className="detail switch-mode">
          {registering ? 'Already have an account?' : 'New to TraceMate?'}{' '}
          <button
            type="button"
            className="link"
            onClick={() => switchMode(registering ? 'sign-in' : 'register')}
          >
            {registering ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </section>
      <ConnectionPanel connection={connection} retry={retry} />
    </div>
  );
}
