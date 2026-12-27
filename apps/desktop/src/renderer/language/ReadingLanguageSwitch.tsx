import type { ItemTitles, SummaryLanguageTag } from '@tracemate/contracts';
import { useId } from 'react';
import { languageName } from '../meetings/results-model';
import { Button } from '../ui';
import type { ReadingLanguage } from './reading-language';
import './reading-language.css';

const languages: SummaryLanguageTag[] = ['ar', 'en'];

/**
 * Changes the language of the titles for this person only (ADR 041). It is
 * shown once a title on the page exists in both languages.
 */
export function ReadingLanguageSwitch({
  reading,
  titled,
}: {
  reading: ReadingLanguage;
  titled: readonly { titles?: ItemTitles | null }[];
}) {
  const labelId = useId();
  if (!titled.some((value) => value.titles)) return null;
  return (
    <div className="reading-language">
      <div
        className="reading-language-choices"
        role="group"
        aria-labelledby={labelId}
      >
        <span id={labelId} className="task-meta">
          Title language
        </span>
        {languages.map((language) => (
          <Button
            key={language}
            aria-pressed={reading.language === language}
            loading={reading.saving === language}
            onClick={() => {
              if (reading.language !== language) reading.change(language);
            }}
          >
            {languageName(language)}
          </Button>
        ))}
      </div>
      {reading.error && (
        <p className="tm-field-error" role="alert">
          {reading.error}
        </p>
      )}
    </div>
  );
}
