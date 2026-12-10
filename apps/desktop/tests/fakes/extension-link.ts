import type {
  ExtensionLink,
  ExtensionLinkEvent,
  ExtensionLinkState,
} from '../../src/main/mute/extension-link';
import type { ExtensionMessage } from '../../src/main/mute/extension-protocol';

let counter = 0;

function envelope(now: number) {
  counter += 1;
  return {
    nonce: `n${String(counter).padStart(21, '0')}`,
    sentAt: now,
    extensionVersion: '0.1.0',
  };
}

/**
 * An in-memory ExtensionLink that delivers already-validated messages, as
 * the loopback link does after its checks. Tests drive it like the real
 * extension would.
 */
export class FakeExtensionLink implements ExtensionLink {
  state: ExtensionLinkState = 'running';
  private listeners = new Set<(event: ExtensionLinkEvent) => void>();

  async start(): Promise<void> {
    this.setState('running');
  }

  async stop(): Promise<void> {
    this.setState('stopped');
  }

  subscribe(listener: (event: ExtensionLinkEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  pairingCode(): string | null {
    return this.state === 'running' ? `TM1.47615.${'A'.repeat(43)}` : null;
  }

  setState(state: ExtensionLinkState): void {
    this.state = state;
    for (const listener of [...this.listeners])
      listener({ type: 'state', state });
  }

  deliver(message: ExtensionMessage): void {
    for (const listener of [...this.listeners]) {
      listener({ type: 'message', message });
    }
  }

  hello(now = Date.now()): void {
    this.deliver({ ...envelope(now), kind: 'hello' });
  }

  closed(source = 'tab-1', now = Date.now()): void {
    this.deliver({ ...envelope(now), kind: 'closed', source });
  }

  report(
    state: 'muted' | 'unmuted' | 'unknown',
    {
      source = 'tab-1',
      detail = state === 'unknown' ? 'control-not-found' : 'read',
      controlText = state === 'muted'
        ? 'Turn on microphone (ctrl + d)'
        : state === 'unmuted'
          ? 'Turn off microphone (ctrl + d)'
          : null,
      now = Date.now(),
      observedAt = now,
    }: {
      source?: string;
      detail?: Extract<ExtensionMessage, { kind: 'report' }>['detail'];
      controlText?: string | null;
      now?: number;
      observedAt?: number;
    } = {},
  ): void {
    this.deliver({
      ...envelope(now),
      kind: 'report',
      source,
      app: 'google-meet',
      state,
      detail,
      controlText,
      observedAt,
    });
  }
}
