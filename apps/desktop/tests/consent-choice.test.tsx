import type { ConferenceApp } from '@tracemate/contracts';
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ConsentChoice,
  JoinOutcome,
  type ConsentChoiceProps,
} from '../src/renderer/components/ConsentChoice';
import { participant } from './fakes/api';

type Props = Record<string, unknown> & { children?: ReactNode };

const notice = {
  version: '2026-12-05',
  text: 'TraceMate records only your own microphone if you agree.',
};

function props(
  overrides: Partial<ConsentChoiceProps> = {},
): ConsentChoiceProps {
  return {
    notice,
    conferenceApp: null,
    busy: false,
    onConferenceAppChange: vi.fn(),
    onAgree: vi.fn(),
    onDecline: vi.fn(),
    ...overrides,
  };
}

/**
 * ConsentChoice has no hooks and renders only host elements, so calling it
 * yields the complete element tree. The test finds controls in that tree and
 * calls their handlers the way a click would.
 */
function elements(node: ReactNode): ReactElement<Props>[] {
  const found: ReactElement<Props>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<Props>(child)) return;
    found.push(child);
    found.push(...elements(child.props.children));
  });
  return found;
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!isValidElement<Props>(node)) {
    return Array.isArray(node) ? node.map(textOf).join('') : '';
  }
  return textOf(node.props.children);
}

function render(choice: ConsentChoiceProps) {
  const tree = elements(ConsentChoice(choice));
  const button = (decision: string) => {
    const match = tree.find(
      (element) =>
        element.type === 'button' &&
        element.props['data-decision'] === decision,
    );
    if (!match) throw new Error(`No ${decision} button`);
    return match;
  };
  const radios = tree.filter(
    (element) => element.type === 'input' && element.props.type === 'radio',
  );
  return {
    agree: button('granted'),
    decline: button('declined'),
    radios,
    fieldset: tree.find((element) => element.type === 'fieldset'),
  };
}

const click = (element: ReactElement<Props>) =>
  (element.props.onClick as () => void)();

describe('ConsentChoice', () => {
  it('shows the exact notice text and version with nothing chosen in advance', () => {
    const markup = renderToStaticMarkup(<ConsentChoice {...props()} />);
    expect(markup).toContain(notice.text);
    expect(markup).toContain('Notice version 2026-12-05');
    expect(markup).not.toContain('checked');

    const view = render(props());
    expect(view.radios.map((radio) => radio.props.value)).toEqual([
      'teams',
      'zoom',
      'google_meet',
      'discord',
      'other',
    ]);
    expect(view.agree.props.disabled).toBe(true);
    expect(view.decline.props.disabled).toBe(true);
  });

  it('reports the meeting app the member picks', () => {
    const onConferenceAppChange = vi.fn<(app: ConferenceApp) => void>();
    const view = render(props({ onConferenceAppChange }));
    (view.radios[3]?.props.onChange as () => void)();
    expect(onConferenceAppChange).toHaveBeenCalledWith('discord');
  });

  it('agrees only when the member presses Agree', () => {
    const choice = props({ conferenceApp: 'teams' });
    const view = render(choice);
    expect(view.agree.props.disabled).toBe(false);
    expect(textOf(view.agree)).toBe('Agree and join');

    click(view.agree);
    expect(choice.onAgree).toHaveBeenCalledTimes(1);
    expect(choice.onDecline).not.toHaveBeenCalled();
  });

  it('declines and still joins without recording', () => {
    const choice = props({ conferenceApp: 'other' });
    const view = render(choice);
    expect(textOf(view.decline)).toBe('Decline and join without recording');

    click(view.decline);
    expect(choice.onDecline).toHaveBeenCalledTimes(1);
    expect(choice.onAgree).not.toHaveBeenCalled();
  });

  it('locks both choices while a decision is being sent', () => {
    const view = render(props({ conferenceApp: 'zoom', busy: true }));
    expect(view.agree.props.disabled).toBe(true);
    expect(view.decline.props.disabled).toBe(true);
    expect(view.fieldset?.props.disabled).toBe(true);
  });

  it('gives both keyboard-reachable decisions the same button treatment', () => {
    const choice = props({ conferenceApp: 'zoom' });
    const { agree, decline } = render(choice);
    expect(agree.props.className).toBe(decline.props.className);
    expect(agree.props.className).not.toBe('primary');
    for (const button of [agree, decline]) {
      expect(button.props.disabled).toBe(false);
      expect(button.props.tabIndex).toBeUndefined();
      expect(button.props.autoFocus).toBeUndefined();
    }
  });
});

describe('JoinOutcome', () => {
  it('confirms a decline means no recording', () => {
    const markup = renderToStaticMarkup(
      <JoinOutcome participant={participant({ consentState: 'declined' })} />,
    );
    expect(markup).toContain('You joined without recording.');
    expect(markup).toContain('data-consent="declined"');
  });

  it('says that agreeing does not start recording by itself', () => {
    const markup = renderToStaticMarkup(
      <JoinOutcome participant={participant({ consentState: 'granted' })} />,
    );
    expect(markup).toContain('Enable your microphone below when you are ready');
  });
});
