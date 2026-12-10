import type { LinkStatus } from './protocol';

/** The popup's one-line connection status, in plain words. */
export function statusText(status: LinkStatus): string {
  if (!status.paired) return 'Not paired with TraceMate.';
  switch (status.result) {
    case 'connected':
      return 'Connected to TraceMate on this computer.';
    case 'unauthorized':
      return 'TraceMate refused this pairing code. Copy a new code from the TraceMate app.';
    case 'rejected':
      return 'TraceMate refused the last report. Update the extension or TraceMate.';
    case 'unreachable':
      return `TraceMate is not reachable on port ${status.port}. Open TraceMate on this computer.`;
    default:
      return 'Paired. Waiting for TraceMate to answer.';
  }
}

export const invalidCodeText =
  'That is not a TraceMate pairing code. Copy it again from the TraceMate app.';
