import { describe, expect, it } from 'vitest';
import {
  hasErrors,
  validateProjectName,
  validateRegister,
  validateSignIn,
} from '../src/renderer/auth/validation';

const valid = {
  displayName: 'Mona Member',
  email: ' Mona@Example.test ',
  password: 'twelve chars',
  confirmPassword: 'twelve chars',
};

describe('sign-in and registration checks', () => {
  it('requires an email address and a password to sign in', () => {
    expect(validateSignIn({ email: '', password: '' })).toEqual({
      email: 'Enter your email address.',
      password: 'Enter your password.',
    });
    expect(validateSignIn({ email: 'not-an-email', password: 'x' })).toEqual({
      email: 'Enter a valid email address, such as name@example.com.',
    });
    expect(
      hasErrors(validateSignIn({ email: 'a@b.test', password: 'x' })),
    ).toBe(false);
  });

  it('applies the account password rules when registering', () => {
    expect(validateRegister(valid)).toEqual({});
    expect(
      validateRegister({
        ...valid,
        password: 'short',
        confirmPassword: 'short',
      }),
    ).toEqual({ password: 'Use at least 12 characters.' });
    const long = 'é'.repeat(37);
    expect(
      validateRegister({ ...valid, password: long, confirmPassword: long })
        .password,
    ).toBe('Use a shorter password (at most 72 bytes).');
    expect(
      validateRegister({ ...valid, confirmPassword: 'something else' }),
    ).toEqual({ confirmPassword: 'The passwords do not match.' });
    expect(validateRegister({ ...valid, displayName: '   ' })).toEqual({
      displayName: 'Enter your name.',
    });
  });

  it('checks project names', () => {
    expect(validateProjectName('  ')).toBe('Enter a project name.');
    expect(validateProjectName('x'.repeat(101))).toBe(
      'Use 100 characters or fewer.',
    );
    expect(validateProjectName('Graduation project')).toBeUndefined();
  });
});
