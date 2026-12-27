import { useSyncExternalStore } from 'react';
import type { PreferenceStorage } from '../audio/preference';
import type { Spot } from './placement';

/** This computer's choices for BLIP. Nothing here leaves the device. */
export interface CompanionPreferences {
  enabled: boolean;
  /** BLIP may start small playful things by itself. */
  spontaneous: boolean;
  games: boolean;
  /** Where the person put BLIP. Null is the default corner. */
  spot: Spot | null;
}

export const companionPreferenceKey = 'tracemate.companion';

export const defaultCompanionPreferences: CompanionPreferences = {
  enabled: true,
  spontaneous: true,
  games: true,
  spot: null,
};

function readSpot(value: unknown): Spot | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  const share = (part: unknown): part is number =>
    typeof part === 'number' && part >= 0 && part <= 1;
  return share(x) && share(y) ? { x, y } : null;
}

/** Reads stored text. Anything unexpected falls back, field by field. */
export function parseCompanionPreferences(
  text: string | null,
): CompanionPreferences {
  let value: unknown = null;
  try {
    value = text === null ? null : JSON.parse(text);
  } catch {
    // Damaged text counts as no choice.
  }
  if (typeof value !== 'object' || value === null)
    return defaultCompanionPreferences;
  const stored = value as Record<string, unknown>;
  const flag = (name: 'enabled' | 'spontaneous' | 'games') => {
    const found = stored[name];
    return typeof found === 'boolean'
      ? found
      : defaultCompanionPreferences[name];
  };
  return {
    enabled: flag('enabled'),
    spontaneous: flag('spontaneous'),
    games: flag('games'),
    spot: readSpot(stored.spot),
  };
}

export interface CompanionPreferenceStore {
  get(): CompanionPreferences;
  set(change: Partial<CompanionPreferences>): void;
  subscribe(listener: () => void): () => void;
}

export function createPreferenceStore(
  storage: () => PreferenceStorage,
): CompanionPreferenceStore {
  const listeners = new Set<() => void>();
  let current: CompanionPreferences | null = null;

  function get(): CompanionPreferences {
    if (current) return current;
    let text: string | null = null;
    try {
      text = storage().getItem(companionPreferenceKey);
    } catch {
      // Without storage the choices last until the app closes.
    }
    current = parseCompanionPreferences(text);
    return current;
  }

  return {
    get,
    set(change) {
      current = { ...get(), ...change };
      try {
        storage().setItem(companionPreferenceKey, JSON.stringify(current));
      } catch {
        // Remembering is a convenience. The choice still applies now.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const companionPreferences = createPreferenceStore(
  () => window.localStorage,
);

export function useCompanionPreferences(
  store: CompanionPreferenceStore = companionPreferences,
): CompanionPreferences {
  return useSyncExternalStore(store.subscribe, store.get);
}
