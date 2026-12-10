import { describe, expect, it } from 'vitest';
import {
  classifyLabel,
  meetLabelTable,
  normalizeLabel,
  splitShortcut,
} from '../src/meet/labels';

describe('Meet label table', () => {
  it.each([
    ['Turn off microphone (ctrl + d)', 'mute'],
    ['Turn on microphone (ctrl + d)', 'unmute'],
    ['Turn off microphone (⌘ + d)', 'mute'],
    ['TURN ON MICROPHONE', 'unmute'],
    ['Unmute my audio', 'unmute'],
    ['إيقاف الميكروفون (ctrl + d)', 'mute'],
    ['تشغيل الميكروفون (ctrl + d)', 'unmute'],
    ['كتم الميكروفون', 'mute'],
    ['إلغاء كتم الميكروفون', 'unmute'],
    ['إلغاء كتم الصوت', 'unmute'],
    ['كتم الصوت', 'mute'],
  ])(
    'reads "%s" as the participant\'s own toggle offering %s',
    (label, offers) => {
      expect(classifyLabel(label)).toMatchObject({
        kind: 'self-microphone',
        offers,
        specific: true,
      });
    },
  );

  it('recognises every phrase in the table in both directions', () => {
    for (const phrase of meetLabelTable.offersUnmute) {
      expect(classifyLabel(phrase)).toMatchObject({ offers: 'unmute' });
    }
    for (const phrase of meetLabelTable.offersMute) {
      expect(classifyLabel(phrase)).toMatchObject({ offers: 'mute' });
    }
    for (const phrase of meetLabelTable.leaveCall) {
      expect(classifyLabel(phrase)).toEqual({ kind: 'leave-call' });
    }
  });

  it('does not let "mute" match inside "unmute" or the reverse', () => {
    expect(classifyLabel('Unmute')).toMatchObject({ offers: 'unmute' });
    expect(classifyLabel('Mute')).toMatchObject({ offers: 'mute' });
    expect(classifyLabel('إلغاء كتم الصوت')).toMatchObject({
      offers: 'unmute',
    });
    expect(classifyLabel('كتم الصوت')).toMatchObject({ offers: 'mute' });
  });

  it('treats generic phrases as not specific unless the shortcut names the microphone', () => {
    expect(classifyLabel('Mute')).toMatchObject({ specific: false });
    expect(classifyLabel('Microphone')).toMatchObject({
      offers: null,
      specific: false,
    });
    expect(classifyLabel('Mute (ctrl + d)')).toMatchObject({ specific: true });
  });

  it('identifies the toggle by its Ctrl + D hint in an unlisted language', () => {
    expect(classifyLabel('Mikrofon ausschalten (Strg + D)')).toEqual({
      kind: 'self-microphone',
      offers: null,
      specific: true,
    });
    expect(classifyLabel('Désactiver le micro (ctrl + d)')).toMatchObject({
      kind: 'self-microphone',
      offers: null,
    });
  });

  it.each([
    'Mute all',
    'Mute everyone',
    'Turn off microphone for everyone',
    "Mute Sara's microphone",
    'Mute Sara’s microphone',
    'Remote mute',
    'كتم صوت الجميع',
    'إيقاف الميكروفون للجميع',
    'كتم صوت كل المشاركين',
  ])('ignores the host or other-participant control "%s"', (label) => {
    expect(classifyLabel(label)).toEqual({ kind: 'host-or-other' });
  });

  it.each([
    'Turn off camera (ctrl + e)',
    'Turn on camera',
    'إيقاف الكاميرا (ctrl + e)',
    'Present now',
    'Mute Sara',
    'كتم صوت سارة',
    'Microphone settings',
    '',
  ])('treats "%s" as some other control', (label) => {
    expect(classifyLabel(label)).toEqual({ kind: 'other' });
  });

  it('normalizes Arabic presentation forms, diacritics, tatweel and bidi marks', () => {
    // Presentation forms as a PDF or older renderer may produce them.
    expect(normalizeLabel('ﺇﻟﻐﺎء ﻛﺘﻢ اﻟﺼﻮت')).toBe(
      normalizeLabel('إلغاء كتم الصوت'),
    );
    expect(classifyLabel('‏إِيقَاف الميكروفون‏')).toMatchObject({
      offers: 'mute',
    });
    expect(classifyLabel('تشغيـــل الميكروفون')).toMatchObject({
      offers: 'unmute',
    });
    expect(classifyLabel('مغادرة المكالمه')).toEqual({ kind: 'leave-call' });
  });

  it('splits a keyboard hint at either end of the label', () => {
    expect(
      splitShortcut(normalizeLabel('Turn off microphone (CTRL+D)')),
    ).toEqual({
      phrase: 'turn off microphone',
      key: 'd',
    });
    expect(
      splitShortcut(normalizeLabel('(ctrl + d) إيقاف الميكروفون')),
    ).toEqual({
      phrase: normalizeLabel('إيقاف الميكروفون'),
      key: 'd',
    });
    expect(splitShortcut('present now')).toEqual({
      phrase: 'present now',
      key: null,
    });
  });
});
