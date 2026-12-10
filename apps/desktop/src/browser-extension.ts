/**
 * Browser extension status types shared by main, preload and renderer (Task
 * 2.15, ADR 026). Types and constants only, so the renderer can import them.
 * The status never includes the pairing token or any page text.
 */

/** How long a copied pairing code may stay on the clipboard. */
export const pairingCodeClipboardMs = 60_000;

/** Whether main's local link for the extension is listening. */
export type BrowserExtensionLinkState = 'starting' | 'running' | 'unavailable';

/** What the extension last said about Google Meet. */
export type BrowserMeetingPresence = 'none' | 'not-in-call' | 'in-call';

export interface BrowserExtensionStatus {
  link: BrowserExtensionLinkState;
  /** A paired extension sent a valid message recently. */
  connected: boolean;
  meeting: BrowserMeetingPresence;
  /** When main last accepted a message, in milliseconds since the epoch. */
  lastSeenAt: number | null;
}
