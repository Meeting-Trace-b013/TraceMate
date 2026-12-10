/**
 * Google Meet control labels in English and Arabic (FR-023, ADR 026).
 *
 * Meet changes its markup without notice, so every phrase the extension
 * recognises lives in this one table. A label must match a phrase exactly
 * after normalization, so "Mute all", "Turn off microphone for everyone" or
 * "Mute Sara's microphone" never count as the participant's own toggle.
 * Update the table and the fixtures together when Meet changes, and verify
 * the result on the live English and Arabic interfaces (TEST_STRATEGY.md).
 */

/** The toggle offers to unmute, so the microphone is muted now. */
const offersUnmute = [
  'Turn on microphone',
  'Turn on mic',
  'Unmute microphone',
  'Unmute mic',
  'Unmute my microphone',
  'Unmute my audio',
  'Unmute',
  'تشغيل الميكروفون',
  'تفعيل الميكروفون',
  'إلغاء كتم الميكروفون',
  'إلغاء كتم الصوت',
  'إلغاء كتم صوتي',
  'إلغاء الكتم',
];

/** The toggle offers to mute, so the microphone is unmuted now. */
const offersMute = [
  'Turn off microphone',
  'Turn off mic',
  'Mute microphone',
  'Mute mic',
  'Mute my microphone',
  'Mute my audio',
  'Mute',
  'إيقاف الميكروفون',
  'إيقاف تشغيل الميكروفون',
  'تعطيل الميكروفون',
  'كتم الميكروفون',
  'كتم الصوت',
  'كتم صوتي',
  'كتم',
];

/** A toggle named only "Microphone". Its state must come from an attribute. */
const neutral = ['Microphone', 'Mic', 'الميكروفون', 'ميكروفون'];

/**
 * Phrases that do not say whose microphone they control. They count only on
 * an element that also carries Meet's `data-is-muted` attribute.
 */
const generic = ['Mute', 'Unmute', 'كتم', 'إلغاء الكتم', ...neutral];

/** The participant's own "Leave call" button: present only during a call. */
const leaveCall = [
  'Leave call',
  'Leave the call',
  'Leave meeting',
  'مغادرة المكالمة',
  'مغادرة الاجتماع',
  'الخروج من المكالمة',
  'إنهاء المكالمة',
];

/**
 * Words that mark a host control or another participant's control. A label
 * containing one is ignored even if the rest looks like a self-mute phrase.
 */
const hostMarkers: readonly RegExp[] = [
  /\b(all|everyone|everybody|participants|others|remote)\b/u,
  /'s (microphone|mic|audio)\b/u,
  /(الجميع|للجميع|الكل|للكل|المشاركين|المشاركون)/u,
];

const bidiMarks = /[؜‎‏‪-‮⁦-⁩]/gu;
// After NFKC, the remaining nonspacing marks are diacritics such as Arabic
// harakat. They and tatweel do not change a word's meaning.
const arabicMarks = /[\p{Mn}ـ]/gu;
// Meet appends keyboard hints such as "(ctrl + d)", "(⌘ + d)" or, in
// German, "(Strg + D)".
const shortcutHint =
  /\(\s*(?:ctrl|control|ctl|strg|cmd|command|⌘)\s*\+\s*([a-z])\s*\)/u;

/**
 * Normalizes a label for comparison: Unicode compatibility forms (including
 * Arabic presentation forms), bidi marks, diacritics, alef and teh marbuta
 * variants, apostrophes, case and spacing.
 */
export function normalizeLabel(text: string): string {
  return text
    .normalize('NFKC')
    .replace(bidiMarks, '')
    .replace(arabicMarks, '')
    .replace(/[آأإٱ]/gu, 'ا')
    .replace(/ى/gu, 'ي')
    .replace(/ة/gu, 'ه')
    .replace(/[‘’`´]/gu, "'")
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Splits a normalized label into its phrase and its shortcut key, if any. */
export function splitShortcut(normalized: string): {
  phrase: string;
  key: string | null;
} {
  const match = shortcutHint.exec(normalized);
  const phrase = normalized
    .replace(shortcutHint, ' ')
    .replace(/[.:…]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return { phrase, key: match?.[1] ?? null };
}

const table = (phrases: readonly string[]) =>
  new Set(
    phrases.map((phrase) => splitShortcut(normalizeLabel(phrase)).phrase),
  );

const unmuteSet = table(offersUnmute);
const muteSet = table(offersMute);
const neutralSet = table(neutral);
const genericSet = table(generic);
const leaveSet = table(leaveCall);

export type LabelClass =
  | {
      kind: 'self-microphone';
      /** What pressing it would do. Null for a neutral "Microphone" label. */
      offers: 'mute' | 'unmute' | null;
      /** The label alone identifies the participant's own microphone. */
      specific: boolean;
    }
  | { kind: 'leave-call' }
  | { kind: 'host-or-other' }
  | { kind: 'other' };

/**
 * Classifies a control label. Meet's microphone shortcut (Ctrl or ⌘ + D)
 * identifies the toggle in any interface language. The camera uses E.
 */
export function classifyLabel(label: string): LabelClass {
  const { phrase, key } = splitShortcut(normalizeLabel(label));
  if (phrase.length === 0 && key === null) return { kind: 'other' };
  if (hostMarkers.some((marker) => marker.test(phrase))) {
    return { kind: 'host-or-other' };
  }
  if (leaveSet.has(phrase)) return { kind: 'leave-call' };
  const shortcut = key === 'd';
  const specific = shortcut || !genericSet.has(phrase);
  if (unmuteSet.has(phrase)) {
    return { kind: 'self-microphone', offers: 'unmute', specific };
  }
  if (muteSet.has(phrase)) {
    return { kind: 'self-microphone', offers: 'mute', specific };
  }
  if (neutralSet.has(phrase) || shortcut) {
    return { kind: 'self-microphone', offers: null, specific: shortcut };
  }
  return { kind: 'other' };
}

/** The recognised phrases, for tests and documentation. */
export const meetLabelTable = Object.freeze({
  offersUnmute: Object.freeze([...offersUnmute]),
  offersMute: Object.freeze([...offersMute]),
  neutral: Object.freeze([...neutral]),
  leaveCall: Object.freeze([...leaveCall]),
});
