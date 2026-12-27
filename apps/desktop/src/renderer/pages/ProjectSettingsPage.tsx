import type { Project, ProjectAiSettings } from '@tracemate/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { parseVocabulary } from '../projects/project-fields';
import {
  ArchiveProjectDialog,
  DeleteProjectDialog,
} from '../projects/ProjectLifecycleDialogs';
import {
  deniesProjectAccess,
  runProjectRequest,
} from '../projects/project-requests';
import {
  Button,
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
  | { status: 'ready'; project: Project }
  | { status: 'error'; error: DesktopError };

/**
 * The Leader's project settings: the AI settings, and closing the project by
 * archiving or deleting it (FR-050). An archived project's settings are
 * read-only; it offers Reopen instead of Archive.
 */
export function ProjectSettingsPage({
  controller,
  projectId,
  onDeleted,
  onArchived,
  onReopened,
}: {
  controller: AuthController;
  projectId: string;
  onDeleted: (project: Project) => void;
  onArchived: (project: Project) => void;
  onReopened: (project: Project) => void;
}) {
  const [state, setState] = useState<SettingsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [closing, setClosing] = useState<'archive' | 'delete' | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string>();
  const sendingReopen = useRef(false);

  async function reopen(project: Project) {
    if (sendingReopen.current) return;
    sendingReopen.current = true;
    setReopening(true);
    setReopenError(undefined);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.reopenProject(project.id),
    );
    sendingReopen.current = false;
    setReopening(false);
    if (result.ok) {
      setState({ status: 'ready', project: result.value });
      onReopened(result.value);
    } else setReopenError(result.error.message);
  }

  useEffect(() => {
    let active = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.getProject(projectId),
    ).then((result) => {
      if (!active) return;
      setState(
        result.ok
          ? { status: 'ready', project: result.value }
          : { status: 'error', error: result.error },
      );
    });
    return () => {
      active = false;
    };
  }, [controller, projectId, attempt]);

  const project = state.status === 'ready' ? state.project : null;
  const archived = project?.archivedAt != null;

  return (
    <>
      <PageHeader title="Project settings" id="project-settings-title" />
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
        {project && (
          <SettingsForm
            key={archived ? 'archived' : 'open'}
            controller={controller}
            projectId={projectId}
            settings={project.aiSettings}
            readOnly={archived}
            onAccessLost={(error) => setState({ status: 'error', error })}
          />
        )}
      </section>
      {project && (
        <section
          className="project-section project-closing"
          aria-labelledby="project-closing-title"
        >
          <h2 id="project-closing-title" className="project-section-title">
            Close the project
          </h2>
          <ul className="project-closing-rows">
            <li>
              {archived ? (
                <>
                  <div>
                    <h3>Reopen project</h3>
                    <p>
                      Members see the project again, and everyone can change it
                      as before.
                    </p>
                    {reopenError && (
                      <p className="tm-field-error" role="alert">
                        {reopenError}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="primary"
                    loading={reopening}
                    onClick={() => void reopen(project)}
                  >
                    {reopening ? 'Reopening…' : 'Reopen project'}
                  </Button>
                </>
              ) : (
                <>
                  <div>
                    <h3>Archive project</h3>
                    <p>
                      Keep everything, but make it read-only and hide it from
                      members. You can reopen it at any time.
                    </p>
                  </div>
                  <Button onClick={() => setClosing('archive')}>
                    Archive project
                  </Button>
                </>
              )}
            </li>
            <li>
              <div>
                <h3>Delete project</h3>
                <p>
                  Permanently delete every meeting, recording, transcript and
                  task, for everyone.
                </p>
              </div>
              <Button variant="danger" onClick={() => setClosing('delete')}>
                Delete project
              </Button>
            </li>
          </ul>
        </section>
      )}
      {project && closing === 'archive' && (
        <ArchiveProjectDialog
          project={project}
          controller={controller}
          onArchived={(next) => {
            setClosing(null);
            onArchived(next);
          }}
          onDismiss={() => setClosing(null)}
        />
      )}
      {project && closing === 'delete' && (
        <DeleteProjectDialog
          project={project}
          controller={controller}
          onDeleted={(gone) => {
            setClosing(null);
            onDeleted(gone);
          }}
          onDismiss={() => setClosing(null)}
        />
      )}
    </>
  );
}

function SettingsForm({
  controller,
  projectId,
  settings,
  readOnly,
  onAccessLost,
}: {
  controller: AuthController;
  projectId: string;
  settings: ProjectAiSettings;
  /** An archived project's settings are shown, not changed (FR-050). */
  readOnly: boolean;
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
              disabled={saving || readOnly}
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
          description="Used for summaries and titles until a person chooses their own language."
        >
          {(field) => (
            <Select
              {...field}
              name="summaryLanguage"
              disabled={saving || readOnly}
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
            readOnly={saving || readOnly}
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
      {!readOnly && (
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
      )}
    </form>
  );
}
