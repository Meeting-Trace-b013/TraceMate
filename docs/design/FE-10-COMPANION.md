# FE-10 · BLIP, the companion

**Branch** `feature/blip-companion` from `dev` at `076aeff` · 27 December 2026 · Implemented ([FR-051](../requirements/SRS.md#fr-051)).

## Scope

BLIP is a small pixel-art companion that lives on top of the signed-in workspace. It follows the character model sheet that the project's author approved on 27 December 2026: the silhouette, the eight poses and the palette. It walks, leaps, sits, sleeps, can be carried, and shows what TraceMate is doing. It can be turned off.

BLIP is decoration that listens. It never reports the only sign of a state: every state it shows is already in the page's own words. Recording, consent, Smart Mute, processing, the preload bridge, main and the API are unchanged. The TraceMate wordmark and app icon are unchanged.

## How it is built

Everything lives in [`renderer/companion/`](../../apps/desktop/src/renderer/companion/index.ts).

| Part                                                                                                                                         | Does                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`link.ts`](../../apps/desktop/src/renderer/companion/link.ts)                                                                               | The one-way link. Views report conditions and moments and offer elements by name. Nothing comes back, so BLIP cannot change the app.               |
| [`machine.ts`](../../apps/desktop/src/renderer/companion/machine.ts)                                                                         | What BLIP does, as a pure state machine: resting, moving, perched, pointing, reacting, held, asleep, playing.                                      |
| [`placement.ts`](../../apps/desktop/src/renderer/companion/placement.ts), [`travel.ts`](../../apps/desktop/src/renderer/companion/travel.ts) | Where BLIP may be, and how it gets there.                                                                                                          |
| [`poses.ts`](../../apps/desktop/src/renderer/companion/poses.ts), [`rig.ts`](../../apps/desktop/src/renderer/companion/rig.ts)               | The expressions, and one spring for each eye, brow, arm, leg and loose pixel, so parts move independently and a new pose can interrupt an old one. |
| [`BlipFigure.tsx`](../../apps/desktop/src/renderer/companion/BlipFigure.tsx)                                                                 | The drawing: SVG paths on a pixel grid, sharp at every scale. It also draws still poses for the settings and the showcase.                         |
| [`engine.ts`](../../apps/desktop/src/renderer/companion/engine.ts)                                                                           | The only part with a clock. It writes transforms straight to the elements, so moving BLIP renders no React component.                              |
| [`Companion.tsx`](../../apps/desktop/src/renderer/companion/Companion.tsx)                                                                   | The layer: a button over BLIP's body, its small menu and the mini-game. An error boundary removes BLIP if it fails and leaves the workspace.       |

A new event needs one hook in the view that already holds the state: `useCompanionCondition`, `useCompanionChange`, `useCompanionMoments` or `useCompanionAnchor`.

## What it shows

| In the app                               | BLIP                                                             |
| ---------------------------------------- | ---------------------------------------------------------------- |
| In a live meeting                        | Listens, in its own place                                        |
| This device records                      | Holds a pixel microphone. The coral pixels beat at a fixed pace. |
| Recording paused, by a mute or otherwise | Quiet                                                            |
| The meeting ends                         | Celebrates the finished work                                     |
| A processing job runs, succeeds or fails | Thinks, celebrates or comforts                                   |
| This person completes a task             | Runs to its card and celebrates on it                            |
| Suggestions wait for review              | Points once at Insights                                          |
| Another page opens                       | A short reaction that depends on the page                        |
| Click, drag, shake and drop              | Giggles, teases or startles; dangles from its hand; gets dizzy   |

During a meeting BLIP stays in its place, starts nothing by itself and offers no game. It never opens the microphone and has no access to audio or levels.

## Staying out of the way

- The layer lets every pointer event through. Only the button over BLIP's body takes any.
- Every 600 ms BLIP looks for controls under it and moves to the nearest clear place. A place it has to choose also avoids text, and so does its first corner until someone moves it: once scrolling has stopped, BLIP steps off words that came to rest under it. While it crosses a control, or when no place is clear, clicks go through it to the control.
- BLIP never sends a click, a key or a request. A test completes a task under BLIP and checks that no control was pressed.
- A dialog opens above BLIP, because native dialogs use the browser's top layer.
- Its place is stored as a share of the window, so it stays inside after a resize. Below 720 px it is drawn at 80%.

Where someone put BLIP, it can stand over text that scrolls beneath it. Scrolling, dragging BLIP or turning it off uncovers the text.

## Tempo

BLIP draws at 60 frames a second while something moves, 24 while calm and 12 asleep. It draws nothing while the window is hidden, and stops within 1.6 seconds after the window loses focus. After 2.5 minutes without input it falls asleep.

With reduced motion every pose is a still, BLIP does not walk or start anything by itself, and mini-games are off. It still changes pose for what the app reports.

## Keyboard and assistive technology

BLIP is one button, last in the tab order, named "BLIP, your companion". Enter greets it. The arrow keys move it by 24 px and with Shift by 96 px, as the alternative to dragging. In **Play catch** the focus moves to the spark, Enter catches it, Escape ends the game and the focus returns. The drawing is hidden from assistive technology, and only a game's score is announced.

## Settings

**App settings** is a new page for every role, opened from the account menu. The existing Settings page belongs to a project and its Leader. Its **Companion** section turns BLIP, spontaneous animations and mini-games on or off and resets the position. The choices stay in `localStorage` on this computer, under `tracemate.companion`.

## Colors

`#173352`, `#2F5F95`, `#FF5A5F`, `#00D2FF` and white come from the approved sheet. They are BLIP's own ([`sprite.ts`](../../apps/desktop/src/renderer/companion/sprite.ts)) and are not interface tokens. No text uses them.

## Verification

Environment: macOS, Node 24, Electron 45. The production renderer bundle ran in an offscreen Electron window with the sandbox, context isolation and the shipped content policy, against a fake preload bridge with invented data. The scenarios marked with a star ran on the Vite development build of the same code.

| Check                                        | Result                                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Opening pages, waiting reviews               | Passed. BLIP reacts, stays off controls and points once at Insights.                                                              |
| Joining a meeting, and its end               | Passed. BLIP steps off the consent text, listens, and celebrates the end.                                                         |
| AI processing, then results                  | Passed. BLIP thinks, then celebrates.                                                                                             |
| Completing a task                            | Passed. BLIP reached the card 2.3 s after the save, celebrated on it and went home. The dialog opened above BLIP.                 |
| Click, drag, drop \*                         | Passed. The place was kept after a reload.                                                                                        |
| Strolling, sitting on a card, the sidebar \* | Passed at 1500 × 900 and 1100 × 760.                                                                                              |
| Falling asleep and waking \*                 | Passed.                                                                                                                           |
| Mini-game with pointer and keyboard \*       | Passed. The focus returned to BLIP.                                                                                               |
| Keyboard only                                | Passed. BLIP takes the focus, greets on Enter and moves with the arrow keys.                                                      |
| 360 × 440, resizing, 1600 × 1000, 200% zoom  | Passed. BLIP stayed inside the window.                                                                                            |
| Reduced motion \*                            | Passed. One frame in four seconds, no travel, no game.                                                                            |
| Cost at rest                                 | The main thread was busy 2.5% of the time with BLIP and 0.05% without it, over six seconds of software rendering on one computer. |

Not checked: Windows, a screen reader, the app with its real main process and server, and a live meeting with a real recording. The recording and paused poses are covered by the [event tests](../../apps/desktop/tests/companion-events.test.tsx) and the showcase only.

**Captures.** [Model sheet](baseline/fe-10/model-sheet.png), [completed task](baseline/fe-10/task-completed-900x608.png), [meeting room](baseline/fe-10/meeting-room-900x608.png), [App settings](baseline/fe-10/app-settings-900x608.png), [Projects at 360 × 440](baseline/fe-10/projects-360x440.png).
