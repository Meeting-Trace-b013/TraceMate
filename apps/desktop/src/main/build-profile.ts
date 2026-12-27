/**
 * What this build is, fixed when it is compiled (ADR 045). An internal beta
 * build is made with `electron-vite build --mode beta`. Every other build
 * keeps the development behaviour and reads its settings at run time.
 */
export interface BuildProfile {
  /** An installer made for the team's internal beta. */
  beta: boolean;
  /** The only server a beta build talks to. */
  apiOrigin: string | null;
  /** macOS replaces an app by itself only if a certificate signed it. */
  macSigned: boolean;
}

type BuildEnvironment = Readonly<Record<string, unknown>>;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

export function readBuildProfile(env: BuildEnvironment): BuildProfile {
  if (env.MODE !== 'beta')
    return { beta: false, apiOrigin: null, macSigned: false };
  return {
    beta: true,
    apiOrigin: text(env.MAIN_VITE_BETA_API_ORIGIN),
    macSigned: env.MAIN_VITE_BETA_MAC_SIGNED === '1',
  };
}

export const buildProfile = readBuildProfile({
  // Named one by one, so the bundle carries no other build setting.
  MODE: import.meta.env.MODE,
  MAIN_VITE_BETA_API_ORIGIN: import.meta.env.MAIN_VITE_BETA_API_ORIGIN,
  MAIN_VITE_BETA_MAC_SIGNED: import.meta.env.MAIN_VITE_BETA_MAC_SIGNED,
});
