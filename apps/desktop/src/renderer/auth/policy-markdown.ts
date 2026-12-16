/**
 * A reader for the small part of Markdown the legal texts use (ADR 037):
 * `##` headings, paragraphs, bullet and numbered lists, tables, **bold** and
 * links. It builds data, never HTML, so a text can carry no markup or script.
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'link'; text: string; target: string };

export type Block =
  | { kind: 'heading'; inlines: Inline[] }
  | { kind: 'paragraph'; inlines: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][] };

const token = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/gu;

export function parseInline(text: string): Inline[] {
  const result: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(token)) {
    const index = match.index ?? 0;
    if (index > last)
      result.push({ kind: 'text', text: text.slice(last, index) });
    if (match[1] !== undefined) result.push({ kind: 'bold', text: match[1] });
    else
      result.push({
        kind: 'link',
        text: match[2] ?? '',
        target: match[3] ?? '',
      });
    last = index + match[0].length;
  }
  if (last < text.length) result.push({ kind: 'text', text: text.slice(last) });
  return result;
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .map((cell) => cell.trim());
}

const separator = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/u;

export function parsePolicy(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length)
      blocks.push({
        kind: 'paragraph',
        inlines: parseInline(paragraph.join(' ')),
      });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/u.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', inlines: parseInline(heading[1] ?? '') });
      continue;
    }
    if (
      line.trimStart().startsWith('|') &&
      separator.test((lines[i + 1] ?? '').trim())
    ) {
      flush();
      const header = cells(line).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').trimStart().startsWith('|')) {
        rows.push(cells(lines[i] ?? '').map(parseInline));
        i += 1;
      }
      i -= 1;
      blocks.push({ kind: 'table', header, rows });
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/u.exec(line);
    const numbered = /^\s*\d+\.\s+(.*)$/u.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered);
      const items: Inline[][] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const item = (
          ordered ? /^\s*\d+\.\s+(.*)$/u : /^\s*[-*]\s+(.*)$/u
        ).exec(current);
        if (!item) break;
        items.push(parseInline(item[1] ?? ''));
        i += 1;
      }
      i -= 1;
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}
