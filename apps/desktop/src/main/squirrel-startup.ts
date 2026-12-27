import { spawn } from 'node:child_process';
import { win32 } from 'node:path';

const shortcutCommands: Readonly<Record<string, string | null>> = {
  '--squirrel-install': '--createShortcut',
  '--squirrel-updated': '--createShortcut',
  '--squirrel-uninstall': '--removeShortcut',
  '--squirrel-obsolete': null,
};

interface SquirrelStart {
  platform: NodeJS.Platform;
  argv: readonly string[];
  execPath: string;
  /** Runs Update.exe and calls `done` once it ended or could not start. */
  run?(command: string, args: string[], done: () => void): void;
  quit(): void;
}

function runDetached(command: string, args: string[], done: () => void): void {
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.once('error', done);
  child.once('close', done);
}

/**
 * The Windows installer starts the app with one of these switches to manage
 * its shortcuts. Such a start must open no window and touch no recording.
 * Returns true when it handled one.
 */
export function handleSquirrelStart({
  platform,
  argv,
  execPath,
  run = runDetached,
  quit,
}: SquirrelStart): boolean {
  const event = argv[1] ?? '';
  if (platform !== 'win32' || !Object.hasOwn(shortcutCommands, event))
    return false;
  const command = shortcutCommands[event];
  if (command)
    run(
      win32.join(win32.dirname(execPath), '..', 'Update.exe'),
      [command, win32.basename(execPath)],
      quit,
    );
  else quit();
  return true;
}
