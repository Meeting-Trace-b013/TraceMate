// @vitest-environment happy-dom

import type { Meeting, MeetingParticipant } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConsentChoice,
  consentSummary,
  type ConsentChoiceProps,
} from '../src/renderer/components/ConsentChoice';

const notice = {
  version: '2026-12-05',
  text: 'TraceMate records only your own microphone if you agree.\n\nSecond paragraph.',
};

describe('ConsentChoice', () => {
  let container: HTMLDivElement;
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

  async function render(overrides: Partial<ConsentChoiceProps> = {}) {
    const props: ConsentChoiceProps = {
      notice,
      busy: null,
      onAgree: vi.fn(),
      onDecline: vi.fn(),
      ...overrides,
    };
    await act(() => root.render(<ConsentChoice {...props} />));
    const decision = (value: string) =>
      container.querySelector<HTMLButtonElement>(
        `button[data-decision="${value}"]`,
      )!;
    return { props, agree: decision('granted'), decline: decision('declined') };
  }

  it('shows the exact versioned notice in a keyboard-scrollable region', async () => {
    await render();
    const region = container.querySelector<HTMLElement>(
      '[role="region"][aria-label="Recording notice text"]',
    )!;
    expect(region.textContent).toBe(notice.text);
    expect(region.tabIndex).toBe(0);
    expect(region.getAttribute('dir')).toBe('auto');
    expect(container.querySelector('figcaption')?.textContent).toBe(
      'Recording notice · version 2026-12-05',
    );
  });

  it('offers two equal, unselected decisions that are not about joining', async () => {
    const { agree, decline } = await render();
    expect(agree.textContent).toBe('Agree to recording');
    expect(decline.textContent).toBe('Decline recording');
    expect(agree.dataset.variant).toBe(decline.dataset.variant);
    expect(agree.dataset.variant).not.toBe('primary');
    for (const button of [agree, decline]) {
      expect(button.disabled).toBe(false);
      expect(button.hasAttribute('autofocus')).toBe(false);
    }
    expect(container.textContent).not.toMatch(/join/iu);
    expect(container.querySelector('input')).toBeNull();
  });

  it('calls only the decision the member presses', async () => {
    const { props, agree, decline } = await render();
    await act(() => agree.click());
    expect(props.onAgree).toHaveBeenCalledTimes(1);
    expect(props.onDecline).not.toHaveBeenCalled();
    await act(() => decline.click());
    expect(props.onDecline).toHaveBeenCalledTimes(1);
  });

  it.each(['granted', 'declined'] as const)(
    'locks the other decision while %s is being saved',
    async (busy) => {
      const { agree, decline } = await render({ busy });
      const [sending, other] =
        busy === 'granted' ? [agree, decline] : [decline, agree];
      expect(sending.textContent).toContain('Saving…');
      expect(sending.getAttribute('aria-busy')).toBe('true');
      expect(other.disabled).toBe(true);
    },
  );
});

describe('consentSummary', () => {
  const summary = (
    state: MeetingParticipant['consentState'],
    status: Meeting['status'],
  ) => consentSummary(state, status);

  it('never points an ended meeting at the microphone step (FE-03 #57 regression)', () => {
    const text = summary('granted', 'ended');
    expect(text).toBe(
      'You agreed to recording. The meeting has ended, so your microphone is off.',
    );
    expect(text).not.toMatch(/enable|below|when you are ready/iu);
  });

  it('says agreeing alone does not start recording while live', () => {
    expect(summary('granted', 'in_progress')).toContain(
      'only after you enable it in Local recording',
    );
  });

  it.each([
    ['declined', 'in_progress', 'You declined recording.'],
    ['withdrawn', 'in_progress', 'You remain joined.'],
    ['pending', 'in_progress', 'still pending'],
    ['pending', 'ended', 'Nothing was recorded.'],
  ] as const)('describes %s in a %s meeting', (state, status, expected) => {
    expect(summary(state, status)).toContain(expected);
  });
});
