import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type RefCallback,
} from 'react';
import type { Condition, Moment } from './machine';

/**
 * The one-way link from the app to BLIP. Views report state they already
 * hold, and nothing ever comes back, so BLIP cannot change the app. Without
 * a companion around them, the hooks below do nothing.
 */
export interface CompanionLink {
  /** Holds a condition until the returned function runs. */
  hold(condition: Condition): () => void;
  announce(moment: Moment): void;
  /** Lets BLIP sit on, walk along or point at an element. */
  register(name: string, element: HTMLElement): () => void;
}

export interface CompanionListener {
  condition(condition: Condition, active: boolean): void;
  moment(moment: Moment): void;
}

export interface CompanionHub extends CompanionLink {
  /** Tells the listener what holds now, then every change. */
  listen(listener: CompanionListener): () => void;
  anchor(name: string): HTMLElement | null;
  anchorNames(): string[];
}

export function createCompanionHub(): CompanionHub {
  const held = new Map<Condition, number>();
  const anchors = new Map<string, HTMLElement[]>();
  const listeners = new Set<CompanionListener>();

  function count(condition: Condition, change: 1 | -1): void {
    const before = held.get(condition) ?? 0;
    const after = before + change;
    held.set(condition, after);
    if (before > 0 === after > 0) return;
    for (const listener of listeners) listener.condition(condition, after > 0);
  }

  return {
    hold(condition) {
      count(condition, 1);
      let holding = true;
      return () => {
        if (!holding) return;
        holding = false;
        count(condition, -1);
      };
    },
    announce(moment) {
      for (const listener of listeners) listener.moment(moment);
    },
    register(name, element) {
      anchors.set(name, [...(anchors.get(name) ?? []), element]);
      return () => {
        const rest = (anchors.get(name) ?? []).filter((one) => one !== element);
        if (rest.length) anchors.set(name, rest);
        else anchors.delete(name);
      };
    },
    listen(listener) {
      listeners.add(listener);
      for (const [condition, holders] of held)
        if (holders > 0) listener.condition(condition, true);
      return () => listeners.delete(listener);
    },
    anchor: (name) => anchors.get(name)?.at(-1) ?? null,
    anchorNames: () => [...anchors.keys()],
  };
}

const unlinked: CompanionLink = {
  hold: () => () => undefined,
  announce: () => undefined,
  register: () => () => undefined,
};

export const CompanionContext = createContext<CompanionLink>(unlinked);

/** Reports something that is true for as long as `active` is. */
export function useCompanionCondition(
  condition: Condition,
  active: boolean,
): void {
  const link = useContext(CompanionContext);
  useEffect(
    () => (active ? link.hold(condition) : undefined),
    [link, condition, active],
  );
}

/** Returns a function that tells BLIP about something that just happened. */
export function useCompanionMoments(): (moment: Moment) => void {
  return useContext(CompanionContext).announce;
}

/**
 * Tells BLIP when a value the view already shows changes in a way that
 * matters. The first value is where the view started, not news.
 */
export function useCompanionChange<T>(
  value: T,
  momentFor: (before: T, after: T) => Moment | null,
): void {
  const { announce } = useContext(CompanionContext);
  const previous = useRef(value);
  const latest = useRef(momentFor);
  latest.current = momentFor;
  useEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (Object.is(before, value)) return;
    const moment = latest.current(before, value);
    if (moment) announce(moment);
  }, [value, announce]);
}

/** Announces every page that opens, except the one BLIP woke up on. */
export function useCompanionPage(key: string, page: string): void {
  const { announce } = useContext(CompanionContext);
  const previous = useRef(key);
  useEffect(() => {
    if (previous.current === key) return;
    previous.current = key;
    announce({ type: 'page-opened', page });
  }, [key, page, announce]);
}

/** For lists: the same name always gives the same ref, so rows stay put. */
export function useCompanionAnchors(): (
  name: string,
) => RefCallback<HTMLElement> {
  const link = useContext(CompanionContext);
  return useMemo(() => {
    const refs = new Map<string, RefCallback<HTMLElement>>();
    return (name) => {
      let ref = refs.get(name);
      if (!ref) {
        ref = (element) => (element ? link.register(name, element) : undefined);
        refs.set(name, ref);
      }
      return ref;
    };
  }, [link]);
}

/** A ref that offers an element to BLIP under `name`. */
export function useCompanionAnchor(
  name: string | null,
): RefCallback<HTMLElement> {
  const link = useContext(CompanionContext);
  return useCallback(
    (element: HTMLElement | null) =>
      element && name ? link.register(name, element) : undefined,
    [link, name],
  );
}
