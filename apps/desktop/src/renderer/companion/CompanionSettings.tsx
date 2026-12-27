import { useEffect, useState } from 'react';
import { Button, Checkbox, StatusIndicator } from '../ui';
import { BlipFigure } from './BlipFigure';
import { expressions, asleepPose } from './poses';
import {
  companionPreferences,
  useCompanionPreferences,
  type CompanionPreferenceStore,
} from './preferences';
import './companion.css';

const reducedMotion = '(prefers-reduced-motion: reduce)';

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.(reducedMotion).matches ?? false,
  );
  useEffect(() => {
    const query = window.matchMedia?.(reducedMotion);
    if (!query) return undefined;
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

/** Settings → Companion. Each choice applies at once and stays on this computer. */
export function CompanionSettings({
  preferences = companionPreferences,
}: {
  preferences?: CompanionPreferenceStore;
}) {
  const { enabled, spontaneous, games, spot } =
    useCompanionPreferences(preferences);
  const reduced = useReducedMotion();
  const [wasReset, setWasReset] = useState(false);

  return (
    <section className="companion-settings" aria-labelledby="companion-title">
      <div className="companion-settings-head">
        <div>
          <h2 id="companion-title">Companion</h2>
          <p>
            BLIP keeps you company and shows what TraceMate is doing. It never
            listens to your microphone, and it cannot change anything in your
            projects.
          </p>
        </div>
        <BlipFigure
          key={enabled ? 'awake' : 'asleep'}
          pose={enabled ? expressions.curious : asleepPose}
        />
      </div>
      {reduced && (
        <p className="companion-settings-note">
          Your computer asks for reduced motion, so BLIP stands still. It does
          not play by itself, and mini-games are off.
        </p>
      )}
      <ul className="companion-settings-rows">
        <li>
          <Checkbox
            checked={enabled}
            onChange={(event) =>
              preferences.set({ enabled: event.target.checked })
            }
          >
            Show BLIP
          </Checkbox>
          <p>Drag BLIP to move it, or select it and use the arrow keys.</p>
        </li>
        <li>
          <Checkbox
            checked={spontaneous}
            disabled={!enabled}
            onChange={(event) =>
              preferences.set({ spontaneous: event.target.checked })
            }
          >
            Spontaneous animations
          </Checkbox>
          <p>
            Now and then BLIP walks around or sits on a card. It never does this
            during a meeting.
          </p>
        </li>
        <li>
          <Checkbox
            checked={games}
            disabled={!enabled}
            onChange={(event) =>
              preferences.set({ games: event.target.checked })
            }
          >
            Mini-games
          </Checkbox>
          <p>Select BLIP, then Play catch. Escape ends the game.</p>
        </li>
      </ul>
      <div className="companion-settings-actions">
        <Button
          disabled={!enabled}
          onClick={() => {
            preferences.set({ spot: null });
            setWasReset(true);
          }}
        >
          Reset position
        </Button>
        <div role="status">
          {wasReset && spot === null && (
            <StatusIndicator tone="success">
              BLIP is back in its corner.
            </StatusIndicator>
          )}
        </div>
      </div>
    </section>
  );
}
