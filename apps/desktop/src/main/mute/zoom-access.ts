import type { ConferenceApp } from '@tracemate/contracts';

interface ZoomAccessOptions {
  platform: NodeJS.Platform;
  beta: boolean;
  /** Electron's check. With `true`, macOS shows its own prompt if needed. */
  isTrustedAccessibilityClient(prompt: boolean): boolean;
}

/**
 * macOS lets TraceMate read Zoom's mute button only with the Accessibility
 * permission. A beta build has no developer to grant it beforehand, so it
 * asks once per run, when the participant is in a Zoom meeting room. A refusal
 * leaves the check unknown, which is shown and never stops the recording.
 */
export function createZoomAccessRequest({
  platform,
  beta,
  isTrustedAccessibilityClient,
}: ZoomAccessOptions): (conferenceApp: ConferenceApp | null) => void {
  let asked = false;
  return (conferenceApp) => {
    if (platform !== 'darwin' || !beta || conferenceApp !== 'zoom' || asked)
      return;
    asked = true;
    isTrustedAccessibilityClient(true);
  };
}
