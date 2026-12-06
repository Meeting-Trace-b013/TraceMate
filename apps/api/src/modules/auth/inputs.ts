import { fullFormats } from 'ajv-formats/dist/formats.js';
import type { RegisterAccount, SignInRequest } from '@tracemate/contracts';

function getEmailFormat(): RegExp {
  const emailFormat = fullFormats.email;
  if (!(emailFormat instanceof RegExp)) {
    throw new Error('Expected the standard email format validator.');
  }
  return emailFormat;
}

const emailFormat = getEmailFormat();

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  if (email.length <= 254 && emailFormat.test(email)) return email;
}

function isPassword(value: unknown, minimumLength: number): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 72 ||
    value.includes('\u0000') ||
    /[\r\n]/u.test(value)
  ) {
    return false;
  }
  const bytes = Buffer.from(value);
  return (
    bytes.length <= 72 &&
    bytes.toString('utf8') === value &&
    [...value].length >= minimumLength
  );
}

export function isNewPassword(value: unknown): value is string {
  return isPassword(value, 12);
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

export function readSignIn(value: unknown): SignInRequest | undefined {
  const fields = asObject(value);
  if (!fields || Object.keys(fields).length !== 2) return;
  const email = normalizeEmail(fields.email);
  if (email && isPassword(fields.password, 1)) {
    return { email, password: fields.password };
  }
}

export function readRegistration(value: unknown): RegisterAccount | undefined {
  const fields = asObject(value);
  if (!fields || Object.keys(fields).length !== 3) return;
  const email = normalizeEmail(fields.email);
  const displayName =
    typeof fields.displayName === 'string' ? fields.displayName.trim() : '';
  if (
    email &&
    displayName &&
    !displayName.includes('\u0000') &&
    [...displayName].length <= 100 &&
    isNewPassword(fields.password)
  ) {
    return { email, displayName, password: fields.password };
  }
}
