interface OrderlyQuitOptions {
  /** Saves what is open. A failure must not keep the app running. */
  seal(): Promise<unknown>;
  quit(): void;
  /** Runs a callback after the current event has been handled. */
  defer?(callback: () => void): void;
}

/**
 * Handles `before-quit`: holds the first quit until `seal` is done, then quits.
 *
 * The second quit waits for the next turn of the event loop. With nothing to
 * save, `seal` settles while Electron is still handling the first quit. A quit
 * requested then is forgotten once the first one ends as prevented: the window
 * closes, but on macOS the app keeps running with its journal closed, so the
 * next start cannot record and a downloaded update is never installed.
 */
export function createOrderlyQuit({
  seal,
  quit,
  defer = (callback) => void setImmediate(callback),
}: OrderlyQuitOptions): (event: { preventDefault(): void }) => void {
  let quitting = false;
  let sealed = false;
  return (event) => {
    if (sealed) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void seal()
      .catch(() => undefined)
      .finally(() => {
        sealed = true;
        defer(quit);
      });
  };
}
