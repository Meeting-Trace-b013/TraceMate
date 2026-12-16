import { useState } from 'react';
import type { PolicyKind, PolicySet } from '@tracemate/contracts';
import { Button, Checkbox, Dialog } from '../ui';
import { PolicyText, type PolicyTarget } from './PolicyText';

/** The three documents, in the order the server asks for them. */
export type AgreementKey = PolicyKind | 'recording';

export type AgreementTicked = Record<AgreementKey, boolean>;

export const nothingTicked: AgreementTicked = {
  terms: false,
  privacy: false,
  recording: false,
};

const labels: Record<
  AgreementKey,
  { label: string; title: string; hint?: string }
> = {
  terms: {
    label: 'I accept the Terms of Service',
    title: 'Terms of Service',
  },
  privacy: {
    label: 'I accept the Privacy Policy',
    title: 'Privacy Policy',
  },
  recording: {
    label: 'I agree that TraceMate may record my own microphone in meetings',
    title: 'Recording and AI processing',
    hint: 'Nothing is recorded before a meeting starts and you have joined it.',
  },
};

export function AgreementTicks({
  policies,
  keys,
  ticked,
  errors,
  disabled,
  recordingOptional = false,
  onChange,
}: {
  policies: PolicySet;
  /** The documents to ask about. */
  keys: readonly AgreementKey[];
  ticked: AgreementTicked;
  errors?: Partial<Record<AgreementKey, string>>;
  disabled?: boolean;
  /** At sign-in an account may decline recording and carry on. */
  recordingOptional?: boolean;
  onChange: (key: AgreementKey, value: boolean) => void;
}) {
  const [reading, setReading] = useState<AgreementKey | null>(null);

  const document = reading ? policies[reading] : null;

  return (
    <>
      <fieldset className="agreement-ticks" disabled={disabled}>
        <legend>Agreements</legend>
        {keys.map((key) => {
          const copy = labels[key];
          const error = errors?.[key];
          const hintId = `agreement-${key}-hint`;
          const errorId = `agreement-${key}-error`;
          return (
            <div className="agreement-tick" key={key}>
              <Checkbox
                checked={ticked[key]}
                aria-invalid={error ? true : undefined}
                aria-describedby={
                  [copy.hint && hintId, error && errorId]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                data-agreement={key}
                onChange={(event) => onChange(key, event.target.checked)}
              >
                {copy.label}
                {key === 'recording' && recordingOptional ? ' (optional)' : ''}
              </Checkbox>
              <Button
                variant="ghost"
                className="agreement-read"
                aria-label={`Read ${copy.title}`}
                onClick={() => setReading(key)}
              >
                Read
              </Button>
              {copy.hint && (
                <p id={hintId} className="agreement-hint">
                  {copy.hint}
                </p>
              )}
              {error && (
                <p id={errorId} className="tm-field-error">
                  {error}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      <Dialog
        open={reading !== null}
        title={reading ? labels[reading].title : ''}
        description={document ? `Version ${document.version}` : undefined}
        onDismiss={() => setReading(null)}
      >
        {reading && document && (
          <PolicyText
            text={document.text}
            onOpen={(target: PolicyTarget) => setReading(target)}
          />
        )}
        <div className="agreement-dialog-actions">
          <Button variant="secondary" onClick={() => setReading(null)}>
            Close
          </Button>
        </div>
      </Dialog>
    </>
  );
}
