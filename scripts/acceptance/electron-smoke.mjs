/* global AbortSignal, console, fetch, WebSocket */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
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

/** Moves hosting to another account, and returns requests made as that Host. */
async function hostingMovesTo(origin, meetingId, from, to) {
  const as = async ({ email, password }) => {
    const send = async (method, path, body, token) => {
      const response = await fetch(`${origin}/api/v1${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(token && { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
      assert.ok(response.ok, `${method} ${path} answered ${response.status}.`);
      return response.json();
    };
    const session = await send('POST', '/auth/sessions', { email, password });
    return (path, body) =>
      send('PUT', `/meetings/${meetingId}${path}`, body, session.accessToken);
  };
  const next = await as(to);
  await next('/participants/me', { conferenceApp: 'other' });
  await (
    await as(from)
  )('/host', { userId: to.userId });
  return next;
}

/** With `packaged`, an installed or packaged app built for this origin. */
async function smoke(origin, directory, packaged) {
  const projectName = 'W'.repeat(97);
  const fixture = await seedMeeting(origin, { projectName });
  const account = fixture.accounts.find(({ device }) => device === 'mac');
  const port = await loopbackPort();
  const profile = join(directory, 'synthetic-electron');
  mkdirSync(profile, { mode: 0o700 });
  const env = {
    ...process.env,
    TRACEMATE_API_URL: origin,
    TRACEMATE_RECORDER_CHUNK_MS: '1000',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(
    packaged ?? electron,
    [
      // An unsigned package would ask for the login keychain at every build.
      ...(packaged ? ['--use-mock-keychain'] : [join(repo, 'apps/desktop')]),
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
    async function capture(name) {
      const { data } = await client.send('Page.captureScreenshot', {
        format: 'png',
      });
      writeFileSync(
        join(directory, `${name}.png`),
        Buffer.from(data, 'base64'),
        { mode: 0o600 },
      );
    }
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
    await capture('meeting-host');
    await click('Transfer hosting');
    await capture('transfer-host');
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    await wait(
      'transfer dialog closed by Escape',
      '!document.querySelector("dialog[open]")',
    );
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 408,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await wait('compact meeting viewport', 'innerWidth === 360');
    await capture('meeting-host-compact');
    await client.send('Emulation.clearDeviceMetricsOverride');
    // The Host's press is the only one: the room starts this desktop's
    // microphone by itself (FR-040).
    await click('Start recording');
    await wait(
      'saved synthetic audio with no participant action',
      'window.traceMate.getRecorderState().then(s => s.chunksSaved >= 1)',
    );
    assert.equal(
      await read(
        `[...document.querySelectorAll('button')].some(b => /^(Enable microphone|Start recording|Pause|Resume)$/.test(b.textContent.trim()))`,
      ),
      false,
      'FR-040 leaves no Enable, Start, Pause or Resume control.',
    );
    await click('Privacy stop');
    await wait(
      'completed recording',
      'window.traceMate.getRecorderState().then(s => s.status === "idle" && s.chunksSaved >= 1)',
    );
    await wait('Record again offered', `Boolean(${button('Record again')})`);
    await click('Stop recording');
    // The meeting room shows consent but has no consent button (ADR 037 C1,
    // FR-008): it is withdrawn in Privacy & recording, asked once.
    assert.equal(
      await read(`Boolean(${button('Withdraw recording consent')})`),
      false,
      'The meeting room has no Withdraw button.',
    );
    const backToRoom = `[...document.querySelectorAll('main button')].find(b => b.textContent.trim().startsWith('Back to '))`;
    await click('Privacy & recording settings');
    await click('Withdraw recording consent');
    await click(
      'Withdraw',
      `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent.trim() === 'Withdraw')`,
    );
    await wait(
      'withdrawn in Settings',
      `!${button('Withdraw recording consent')}`,
    );
    await click('Back to the meeting room', backToRoom);
    await wait(
      'withdrawn consent',
      `Boolean(document.querySelector('[data-consent="withdrawn"]'))`,
    );
    assert.equal(
      await read('Boolean(document.querySelector("#microphone-title"))'),
      false,
    );
    // Agreeing again is also made in Settings.
    await click('Privacy & recording settings');
    await click('Agree to recording');
    await wait(
      'agreed in Settings',
      `Boolean(${button('Withdraw recording consent')})`,
    );
    await click('Back to the meeting room', backToRoom);
    await wait(
      'consent given again',
      `Boolean(document.querySelector('[data-consent="granted"]'))`,
    );
    // A new group window does not lift this meeting's Privacy stop: only
    // the participant's Record again does.
    await click('Start recording');
    await wait(
      'held after a new group window',
      `Boolean(${button('Record again')})`,
    );
    await delay(2_000);
    assert.notEqual(
      await read('window.traceMate.getRecorderState().then(s => s.status)'),
      'recording',
      'Privacy stop holds through a new group window.',
    );
    await click('Record again');
    await wait(
      'capture in a new group window',
      'window.traceMate.getRecorderState().then(s => s.status === "recording" && s.chunksSaved >= 1)',
    );
    // Someone else hosts and stops the recording, so this laptop is a
    // participant that learns of the stop from the server.
    const ownRow = (state) =>
      `Boolean([...document.querySelectorAll('.meeting-panel-member[data-recorder="${state}"]')].find(row => row.textContent.includes(${JSON.stringify(`Acceptance ${account.device}`)})))`;
    await wait('the panel shows recording', ownRow('recording'));
    const other = fixture.accounts.find(({ device }) => device !== 'mac');
    const asHost = await hostingMovesTo(
      origin,
      fixture.meeting.id,
      account,
      other,
    );
    await wait('the room follows the new Host', `!${button('Stop recording')}`);
    const stoppedAt = Date.now();
    await asHost('/recording', { recording: false });
    await wait(
      'capture stopped by the Host',
      'window.traceMate.getRecorderState().then(s => s.status === "idle")',
    );
    // This laptop says at once that it stopped. Without that the panel keeps
    // Recording until the last report is 20 seconds old.
    await wait('the panel shows the stop', ownRow('idle'));
    const shownAfterMs = Date.now() - stoppedAt;
    console.log(`The panel showed the stop after ${shownAfterMs} ms.`);
    assert.ok(shownAfterMs < 10_000, 'The panel shows a stop at once.');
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
  assert.ok(
    result.sessions.length > 0,
    'Expected a saved session after local Privacy stop.',
  );
  console.log(
    JSON.stringify({ input: 'Chromium synthetic audio', result }, null, 2),
  );
}

await smoke(process.argv[2], process.argv[3], process.argv[4]);
