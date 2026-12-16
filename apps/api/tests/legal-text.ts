import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The text of each legal document as the API stores it, taken from the
 * approved Markdown in docs/legal (ADR 037, FEAT-01). Migration 0014 seeds the
 * same words. The two must stay equal: a change to the wording is a new
 * version with a new migration, never an edit of an applied one.
 */
function readLegal(file: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../../docs/legal/${file}`, import.meta.url)),
    'utf8',
  ).replace(/\r\n/gu, '\n');
}

/** From the first numbered section to the end of the file. */
function fromFirstSection(markdown: string): string {
  const start = markdown.search(/^## /mu);
  if (start < 0) throw new Error('The document has no section heading.');
  return markdown.slice(start).trim();
}

/** The notice the person reads, without the tick boxes that follow it. */
function consentNotice(markdown: string): string {
  const start = markdown.indexOf('**Recording and AI processing**');
  const end = markdown.search(/^☐/mu);
  if (start < 0 || end < start)
    throw new Error('The consent text has no notice or no tick boxes.');
  return markdown.slice(start, end).trim();
}

export function legalTexts() {
  return {
    terms: fromFirstSection(readLegal('terms-of-service.md')),
    privacy: fromFirstSection(readLegal('privacy-policy.md')),
    recording: consentNotice(readLegal('recording-consent.md')),
  };
}
