import { useEffect, useRef, useState } from 'react';
import type { DesktopResult } from '../../bridge';
import {
  pairingCodeClipboardMs,
  type BrowserExtensionStatus,
} from '../../browser-extension';
import { Button } from '../ui';

export interface ExtensionStatusView {
  /** Drives the status dot colour. Text carries the meaning. */
  status: 'checking' | 'connected' | 'unavailable';
  title: string;
  detail: string;
}

/** Plain-language status for the pairing section. */
export function extensionStatusView(
  status: BrowserExtensionStatus | null,
): ExtensionStatusView {
  if (!status || status.link === 'starting') {
    return {
      status: 'checking',
      title: 'Starting the browser link…',
      detail: 'TraceMate is opening its local link for the extension.',
    };
  }
  if (status.link === 'unavailable') {
    return {
      status: 'unavailable',
      title: 'Browser link unavailable',
      detail:
        'TraceMate could not open its local link for the extension, so it cannot read Google Meet’s mute button. Restart TraceMate. If this continues, another app may be using the link’s port.',
    };
  }
  if (!status.connected) {
    return {
      status: 'unavailable',
      title: 'Extension not connected',
      detail:
        'Add the TraceMate Smart Mute extension to Chrome or Edge, then paste the pairing code into it.',
    };
  }
  const detail =
    status.meeting === 'in-call'
      ? 'Reading your microphone button in Google Meet.'
      : status.meeting === 'not-in-call'
        ? 'Google Meet is open, but you have not joined a call.'
        : 'No Google Meet tab is reporting. Open your call in Chrome or Edge.';
  return { status: 'connected', title: 'Extension connected', detail };
}

export interface BrowserExtensionPanelProps {
  status: BrowserExtensionStatus | null;
  onCopy(): Promise<DesktopResult<null>>;
}

/**
 * Pairing and status for the Google Meet browser check (Task 2.15, ADR 026).
 * Main copies the pairing code to the clipboard, so the token never enters
 * the renderer, and clears it after a minute if it is still there.
 */
export function BrowserExtensionPanel({
  status,
  onCopy,
}: BrowserExtensionPanelProps) {
  const view = extensionStatusView(status);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const canCopy = status?.link === 'running';

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Main clears the code from the clipboard after a minute, so the
  // confirmation goes too.
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), pairingCodeClipboardMs);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (pending || !canCopy) return;
    setPending(true);
    setError(null);
    setCopied(false);
    const result = await onCopy().catch(() => null);
    if (!live.current) return;
    setPending(false);
    if (result?.ok) setCopied(true);
    else
      setError(
        result?.error.message ?? 'TraceMate could not copy the pairing code.',
      );
  }

  return (
    <section
      className="browser-extension"
      aria-labelledby="browser-extension-title"
    >
      <div className="recorder-section-head">
        <h3 id="browser-extension-title">Google Meet browser check</h3>
      </div>
      <div className="microphone-state" role="status" aria-atomic="true">
        <p
          className="microphone-status"
          data-status={`extension-${view.status}`}
        >
          <span className="microphone-status-dot" aria-hidden="true" />
          {view.title}
        </p>
        <p className="recorder-note">{view.detail}</p>
      </div>
      <p className="recorder-note">
        The extension reads only your own microphone button in Google Meet. It
        sends the button’s state to this computer and nowhere else.
      </p>
      <div className="recorder-section-actions">
        <Button
          aria-disabled={pending || !canCopy || undefined}
          onClick={() => void copy()}
        >
          {pending ? 'Copying…' : 'Copy pairing code'}
        </Button>
      </div>
      <p className="recorder-note" role="status">
        {copied
          ? 'Pairing code copied. Paste it into the extension. TraceMate removes it from the clipboard after one minute.'
          : ''}
      </p>
      {error && (
        <p className="recorder-problem" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
