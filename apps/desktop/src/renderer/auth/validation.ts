/**
 * Client-side checks that mirror the account API's rules (ADR 012), so most
 * mistakes are explained before a request is sent. The server stays the
 * authority and its errors are still shown.
 */

export type FieldErrors<Field extends string> = Partial<Record<Field, string>>;

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function passwordBytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

function checkEmail(email: string): string | undefined {
  const trimmed = email.trim();
  if (!trimmed) return 'Enter your email address.';
  if (trimmed.length > 254 || !emailShape.test(trimmed)) {
    return 'Enter a valid email address, such as name@example.com.';
  }
}

export interface SignInFields {
  email: string;
  password: string;
}

export function validateSignIn(
  fields: SignInFields,
): FieldErrors<keyof SignInFields> {
  const errors: FieldErrors<keyof SignInFields> = {};
  const email = checkEmail(fields.email);
  if (email) errors.email = email;
  if (!fields.password) errors.password = 'Enter your password.';
  return errors;
}

export interface RegisterFields extends SignInFields {
  displayName: string;
  confirmPassword: string;
}

export function validateRegister(
  fields: RegisterFields,
): FieldErrors<keyof RegisterFields> {
  const errors: FieldErrors<keyof RegisterFields> = {};
  const name = fields.displayName.trim();
  if (!name) errors.displayName = 'Enter your name.';
  else if ([...name].length > 100) {
    errors.displayName = 'Use 100 characters or fewer.';
  }

  const email = checkEmail(fields.email);
  if (email) errors.email = email;

  const password = fields.password;
  if ([...password].length < 12) {
    errors.password = 'Use at least 12 characters.';
  } else if (passwordBytes(password) > 72) {
    errors.password = 'Use a shorter password (at most 72 bytes).';
  } else if (/[\r\n\0]/u.test(password)) {
    errors.password = 'The password cannot contain line breaks.';
  }

  if (fields.confirmPassword !== password) {
    errors.confirmPassword = 'The passwords do not match.';
  }
  return errors;
}

export function validateProjectName(name: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a project name.';
  if ([...trimmed].length > 100) return 'Use 100 characters or fewer.';
  if (/\p{Cc}/u.test(trimmed)) return 'Remove control characters.';
}

export function hasErrors(errors: object): boolean {
  return Object.keys(errors).length > 0;
}
