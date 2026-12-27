import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Button } from '../ui';
import { BlipFigure, type BlipFigureHandle } from './BlipFigure';
import {
  createCompanionEngine,
  type CompanionEngine,
  type CompanionView,
} from './engine';
import type { CompanionHub } from './link';
import type { CompanionPreferenceStore } from './preferences';
import './companion.css';

const step = 24;
const bigStep = 96;
/** How long the small menu stays after a click on BLIP. */
const menuMs = 5_000;

const arrows: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * BLIP on the page: the drawing, a button over its body and the mini-game.
 * The engine moves everything without React renders. The layer itself lets
 * every click through, and only the button over BLIP's body takes any.
 */
export function Companion({
  hub,
  preferences,
}: {
  hub: CompanionHub;
  preferences: CompanionPreferenceStore;
}) {
  const body = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const spark = useRef<HTMLButtonElement>(null);
  const figure = useRef<BlipFigureHandle>(null);
  const engine = useRef<CompanionEngine | null>(null);
  const carried = useRef(false);
  const [view, setView] = useState<CompanionView | null>(null);
  const [menu, setMenu] = useState(0);
  const hintId = useId();

  useEffect(() => {
    if (!body.current || !handle.current || !spark.current || !figure.current)
      return undefined;
    const created = createCompanionEngine({
      window,
      hub,
      preferences,
      elements: {
        body: body.current,
        handle: handle.current,
        spark: spark.current,
        figure: figure.current,
      },
    });
    engine.current = created;
    setView(created.getView());
    const stop = created.subscribe(() => setView(created.getView()));
    return () => {
      stop();
      created.destroy();
      engine.current = null;
    };
  }, [hub, preferences]);

  const playing = !!view?.game;
  const showMenu =
    menu > 0 && !!view?.canPlay && view.mode !== 'moving' && !view.result;

  useEffect(() => {
    if (menu === 0) return undefined;
    const timer = window.setTimeout(() => {
      // Never take the menu away from someone who is in it.
      if (!body.current?.querySelector('.companion-menu:focus-within'))
        setMenu(0);
    }, menuMs);
    return () => window.clearTimeout(timer);
  }, [menu]);

  // The button that started the game is gone, so the spark takes the focus,
  // and gives it back at the end. Enter on the spark catches it.
  const wasPlaying = useRef(false);
  useEffect(() => {
    if (playing && !wasPlaying.current)
      spark.current?.focus({ preventScroll: true });
    if (!playing && wasPlaying.current) {
      const { activeElement } = document;
      if (!activeElement || activeElement === document.body)
        handle.current?.focus({ preventScroll: true });
    }
    wasPlaying.current = playing;
  }, [playing]);

  function onPointerDown(event: PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0) return;
    carried.current = false;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    engine.current?.press({ x: event.clientX, y: event.clientY });
  }

  function onPointerEnd(): void {
    carried.current = engine.current?.release() ?? false;
    if (carried.current) setMenu(0);
  }

  function onKeyDown(event: KeyboardEvent): void {
    const arrow = arrows[event.key];
    if (!arrow || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const distance = event.shiftKey ? bigStep : step;
    engine.current?.nudge(arrow[0] * distance, arrow[1] * distance);
  }

  return (
    <div className="companion" data-companion="" data-mode={view?.mode}>
      <div ref={body} className="companion-body" data-side={view?.side}>
        <BlipFigure ref={figure} />
        <button
          ref={handle}
          type="button"
          className="companion-handle"
          aria-label="BLIP, your companion"
          aria-describedby={hintId}
          onPointerDown={onPointerDown}
          onPointerMove={(event) =>
            engine.current?.dragTo({ x: event.clientX, y: event.clientY })
          }
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onClick={() => {
            // The click that ends a drag is not a click on BLIP.
            if (carried.current) {
              carried.current = false;
              return;
            }
            engine.current?.poke();
            setMenu((count) => count + 1);
          }}
          onKeyDown={onKeyDown}
        />
        <span id={hintId} hidden>
          Press Enter to say hello. Use the arrow keys to move BLIP.
        </span>
        {showMenu && (
          <div className="companion-menu">
            <Button
              onClick={() => {
                setMenu(0);
                engine.current?.play();
              }}
            >
              Play catch
            </Button>
          </div>
        )}
        <p className="companion-result" role="status">
          {view?.result && resultText(view.result)}
        </p>
      </div>
      <button
        ref={spark}
        type="button"
        className="companion-spark"
        aria-label="Catch the spark"
        hidden={!playing}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          engine.current?.catchSpark();
        }}
        onClick={(event) => {
          // A pointer already caught it on the way down.
          if (event.detail === 0) engine.current?.catchSpark();
        }}
      />
      {view?.game && (
        <div
          className="companion-score"
          role="group"
          aria-label="Catch the spark"
        >
          <span>
            You <strong>{view.game.player}</strong>
          </span>
          <span>
            BLIP <strong>{view.game.blip}</strong>
          </span>
          <span className="companion-score-time">
            {view.game.secondsLeft} s
          </span>
          <Button variant="ghost" onClick={() => engine.current?.stopGame()}>
            Stop
          </Button>
        </div>
      )}
    </div>
  );
}

function resultText({
  player,
  blip,
}: {
  player: number;
  blip: number;
}): string {
  const score = `You ${player}, BLIP ${blip}.`;
  if (player > blip) return `${score} You win!`;
  return player === blip ? `${score} A draw!` : `${score} BLIP wins!`;
}
