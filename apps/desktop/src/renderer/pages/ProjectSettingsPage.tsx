import type { ProjectAiSettings } from '@tracemate/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { parseVocabulary } from '../projects/project-fields';
import {
  deniesProjectAccess,
  runProjectRequest,
} from '../projects/project-requests';
import {
  Button,
  Dialog,
  ErrorState,
  FormField,
  LoadingState,
  PageHeader,
  Select,
  StatusIndicator,
} from '../ui';

const speechLanguages = {
  arabic: 'Arabic',
  english: 'English',
  mixed: 'Mixed Arabic and English',
  auto: 'Detect automatically',
} satisfies Record<ProjectAiSettings['speechLanguage'], string>;

const summaryLanguages = {
  meeting_language: 'Meeting language',
  arabic: 'Arabic',
  english: 'English',
} satisfies Record<ProjectAiSettings['summaryLanguage'], string>;

type SettingsState =
  | { status: 'loading' }
  | { status: 'ready'; settings: ProjectAiSettings }
  | { status: 'error'; error: DesktopError };

export function ProjectSettingsPage({
  controller,
  projectId,
  onDeleted,
}: {
  controller: AuthController;
  projectId: string;
  onDeleted: () => void;
}) {
  const [state, setState] = useState<SettingsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const sendingDelete = useRef(false);

  async function removeProject() {
    if (sendingDelete.current) return;
    sendingDelete.current = true;
    setDeleting(true);
    setDeleteError(undefined);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.deleteProject(projectId),
    );
    sendingDelete.current = false;
    setDeleting(false);
    if (result.ok) onDeleted();
    else setDeleteError(result.error.message);
  }

  useEffect(() => {
    let active = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.getProject(projectId),
    ).then((result) => {
      if (!active) return;
      setState(
        result.ok
          ? { status: 'ready', settings: result.value.aiSettings }
          : { status: 'error', error: result.error },
      );
    });
    return () => {
      active = false;
    };
  }, [controller, projectId, attempt]);

  return (
    <>
      <PageHeader
        title="Project settings"
        id="project-settings-title"
        actions={
          <Button
            variant="danger"
            onClick={() => {
              setDeleteError(undefined);
              setConfirmDelete(true);
            }}
          >
            Delete project
          </Button>
        }
      />
      <section
        className="project-section"
        aria-labelledby="project-settings-title"
      >
        {state.status === 'loading' && (
          <LoadingState title="Loading project settings…" />
        )}
        {state.status === 'error' && (
          <ErrorState
            title="Could not open project settings"
            description={state.error.message}
            action={
              <Button
                onClick={() => {
                  setState({ status: 'loading' });
                  setAttempt((value) => value + 1);
                }}
              >
                Try again
              </Button>
            }
          />
        )}
        {state.status === 'ready' && (
          <SettingsForm
            controller={controller}
            projectId={projectId}
            settings={state.settings}
            onAccessLost={(error) => setState({ status: 'error', error })}
          />
        )}
      </section>
      {confirmDelete && (
        <Dialog
          open
          title="Delete project"
          description="Deleting this project removes access for all its members. Projects with meeting or task history are kept."
          initialFocus={cancelDelete}
          dismissDisabled={deleting}
          onDismiss={() => setConfirmDelete(false)}
        >
          {deleteError && (
            <p className="tm-field-error" role="alert">
              {deleteError}
            </p>
          )}
          <div className="project-form-actions">
            <Button
              ref={cancelDelete}
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={() => void removeProject()}
            >
              Delete project
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function SettingsForm({
  controller,
  projectId,
  settings,
  onAccessLost,
}: {
  controller: AuthController;
  projectId: string;
  settings: ProjectAiSettings;
  onAccessLost: (error: DesktopError) => void;
}) {
  const [saved, setSaved] = useState(settings);
  const [speech, setSpeech] = useState(settings.speechLanguage);
  const [summary, setSummary] = useState(settings.summaryLanguage);
  const [vocabulary, setVocabulary] = useState(settings.vocabulary.join('\n'));
  const [vocabularyError, setVocabularyError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [savedNotice, setSavedNotice] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const dirty =
    speech !== saved.speechLanguage ||
    summary !== saved.summaryLanguage ||
    vocabulary !== saved.vocabulary.join('\n');

  function clearFeedback() {
    setSaveError(undefined);
    setSavedNotice(false);
  }

  function fill(values: ProjectAiSettings) {
    setSpeech(values.speechLanguage);
    setSummary(values.summaryLanguage);
    setVocabulary(values.vocabulary.join('\n'));
    setVocabularyError(undefined);
    clearFeedback();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || sending.current) return;
    clearFeedback();
    const words = parseVocabulary(vocabulary);
    setVocabularyError(words.error);
    if (words.error !== undefined) {
      input.current?.focus();
      return;
    }

    sending.current = true;
    setSaving(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.updateProjectSettings(projectId, {
        speechLanguage: speech,
        summaryLanguage: summary,
        vocabulary: words.entries,
      }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      setSaved(result.value);
      fill(result.value);
      setSavedNotice(true);
    } else if (deniesProjectAccess(result.error)) {
      onAccessLost(result.error);
    } else if (result.error.code === 'invalid_vocabulary') {
      setVocabularyError(result.error.message);
      input.current?.focus();
    } else {
      setSaveError(result.error.message);
    }
  }

  return (
    <form
      className="project-form project-settings-form"
      noValidate
      onSubmit={(event) => void save(event)}
    >
      <div className="project-language-fields">
        <FormField
          label="Speech language"
          description="Language used to transcribe speech."
        >
          {(field) => (
            <Select
              {...field}
              name="speechLanguage"
              disabled={saving}
              value={speech}
              onChange={(event) => {
                setSpeech(
                  event.target.value as ProjectAiSettings['speechLanguage'],
                );
                clearFeedback();
              }}
            >
              {Object.entries(speechLanguages).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </FormField>
        <FormField
          label="Summary language"
          description="Language used to write summaries."
        >
          {(field) => (
            <Select
              {...field}
              name="summaryLanguage"
              disabled={saving}
              value={summary}
              onChange={(event) => {
                setSummary(
                  event.target.value as ProjectAiSettings['summaryLanguage'],
                );
                clearFeedback();
              }}
            >
              {Object.entries(summaryLanguages).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </FormField>
      </div>
      <FormField
        label="Vocabulary"
        description="Add names and technical terms, one per line. Use up to 200 unique entries of 100 characters each."
        error={vocabularyError && <span role="alert">{vocabularyError}</span>}
      >
        {(field) => (
          <textarea
            {...field}
            className="tm-textarea"
            ref={input}
            name="vocabulary"
            rows={5}
            dir="auto"
            spellCheck={false}
            autoComplete="off"
            value={vocabulary}
            readOnly={saving}
            onChange={(event) => {
              setVocabulary(event.target.value);
              setVocabularyError(undefined);
              clearFeedback();
            }}
          />
        )}
      </FormField>
      {saveError && (
        <p className="tm-field-error" role="alert">
          {saveError}
        </p>
      )}
      <div className="project-form-actions">
        {savedNotice && (
          <StatusIndicator tone="success" announce>
            Settings saved.
          </StatusIndicator>
        )}
        <Button disabled={!dirty || saving} onClick={() => fill(saved)}>
          Discard changes
        </Button>
        <Button
          type="submit"
          variant="primary"
          aria-disabled={!dirty}
          loading={saving}
        >
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
      </div>
    </form>
  );
}
