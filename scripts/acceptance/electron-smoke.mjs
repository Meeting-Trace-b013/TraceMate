/* global AbortSignal, console, fetch, WebSocket */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';
import { checkRecording } from './check-recording.mjs';
import { seedMeeting } from './server.mjs';
import { loopbackPort, repo } from './stack.mjs';

async function until(label, check) {
  const deadline = Date.now() + 15_000;
  do {
    let reached;
    try {
      reached = await check();
    } catch (error) {
      throw new Error(`Electron failed while waiting for: ${label}.`, {
        cause: error,
      });
    }
    if (reached) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Electron did not reach: ${label}.`);
}

async function debuggerFor(port) {
  let target;
  await until('isolated renderer', async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(500),
      });
      target = (await response.json()).find(
        ({ type, url }) => type === 'page' && url.startsWith('file:'),
      );
      return Boolean(target);
    } catch {
      return false;
    }
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open', { signal: AbortSignal.timeout(5_000) });
  let id = 0;
  async function send(method, params) {
    const current = ++id;
    const signal = AbortSignal.timeout(5_000);
    return new Promise((resolve, reject) => {
      function finish(error, value) {
        signal.removeEventListener('abort', abort);
        ws.removeEventListener('message', receive);
        if (error) reject(error);
        else resolve(value);
      }
      function abort() {
        finish(new Error(`${method} timed out.`));
      }
      function receive(event) {
        const message = JSON.parse(event.data);
        if (message.id !== current) return;
        if (message.error || message.result.exceptionDetails) {
          // Say what failed, so an intermittent run can be diagnosed.
          const detail =
            message.error?.message ??
            message.result.exceptionDetails.exception?.description ??
            message.result.exceptionDetails.text;
          finish(new Error(`${method} failed: ${detail}`));
        } else {
          finish(null, message.result);
        }
      }
      signal.addEventListener('abort', abort, { once: true });
      ws.addEventListener('message', receive);
      ws.send(JSON.stringify({ id: current, method, params }));
    });
  }
  return {
    send,
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      return result.result.value;
    },
    close: () => ws.close(),
  };
}

async function smoke(origin, directory) {
  const projectName = 'W'.repeat(97);
  const fixture = await seedMeeting(origin, { projectName });
  const account = fixture.accounts.find(({ device }) => device === 'mac');
  const port = await loopbackPort();
  const profile = join(directory, 'synthetic-electron');
  mkdirSync(profile, { mode: 0o700 });
  const env = {
    ...process.env,
    TRACEMATE_API_URL: origin,
    TRACEMATE_RECORDER_MUTE_MODE: 'default',
    TRACEMATE_RECORDER_CHUNK_MS: '1000',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(
    electron,
    [
      join(repo, 'apps/desktop'),
      `--user-data-dir=${profile}`,
      '--remote-debugging-address=127.0.0.1',
      `--remote-debugging-port=${port}`,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    { cwd: repo, env, stdio: 'ignore', windowsHide: true },
  );
  const exit = once(app, 'exit');
  void exit.catch(() => undefined);
  let client;
  try {
    client = await debuggerFor(port);
    const read = (expression) => client.evaluate(expression);
    const wait = (label, expression) => until(label, () => read(expression));
    const button = (label) =>
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled && b.getAttribute('aria-disabled') !== 'true')`;
    // Finds and clicks in one evaluation, so a control that re-renders
    // between a check and a click is found again instead of throwing.
    async function click(label, expression = button(label)) {
      await wait(
        label,
        `(() => { const element = ${expression}; if (!element) return false; element.click(); return true; })()`,
      );
    }

    await wait(
      'sign-in form',
      'Boolean(document.querySelector(\'input[type="email"]\'))',
    );
    await read(`(() => {
      for (const [type, value] of Object.entries(${JSON.stringify({ email: account.email, password: account.password })})) {
        const field = document.querySelector('input[type="' + type + '"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await click('Sign in');
    await wait(
      'long project name',
      `document.querySelector('.item-title')?.textContent === ${JSON.stringify(projectName)}`,
    );
    for (const width of [360, 180]) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 408,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await wait('compact content viewport', `innerWidth === ${width}`);
      assert.equal(
        await read('document.documentElement.scrollWidth'),
        width,
        `A valid long project name must fit a ${width}px content viewport.`,
      );
    }
    await client.send('Emulation.clearDeviceMetricsOverride');
    await click(
      'Leader project',
      `document.querySelector('[data-role="leader"]')?.closest('button')`,
    );
    await click('Join');
    assert.equal(
      await read('Boolean(document.querySelector("#microphone-title"))'),
      false,
      'Microphone controls require joining.',
    );
    await click(
      'Other conferencing app',
      `document.querySelector('input[name="conference-app"][value="other"]')`,
    );
    await click('Join meeting');
    // The account agreed at registration, so joining copies its consent
    // into the meeting (ADR 037, FEAT-03). There is no decision to make here.
    await wait(
      'joined with account consent',
      `Boolean(document.querySelector('[data-consent="granted"]'))`,
    );
    await click('Enable microphone');
    // Use the named Chromium fake device. Checking real OS default mute is a separate physical case.
    await wait(
      'synthetic microphone choice',
      `Boolean([...document.querySelectorAll('#microphone-select option')].find(o => o.value && !['default','communications'].includes(o.value)))`,
    );
    await read(`(() => {
      const select = document.querySelector('#microphone-select');
      select.value = [...select.options].find(o => o.value && !['default','communications'].includes(o.value)).value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('Start recording');
    await wait(
      'saved synthetic audio',
      'window.traceMate.getRecorderState().then(s => s.chunksSaved >= 1)',
    );
    await click('Pause');
    await wait(
      'manual pause',
      'window.traceMate.getRecorderState().then(s => s.pauseReason === "manual")',
    );
    await delay(1_200);
    await click('Resume');
    await wait(
      'resumed capture',
      'window.traceMate.getRecorderState().then(s => s.status === "recording" && s.captureGeneration > 1)',
    );
    await delay(1_200);
    await click('Stop recording');
    await wait(
      'completed recording',
      'window.traceMate.getRecorderState().then(s => s.status === "idle" && s.chunksSaved >= 2)',
    );
    // Withdrawn from the meeting room, asked once. It is the account's
    // consent, so it reaches this meeting at once.
    await click('Withdraw recording consent');
    await click(
      'Withdraw',
      `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent.trim() === 'Withdraw')`,
    );
    await wait(
      'withdrawn consent',
      `Boolean(document.querySelector('[data-consent="withdrawn"]'))`,
    );
    assert.equal(
      await read('Boolean(document.querySelector("#microphone-title"))'),
      false,
    );
    // Given again: a new window in the same meeting. Until the leader's
    // Start Recording lands, the person enables the microphone again.
    await click('Agree to recording');
    await wait(
      'consent given again',
      `Boolean(document.querySelector('[data-consent="granted"]'))`,
    );
    await click('Enable microphone');
    await wait(
      'microphone available again',
      'Boolean(document.querySelector("#microphone-title"))',
    );
  } finally {
    client?.close();
    app.kill('SIGKILL');
    await exit;
  }
  const result = checkRecording(profile, {
    origin,
    meetingId: fixture.meeting.id,
    accountId: account.userId,
  });
  const [session] = result.sessions;
  assert.ok(
    session.gapsMs.some((ms) => ms >= 900),
    'Expected a gap for manual pause.',
  );
  assert.deepEqual(
    session.events.map(({ event, reason }) => [event, reason]),
    [
      ['pause', 'manual'],
      ['resume', 'manual'],
    ],
  );
  console.log(
    JSON.stringify({ input: 'Chromium synthetic audio', result }, null, 2),
  );
}

await smoke(process.argv[2], process.argv[3]);
