// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readMeetMicrophone } from '../src/meet/detect';

// happy-dom replaces the global URL, so resolve paths with Node's helpers.
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

function load(name: string): void {
  document.body.innerHTML = readFileSync(
    join(fixtures, `${name}.html`),
    'utf8',
  );
}

describe('reading the Google Meet microphone toggle', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['meet-call-en-unmuted', 'unmuted', 'Turn off microphone (ctrl + d)'],
    ['meet-call-en-muted', 'muted', 'Turn on microphone (ctrl + d)'],
    ['meet-call-ar-unmuted', 'unmuted', 'إيقاف الميكروفون (ctrl + d)'],
    ['meet-call-ar-muted', 'muted', 'تشغيل الميكروفون (ctrl + d)'],
  ])('%s reads %s with the exact control text', (fixture, state, text) => {
    load(fixture);
    expect(readMeetMicrophone(document)).toEqual({
      state,
      detail: 'read',
      controlText: text,
    });
  });

  it('ignores Mute all, other participants and host controls', () => {
    load('meet-call-host-controls');
    // Every decoy offers "mute" (unmuted). Only the toolbar toggle is read.
    expect(readMeetMicrophone(document)).toEqual({
      state: 'muted',
      detail: 'read',
      controlText: 'Turn on microphone (ctrl + d)',
    });
  });

  it('ignores the camera toggle, which carries the same attribute', () => {
    load('meet-call-no-microphone');
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unknown',
      detail: 'control-not-found',
      controlText: null,
    });
  });

  it('reports not in a call on the pre-join screen', () => {
    load('meet-prejoin');
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unknown',
      detail: 'not-in-call',
      controlText: null,
    });
  });

  it('reports not in a call on an empty or unrelated page', () => {
    expect(readMeetMicrophone(document).detail).toBe('not-in-call');
    document.body.innerHTML = '<button aria-label="New meeting"></button>';
    expect(readMeetMicrophone(document).detail).toBe('not-in-call');
  });

  it('is ambiguous when two toggles disagree', () => {
    load('meet-call-conflicting');
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unknown',
      detail: 'ambiguous',
      controlText: null,
    });
  });

  it('is ambiguous when the attribute and the label disagree', () => {
    load('meet-call-attribute-disagrees');
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unknown',
      detail: 'ambiguous',
      controlText: 'Turn off microphone (ctrl + d)',
    });
  });

  it('skips a hidden copy of the toggle', () => {
    load('meet-call-hidden-copy');
    expect(readMeetMicrophone(document)).toMatchObject({
      state: 'muted',
      detail: 'read',
    });
  });

  it('accepts duplicate toggles that agree', () => {
    document.body.innerHTML = `
      <button aria-label="Turn off microphone (ctrl + d)" data-is-muted="false"></button>
      <div role="button" aria-label="Turn off microphone (ctrl + d)" data-is-muted="false"></div>
      <button aria-label="Leave call"></button>`;
    expect(readMeetMicrophone(document)).toMatchObject({
      state: 'unmuted',
      detail: 'read',
    });
  });

  it('reads a neutral label from the attribute and refuses one without it', () => {
    document.body.innerHTML = `
      <button aria-label="Microphone" data-is-muted="true"></button>
      <button aria-label="Leave call"></button>`;
    expect(readMeetMicrophone(document)).toEqual({
      state: 'muted',
      detail: 'read',
      controlText: 'Microphone',
    });
    document.body.innerHTML = `
      <button aria-label="Microphone (ctrl + d)" aria-pressed="true"></button>
      <button aria-label="Leave call"></button>`;
    // aria-pressed is not trusted: its meaning differs between versions.
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unknown',
      detail: 'unreadable',
      controlText: 'Microphone (ctrl + d)',
    });
  });

  it('does not count a generic "Mute" button without the Meet attribute', () => {
    document.body.innerHTML = `
      <button aria-label="Mute"></button>
      <button aria-label="Leave call"></button>`;
    expect(readMeetMicrophone(document).detail).toBe('control-not-found');
  });

  it('caps the control text at 200 characters', () => {
    // Unknown words, but the Ctrl + D hint identifies the toggle.
    const long = `${'x'.repeat(300)} (ctrl + d)`;
    document.body.innerHTML = `
      <button aria-label="${long}" data-is-muted="false"></button>
      <button aria-label="Leave call"></button>`;
    const reading = readMeetMicrophone(document);
    expect(reading.state).toBe('unmuted');
    expect(reading.controlText).toHaveLength(200);
  });

  it('prefers aria-label over the tooltip and title', () => {
    document.body.innerHTML = `
      <button aria-label="Turn off microphone" title="Other text" data-is-muted="false"></button>
      <button data-tooltip="Leave call"></button>`;
    expect(readMeetMicrophone(document)).toEqual({
      state: 'unmuted',
      detail: 'read',
      controlText: 'Turn off microphone',
    });
  });

  it('never returns page text other than the toggle label', () => {
    load('meet-call-host-controls');
    const reading = JSON.stringify(readMeetMicrophone(document));
    expect(reading).not.toMatch(/Participant one|People|Host controls/u);
  });
});
