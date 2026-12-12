// @vitest-environment happy-dom

import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorState,
  FormField,
  IconButton,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusIndicator,
  Tooltip,
} from '../src/renderer/ui';
import { DesignSystemShowcase } from '../src/renderer/showcase/DesignSystemShowcase';

describe('desktop design system', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  async function render(children: ReactNode) {
    await act(() => root.render(children));
  }

  function element<T extends Element>(selector: string): T {
    const found = host.querySelector<T>(selector);
    if (!found) throw new Error(`Missing ${selector}`);
    return found;
  }

  it('blocks a busy submit without removing its focus or accessible name', async () => {
    const activate = vi.fn();
    const submit = vi.fn();
    const fixture = (loading: boolean) => (
      <form onSubmit={submit}>
        <Button type="submit" onClick={activate} loading={loading}>
          Save changes
        </Button>
        <IconButton icon="refresh" label="Refresh meeting status" disabled />
      </form>
    );
    await render(fixture(false));
    const button = element<HTMLButtonElement>('button[type=submit]');
    button.focus();
    await render(fixture(true));
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe('Save changes');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(
      button.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      ),
    ).toBe(false);
    expect(activate).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(element('button[aria-label]').getAttribute('aria-label')).toBe(
      'Refresh meeting status',
    );
    expect(element<HTMLButtonElement>('button[aria-label]').disabled).toBe(
      true,
    );
    expect(element('svg').getAttribute('aria-hidden')).toBe('true');

    await render(fixture(false));
    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    expect(activate).toHaveBeenCalledOnce();
    expect(button.hasAttribute('aria-busy')).toBe(false);
  });

  it('associates labels, help and errors without taking over native form inputs', async () => {
    await render(
      <form>
        <FormField
          id="meeting-name"
          label="Meeting title"
          description="Use the agenda title."
          error="Enter a meeting title."
          required
        >
          {(control) => (
            <Input {...control} name="name" defaultValue="Fieldwork" />
          )}
        </FormField>
        <FormField label="Conferencing app">
          {(control) => (
            <Select {...control} name="app" defaultValue="zoom">
              <option value="zoom">Zoom</option>
            </Select>
          )}
        </FormField>
        <Checkbox name="ended" defaultChecked>
          Show ended meetings
        </Checkbox>
      </form>,
    );
    const input = element<HTMLInputElement>('input[name=name]');
    const select = element<HTMLSelectElement>('select');
    expect(input.labels?.[0]?.textContent).toBe('Meeting title');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(
      'meeting-name-description meeting-name-error',
    );
    expect(element('#meeting-name-error').textContent).toBe(
      'Enter a meeting title.',
    );
    expect(input.required).toBe(true);
    expect(input.dir).toBe('auto');
    expect(select.labels?.[0]?.textContent).toBe('Conferencing app');
    const formData = new FormData(element<HTMLFormElement>('form'));
    expect(formData.get('app')).toBe('zoom');
    expect(formData.get('ended')).toBe('on');
    expect(
      element<HTMLInputElement>('input[type=checkbox]').labels?.[0]
        ?.textContent,
    ).toBe('Show ended meetings');
  });

  it('keeps status meaning in text and only announces designated feedback', async () => {
    await render(
      <>
        <PageHeader title="مراجعة الفريق" />
        <Badge>Leader</Badge>
        <StatusIndicator tone="recording">Recording</StatusIndicator>
        <StatusIndicator tone="warning" announce>
          Paused
        </StatusIndicator>
        <LoadingState title="Loading meetings…" />
        <ErrorState
          title="Meeting status unavailable"
          action={<Button>Retry</Button>}
        />
        <EmptyState title="No meetings yet" />
      </>,
    );
    expect(element('h1 bdi').getAttribute('dir')).toBe('auto');
    expect(element('.tm-badge').textContent).toBe('Leader');
    expect(element('[data-tone=recording]').getAttribute('role')).toBeNull();
    expect(element('[data-tone=recording]').textContent).toBe('Recording');
    expect(
      [...host.querySelectorAll('[role=status]')].map(
        (node) => node.textContent,
      ),
    ).toEqual(['Paused', 'Loading meetings…']);
    expect(element('[role=alert]').textContent).toBe(
      'Meeting status unavailable',
    );
    expect(element('[role=alert]').querySelector('button')).toBeNull();
    expect(host.textContent).toContain('No meetings yet');
  });

  it('opens a named modal with deliberate focus and restores the trigger after Escape', async () => {
    function Fixture() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Review details</Button>
          <Dialog
            open={open}
            title="Meeting details"
            description="Saved details"
            onDismiss={() => setOpen(false)}
          >
            <p>Fieldwork Studio</p>
          </Dialog>
        </>
      );
    }
    await render(<Fixture />);
    const trigger = element<HTMLButtonElement>('button:first-child');
    trigger.focus();
    await act(() => trigger.click());
    const dialog = element<HTMLDialogElement>('dialog');
    expect(dialog.open).toBe(true);
    expect(
      document.getElementById(dialog.getAttribute('aria-labelledby')!)
        ?.textContent,
    ).toBe('Meeting details');
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Close dialog',
    );
    await act(() => {
      dialog.dispatchEvent(
        new Event('cancel', { bubbles: true, cancelable: true }),
      );
    });
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('describes the tooltip trigger and dismisses the focused tooltip with Escape', async () => {
    const shown = vi.fn();
    const hidden = vi.fn();
    await render(
      <Tooltip text="Reload the sample meeting list.">
        {(trigger) => (
          <IconButton
            {...trigger}
            icon="refresh"
            label="Refresh meeting status"
          />
        )}
      </Tooltip>,
    );
    const trigger = element<HTMLButtonElement>('button');
    const tooltip = element<HTMLElement>('[role=tooltip]');
    tooltip.showPopover = shown;
    tooltip.hidePopover = hidden;
    expect(trigger.getAttribute('aria-describedby')).toBe(tooltip.id);
    await act(() => trigger.focus());
    expect(shown).toHaveBeenCalledOnce();
    await act(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
      ),
    );
    expect(hidden).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trigger);
  });

  it('uses real form controls and toggles ended meetings in the showcase', async () => {
    await render(<DesignSystemShowcase />);
    const form = element<HTMLFormElement>('form');
    const input = element<HTMLInputElement>('input[name=meeting-title]');
    input.value = '   ';
    await act(() =>
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    input.value = 'واجهة TraceMate';
    await act(() =>
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    expect(
      host.querySelector('.tm-showcase-meetings strong')?.textContent,
    ).toBe('واجهة TraceMate');
    expect(
      host.querySelector('.tm-showcase-meetings [data-tone=success]'),
    ).toBeNull();
    await act(() => element<HTMLInputElement>('input[type=checkbox]').click());
    expect(
      element('.tm-showcase-meetings [data-tone=success]').textContent,
    ).toBe('Uploaded');
  });
});
