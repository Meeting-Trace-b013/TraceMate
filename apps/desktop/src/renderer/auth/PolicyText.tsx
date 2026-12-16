import { Fragment, type ReactNode } from 'react';
import { parsePolicy, type Block, type Inline } from './policy-markdown';

/** A document the reader can open from another document's link. */
export type PolicyTarget = 'terms' | 'privacy' | 'recording';

const targets: Record<string, PolicyTarget> = {
  'terms-of-service.md': 'terms',
  'privacy-policy.md': 'privacy',
  'recording-consent.md': 'recording',
};

function inline(
  parts: Inline[],
  onOpen: ((target: PolicyTarget) => void) | undefined,
): ReactNode {
  return parts.map((part, index) => {
    if (part.kind === 'bold') return <strong key={index}>{part.text}</strong>;
    if (part.kind === 'link') {
      const target = targets[part.target];
      // A link to another document opens it here. Any other link is plain text.
      if (target && onOpen)
        return (
          <button
            key={index}
            type="button"
            className="auth-link"
            onClick={() => onOpen(target)}
          >
            {part.text}
          </button>
        );
      return <Fragment key={index}>{part.text}</Fragment>;
    }
    return <Fragment key={index}>{part.text}</Fragment>;
  });
}

function block(
  item: Block,
  index: number,
  onOpen: ((target: PolicyTarget) => void) | undefined,
): ReactNode {
  switch (item.kind) {
    case 'heading':
      return <h3 key={index}>{inline(item.inlines, onOpen)}</h3>;
    case 'paragraph':
      return <p key={index}>{inline(item.inlines, onOpen)}</p>;
    case 'list': {
      const Tag = item.ordered ? 'ol' : 'ul';
      return (
        <Tag key={index}>
          {item.items.map((entry, position) => (
            <li key={position}>{inline(entry, onOpen)}</li>
          ))}
        </Tag>
      );
    }
    case 'table':
      return (
        <div
          key={index}
          className="policy-table"
          role="region"
          aria-label="Table"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {item.header.map((cell, position) => (
                  <th key={position} scope="col">
                    {inline(cell, onOpen)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {item.rows.map((row, position) => (
                <tr key={position}>
                  {row.map((cell, column) => (
                    <td key={column}>{inline(cell, onOpen)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** The exact approved text, as headings, paragraphs, lists and tables. */
export function PolicyText({
  text,
  onOpen,
}: {
  text: string;
  onOpen?: (target: PolicyTarget) => void;
}) {
  return (
    <div className="policy-text">
      {parsePolicy(text).map((item, index) => block(item, index, onOpen))}
    </div>
  );
}
