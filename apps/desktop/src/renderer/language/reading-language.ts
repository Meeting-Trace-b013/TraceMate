import type {
  ItemTitles,
  ProjectAiSettings,
  SummaryLanguageTag,
} from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';

export interface ReadingLanguage {
  /** Null shows each title as the meeting gave it. */
  language: SummaryLanguageTag | null;
  saving: SummaryLanguageTag | null;
  error: string | null;
  change: (language: SummaryLanguageTag) => void;
}

/** The project's fixed summary language, or null for the meeting's own (FR-018). */
function projectLanguage(
  setting: ProjectAiSettings['summaryLanguage'],
): SummaryLanguageTag | null {
  if (setting === 'arabic') return 'ar';
  if (setting === 'english') return 'en';
  return null;
}

/**
 * The language this account reads titles in (ADR 041): the choice it saved,
 * else the project's setting. It is the same choice as the summary's.
 */
export function useReadingLanguage(
  controller: AuthController,
  setting: ProjectAiSettings['summaryLanguage'],
): ReadingLanguage {
  const [chosen, setChosen] = useState<SummaryLanguageTag | null>(null);
  const [saving, setSaving] = useState<SummaryLanguageTag | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const sending = useRef(false);
  /** A choice made here is newer than the first read's answer. */
  const touched = useRef(false);

  useEffect(() => {
    mounted.current = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.getReadingLanguage(),
    ).then((result) => {
      // Without an answer the titles stay in the project's language.
      if (mounted.current && result.ok && !touched.current)
        setChosen(result.value.language);
    });
    return () => {
      mounted.current = false;
    };
  }, [controller]);

  const change = useCallback(
    (language: SummaryLanguageTag) => {
      if (sending.current) return;
      sending.current = true;
      touched.current = true;
      setSaving(language);
      setError(null);
      void runProjectRequest(controller, (bridge) =>
        bridge.setReadingLanguage(language),
      ).then((result) => {
        sending.current = false;
        if (!mounted.current) return;
        setSaving(null);
        if (result.ok) setChosen(result.value.language);
        else setError(result.error.message);
      });
    },
    [controller],
  );

  return {
    language: chosen ?? projectLanguage(setting),
    saving,
    error,
    change,
  };
}

/** The same item or task with its title in the reader's language. */
export function inLanguage<
  T extends { title: string; titles?: ItemTitles | null },
>(value: T, language: SummaryLanguageTag | null): T {
  const title = language && value.titles?.[language];
  return title && title !== value.title ? { ...value, title } : value;
}
