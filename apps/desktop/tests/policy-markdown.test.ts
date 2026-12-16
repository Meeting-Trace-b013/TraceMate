import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseInline, parsePolicy } from '../src/renderer/auth/policy-markdown';

describe('policy Markdown reader (ADR 037)', () => {
  it('reads headings, paragraphs and bold text', () => {
    expect(
      parsePolicy('## Who we are\n\nWe are **a team**.\nStill one paragraph.'),
    ).toEqual([
      { kind: 'heading', inlines: [{ kind: 'text', text: 'Who we are' }] },
      {
        kind: 'paragraph',
        inlines: [
          { kind: 'text', text: 'We are ' },
          { kind: 'bold', text: 'a team' },
          { kind: 'text', text: '. Still one paragraph.' },
        ],
      },
    ]);
  });

  it('reads bullet and numbered lists', () => {
    const [bullets, numbers] = parsePolicy(
      '- one\n- two\n\n1. first\n2. second',
    );
    expect(bullets).toMatchObject({ kind: 'list', ordered: false });
    expect(bullets?.kind === 'list' && bullets.items).toHaveLength(2);
    expect(numbers).toMatchObject({ kind: 'list', ordered: true });
    expect(numbers?.kind === 'list' && numbers.items).toHaveLength(2);
  });

  it('reads a table with a header row', () => {
    const [table] = parsePolicy(
      '| Data | Kept |\n| --- | --- |\n| Audio | 90 days |\n| Text | Until deleted |',
    );
    expect(table?.kind).toBe('table');
    if (table?.kind !== 'table') return;
    expect(table.header.map((cell) => cell[0])).toEqual([
      { kind: 'text', text: 'Data' },
      { kind: 'text', text: 'Kept' },
    ]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[1]?.[1]?.[0]).toEqual({
      kind: 'text',
      text: 'Until deleted',
    });
  });

  it('keeps links as data and square brackets without a target as plain text', () => {
    expect(
      parseInline(
        'See [Privacy Policy](privacy-policy.md) or [OPERATOR NAME].',
      ),
    ).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'link', text: 'Privacy Policy', target: 'privacy-policy.md' },
      { kind: 'text', text: ' or [OPERATOR NAME].' },
    ]);
  });

  it('never produces markup: HTML in a text stays text', () => {
    const blocks = parsePolicy(
      '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>',
    );
    expect(blocks).toEqual([
      {
        kind: 'paragraph',
        inlines: [{ kind: 'text', text: '<script>alert(1)</script>' }],
      },
      {
        kind: 'paragraph',
        inlines: [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }],
      },
    ]);
  });

  it('copes with Windows line endings and an empty text', () => {
    expect(parsePolicy('## A\r\n\r\ntext')).toHaveLength(2);
    expect(parsePolicy('')).toEqual([]);
  });
});

describe('the approved legal texts', () => {
  const read = (file: string) =>
    readFileSync(
      fileURLToPath(new URL(`../../../docs/legal/${file}`, import.meta.url)),
      'utf8',
    ).replace(/\r\n/gu, '\n');

  // The same slices the API seeds (apps/api/tests/legal-text.ts).
  const texts = {
    terms: read('terms-of-service.md'),
    privacy: read('privacy-policy.md'),
    recording: read('recording-consent.md'),
  };
  const slice = {
    terms: texts.terms.slice(texts.terms.search(/^## /mu)),
    privacy: texts.privacy.slice(texts.privacy.search(/^## /mu)),
    recording: texts.recording.slice(
      texts.recording.indexOf('**Recording and AI processing**'),
      texts.recording.search(/^☐/mu),
    ),
  };

  for (const [name, text] of Object.entries(slice)) {
    it(`leaves no Markdown marks unread in the ${name} text`, () => {
      const shown = JSON.stringify(parsePolicy(text));
      expect(parsePolicy(text).length).toBeGreaterThan(0);
      // Bold marks, link syntax and table rules are all consumed.
      expect(shown).not.toContain('**');
      expect(shown).not.toContain('](');
      expect(shown).not.toMatch(/\| ?-{3}/u);
      expect(shown).not.toContain('"text":"|');
    });
  }
});
