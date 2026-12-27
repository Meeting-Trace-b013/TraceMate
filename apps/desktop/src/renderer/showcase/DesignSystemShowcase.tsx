import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorState,
  FormField,
  Icon,
  IconButton,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusIndicator,
  Tooltip,
} from '../ui';
import { BlipSheet } from './BlipSheet';
import './showcase.css';

const meetingApps = [
  'Google Meet',
  'Microsoft Teams',
  'Zoom',
  'Discord',
  'Other',
];
const initialDetails = {
  title: 'Sprint review — مراجعة الفريق',
  app: meetingApps[0]!,
};
const feedbackExamples = ['Empty', 'Error', 'Loading'] as const;
type Feedback = (typeof feedbackExamples)[number] | 'Ready';

export function DesignSystemShowcase() {
  const [details, setDetails] = useState(initialDetails);
  const [showEnded, setShowEnded] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [titleError, setTitleError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [feedback, setFeedback] = useState<Feedback>('Empty');
  const [refreshing, setRefreshing] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!refreshing) return;
    const timeout = window.setTimeout(() => {
      setFeedback('Ready');
      setRefreshing(false);
    }, 800);
    return () => window.clearTimeout(timeout);
  }, [refreshing]);

  function refresh() {
    setFeedback('Loading');
    setRefreshing(true);
  }

  function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get('meeting-title') ?? '').trim();
    if (!title) {
      setTitleError('Enter a meeting title.');
      setSaveNotice('');
      titleInput.current?.focus();
      return;
    }
    setTitleError('');
    setDetails({
      title,
      app: String(data.get('meeting-app') ?? initialDetails.app),
    });
    setSaveNotice('Meeting details saved in the showcase.');
  }

  return (
    <div className="tm-showcase">
      <header className="tm-showcase-bar">
        <div className="tm-showcase-width tm-showcase-brand">
          <span className="tm-showcase-mark">
            <Icon name="activity" />
          </span>
          <strong>TraceMate</strong>
          <span className="tm-showcase-context">Design system</span>
        </div>
      </header>

      <main className="tm-showcase-width tm-showcase-main">
        <PageHeader
          title="Meeting workspace"
          description={
            <>
              Fieldwork Studio{' '}
              <bdi dir="rtl" lang="ar">
                مساحة البحث الميداني
              </bdi>
            </>
          }
          actions={
            <Button onClick={() => setDialogOpen(true)}>Review details</Button>
          }
        />

        <div className="tm-showcase-grid">
          <section
            className="tm-showcase-section"
            aria-labelledby="meeting-details"
          >
            <h2 id="meeting-details">Meeting details</h2>
            <form
              className="tm-showcase-form"
              onSubmit={saveDetails}
              noValidate
            >
              <FormField label="Meeting title" error={titleError} required>
                {(control) => (
                  <Input
                    {...control}
                    ref={titleInput}
                    name="meeting-title"
                    autoComplete="off"
                    maxLength={120}
                    defaultValue={initialDetails.title}
                    onChange={() => {
                      setTitleError('');
                      setSaveNotice('');
                    }}
                  />
                )}
              </FormField>
              <FormField label="Conferencing app">
                {(control) => (
                  <Select
                    {...control}
                    name="meeting-app"
                    defaultValue={initialDetails.app}
                    onChange={() => setSaveNotice('')}
                  >
                    {meetingApps.map((app) => (
                      <option key={app}>{app}</option>
                    ))}
                  </Select>
                )}
              </FormField>
              <Checkbox
                checked={showEnded}
                onChange={(event) => setShowEnded(event.currentTarget.checked)}
              >
                Show ended meetings
              </Checkbox>
              <div className="tm-showcase-form-actions">
                <Button type="submit" variant="primary">
                  Save details
                </Button>
                <span className="tm-showcase-meta" role="status">
                  {saveNotice}
                </span>
              </div>
            </form>
          </section>

          <section
            className="tm-showcase-section"
            aria-labelledby="meeting-status"
          >
            <div className="tm-showcase-section-heading">
              <h2 id="meeting-status">Meeting status</h2>
              <Tooltip text="Reload the sample meeting list.">
                {(trigger) => (
                  <IconButton
                    {...trigger}
                    icon="refresh"
                    label="Refresh meeting status"
                    variant="ghost"
                    loading={refreshing}
                    onClick={refresh}
                  />
                )}
              </Tooltip>
            </div>
            <ul className="tm-showcase-meetings">
              <li>
                <div>
                  <strong>
                    <bdi dir="auto">{details.title}</bdi>
                  </strong>
                  <p>
                    {details.app} <time dateTime="09:30">09:30</time>
                  </p>
                </div>
                <StatusIndicator tone="recording">Recording</StatusIndicator>
              </li>
              <li>
                <div>
                  <strong>
                    <bdi dir="auto" lang="ar">
                      مراجعة خطة البحث الميداني
                    </bdi>
                  </strong>
                  <p>
                    Zoom <time dateTime="11:15">11:15</time>
                  </p>
                </div>
                <StatusIndicator tone="warning">Paused</StatusIndicator>
              </li>
              {showEnded && (
                <li>
                  <div>
                    <strong>Interview debrief</strong>
                    <p>
                      Microsoft Teams <time dateTime="08:45">08:45</time>
                    </p>
                  </div>
                  <StatusIndicator tone="success">Uploaded</StatusIndicator>
                </li>
              )}
            </ul>
            <div className="tm-showcase-job">
              <div>
                <strong>Interview debrief</strong>
                <p className="tm-showcase-meta">Processing is queued.</p>
              </div>
              <Button variant="ghost" disabled>
                View transcript
              </Button>
            </div>
          </section>

          <section
            className="tm-showcase-section tm-showcase-feedback"
            aria-labelledby="feedback-examples"
          >
            <div className="tm-showcase-section-heading">
              <h2 id="feedback-examples">Feedback examples</h2>
              <div className="tm-showcase-feedback-actions">
                {feedbackExamples.map((example) => (
                  <Button
                    key={example}
                    variant="ghost"
                    disabled={refreshing}
                    aria-pressed={feedback === example}
                    onClick={() => setFeedback(example)}
                  >
                    {example}
                  </Button>
                ))}
              </div>
            </div>
            <div className="tm-showcase-feedback-sample">
              {feedback === 'Empty' && (
                <EmptyState
                  title="No transcripts ready"
                  description="Transcripts appear here after processing."
                />
              )}
              {feedback === 'Error' && (
                <ErrorState
                  title="Meeting status unavailable"
                  description="Reload the sample to restore meeting status."
                  action={
                    <Button icon="refresh" onClick={refresh}>
                      Retry
                    </Button>
                  }
                />
              )}
              {feedback === 'Loading' && (
                <LoadingState title="Loading meeting status…" />
              )}
              {feedback === 'Ready' && (
                <StatusIndicator tone="success" announce>
                  Meeting status refreshed
                </StatusIndicator>
              )}
            </div>
          </section>

          <BlipSheet />
        </div>
      </main>

      <Dialog
        open={dialogOpen}
        title="Meeting details"
        description="Saved details for the current sample meeting."
        onDismiss={() => setDialogOpen(false)}
      >
        <dl className="tm-showcase-summary">
          <div>
            <dt>Meeting</dt>
            <dd>
              <bdi dir="auto">{details.title}</bdi>
            </dd>
          </div>
          <div>
            <dt>Conferencing app</dt>
            <dd>{details.app}</dd>
          </div>
          <div>
            <dt>Project role</dt>
            <dd>
              <Badge>Leader</Badge>
            </dd>
          </div>
        </dl>
        <Button onClick={() => setDialogOpen(false)}>Done</Button>
      </Dialog>
    </div>
  );
}
