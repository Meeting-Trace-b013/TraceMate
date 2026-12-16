// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PolicyText } from '../src/renderer/auth/PolicyText';

describe('PolicyText', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  it('renders text as elements and never as HTML', async () => {
    await act(() =>
      root.render(
        <PolicyText
          text={'## Title\n\n<b onclick="x()">raw</b> and **bold**'}
        />,
      ),
    );
    expect(container.querySelector('h3')?.textContent).toBe('Title');
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('<b onclick="x()">raw</b>');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });

  it('opens a linked policy in the reader and shows any other link as plain text', async () => {
    const open = vi.fn();
    await act(() =>
      root.render(
        <PolicyText
          text="Read [the policy](privacy-policy.md) or [the web](https://example.test)."
          onOpen={open}
        />,
      ),
    );
    const links = container.querySelectorAll('button');
    expect(links).toHaveLength(1);
    await act(() => links[0]?.click());
    expect(open).toHaveBeenCalledWith('privacy');
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('the web');
  });

  it('makes a wide table scrollable and reachable from the keyboard', async () => {
    await act(() =>
      root.render(<PolicyText text={'| A | B |\n| --- | --- |\n| 1 | 2 |'} />),
    );
    const wrapper = container.querySelector('.policy-table');
    expect(wrapper?.getAttribute('tabindex')).toBe('0');
    expect(container.querySelectorAll('th[scope="col"]')).toHaveLength(2);
  });
});
