import { expect, it, vi } from 'vitest';
import { createOrderlyQuit } from '../src/main/orderly-quit';

/**
 * Electron's own rule: a quit counts only until the `before-quit` event that
 * is being handled ends as prevented.
 */
function electronApp(seal: () => Promise<unknown>) {
  let exited = false;
  let handling = false;
  const deferred: (() => void)[] = [];
  const quit = vi.fn(() => {
    let prevented = false;
    const nested = handling;
    handling = true;
    beforeQuit({ preventDefault: () => (prevented = true) });
    handling = nested;
    // A quit nested in another event is forgotten when that event ends.
    if (!prevented && !nested) exited = true;
  });
  const beforeQuit = createOrderlyQuit({
    seal,
    quit,
    defer: (callback) => deferred.push(callback),
  });
  return {
    quit,
    exited: () => exited,
    nextTurn: () => deferred.splice(0).forEach((callback) => callback()),
  };
}

it('quits only after the open work is saved', async () => {
  let finish = () => {};
  const seal = vi.fn(
    () => new Promise<void>((resolve) => (finish = () => resolve())),
  );
  const app = electronApp(seal);
  app.quit();
  app.quit();
  app.nextTurn();
  expect(app.exited()).toBe(false);
  expect(seal).toHaveBeenCalledOnce();

  finish();
  await vi.waitFor(() => {
    app.nextTurn();
    expect(app.exited()).toBe(true);
  });
});

it('never quits again inside the event that it is holding', async () => {
  const app = electronApp(async () => undefined);
  app.quit();
  // Everything that settles before the next turn has settled.
  await new Promise((resolve) => setTimeout(resolve));
  expect(app.quit).toHaveBeenCalledOnce();
  app.nextTurn();
  expect(app.quit).toHaveBeenCalledTimes(2);
  expect(app.exited()).toBe(true);
});

it('quits although saving failed', async () => {
  const app = electronApp(() => Promise.reject(new Error('disk full')));
  app.quit();
  await new Promise((resolve) => setTimeout(resolve));
  app.nextTurn();
  expect(app.exited()).toBe(true);
});
