import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
  new URL('../src/renderer/index.html', import.meta.url),
  'utf8',
);

function policy(): Map<string, string> {
  const content =
    /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)?.[1];
  if (!content) throw new Error('The renderer page has no content policy.');
  return new Map(
    content.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );
}

describe('renderer content policy', () => {
  it('loads the bundled font from the app itself and still opens no connection (FE-08)', () => {
    const directives = policy();
    expect(directives.get('default-src')).toBe("'none'");
    expect(directives.get('font-src')).toBe("'self'");
    expect(directives.get('script-src')).toBe("'self'");
    expect(directives.get('style-src')).toBe("'self'");
    expect(directives.get('connect-src')).toBe("'none'");
    expect(directives.get('form-action')).toBe("'none'");
  });
});
