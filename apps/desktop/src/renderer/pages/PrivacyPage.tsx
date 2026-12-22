import type { AuthController } from '../auth/auth-controller';
import { RecordingConsentPanel } from '../consent/RecordingConsentPanel';
import { useRecordingConsent } from '../consent/useRecordingConsent';
import { Button, PageHeader } from '../ui';
import '../consent/consent.css';

const headingId = 'privacy-recording-consent';

/**
 * Settings → Privacy & recording (ADR 037, FEAT-03). Recording consent
 * belongs to the account: it is given once and covers every meeting the
 * person joins until they withdraw it. This is the only place to change it:
 * a meeting room shows it and links here (ADR 037 C1, FR-008). Opened from a
 * meeting room, the page offers the way back to it (`backTo`).
 */
export function PrivacyPage({
  controller,
  backTo,
}: {
  controller: AuthController;
  backTo?: { title: string; onSelect: () => void };
}) {
  const consent = useRecordingConsent(controller);
  return (
    <>
      <PageHeader
        title="Privacy & recording"
        description="What TraceMate may record for your account."
        actions={
          backTo && (
            <Button onClick={backTo.onSelect}>
              Back to <bdi dir="auto">{backTo.title}</bdi>
            </Button>
          )
        }
      />
      <div className="privacy-page">
        <section className="privacy-section" aria-labelledby={headingId}>
          <h2 id={headingId}>Recording consent</h2>
          <RecordingConsentPanel
            controller={controller}
            consent={consent}
            headingId={headingId}
          />
        </section>
        <section className="privacy-section" aria-labelledby="privacy-what">
          <h2 id="privacy-what">What is recorded</h2>
          <ul className="privacy-list">
            <li>
              Only this computer’s microphone, and only while you are in a live
              meeting you joined.
            </li>
            <li>
              Recording stops when the meeting ends, when you withdraw, and
              while TraceMate finds your microphone muted.
            </li>
            <li>
              Withdrawing stops recording on every device you use. Audio
              recorded before you withdrew is kept and processed for its
              meeting.
            </li>
          </ul>
        </section>
      </div>
    </>
  );
}
