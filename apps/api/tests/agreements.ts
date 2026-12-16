import { currentPolicyVersions } from '../src/modules/auth/policies.js';

/** The versions a test account agrees to when it registers (ADR 037). */
export const currentAgreements = { ...currentPolicyVersions };
