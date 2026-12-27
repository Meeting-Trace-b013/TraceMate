import type { SummaryLanguageTag } from '@tracemate/contracts';

export type TextDirection = 'ltr' | 'rtl';

/** The layout of text whose language is known, such as a summary. */
export function languageDirection(language: SummaryLanguageTag): TextDirection {
  return language === 'ar' ? 'rtl' : 'ltr';
}

/**
 * The layout of one title or transcript line. Any Arabic letter makes it
 * right to left: the team's Arabic keeps English words and often starts with
 * one, and `dir="auto"` looks only at the first letter, so it would put the
 * words of "Menu screen يخلص يوم الخميس" in the wrong order.
 */
export function textDirection(text: string): TextDirection {
  return /\p{Script=Arabic}/u.test(text) ? 'rtl' : 'ltr';
}
