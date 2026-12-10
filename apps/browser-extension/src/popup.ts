import type { PopupMessage } from './protocol';
import type { Response } from './background/forwarder';
import { invalidCodeText, statusText } from './popup-text';

/** The pairing popup. The code goes to the service worker, never to a page. */

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing #${id}`);
  return found as T;
}

const status = element<HTMLParagraphElement>('status');
const form = element<HTMLFormElement>('pair-form');
const code = element<HTMLInputElement>('code');
const error = element<HTMLParagraphElement>('error');
const forget = element<HTMLButtonElement>('forget');

async function send(message: PopupMessage): Promise<Response> {
  try {
    return (await chrome.runtime.sendMessage(message)) as Response;
  } catch {
    return { ok: false, error: 'refused' };
  }
}

function render(response: Response): void {
  if (response.ok) {
    status.textContent = statusText(response.status);
    forget.hidden = !response.status.paired;
    error.hidden = true;
  } else {
    error.textContent =
      response.error === 'invalid-code'
        ? invalidCodeText
        : 'The extension could not do that. Reload it and try again.';
    error.hidden = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const value = code.value;
  code.value = '';
  void send({ type: 'pair', code: value }).then(render);
});

forget.addEventListener('click', () => {
  void send({ type: 'unpair' }).then(render);
});

void send({ type: 'status' }).then(render);
