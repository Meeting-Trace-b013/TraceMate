import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { loadEnv } from 'electron-vite';

// Builds the internal beta installers of this operating system (ADR 045).
// Each installer is made on the system it is for: the native helpers need
// that system's own compiler.

const desktop = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const architectures = { darwin: 'arm64,x64', win32: 'x64' }[process.platform];
if (!architectures)
  throw new Error('Beta installers can be made on macOS and Windows only.');

const env = {
  ...process.env,
  ...loadEnv('beta', desktop),
  MAIN_VITE_BETA_MAC_SIGNED: process.env.TRACEMATE_MAC_SIGN_IDENTITY ? '1' : '',
};
// Electron-based IDEs can export this flag for their own helper processes.
delete env.ELECTRON_RUN_AS_NODE;

// A build without a valid server would ship an app that cannot connect.
const server = env.MAIN_VITE_BETA_API_ORIGIN ?? '';
const url = URL.parse(server);
if (url?.protocol !== 'https:' || url.origin !== server)
  throw new Error(
    'Set MAIN_VITE_BETA_API_ORIGIN to the HTTPS origin of the team server, in apps/desktop/.env.beta or the environment. See docs/development/INTERNAL_BETA.md.',
  );

function run(program, args, cwd = desktop) {
  execFileSync(process.execPath, [program, ...args], {
    cwd,
    env,
    stdio: 'inherit',
  });
}

/** The program behind a package's command. */
function bin(name, command) {
  const manifest = require.resolve(`${name}/package.json`);
  return join(dirname(manifest), require(manifest).bin[command]);
}

rmSync(join(desktop, 'beta-build'), { recursive: true, force: true });
run(bin('electron-vite', 'electron-vite'), [
  'build',
  '--mode',
  'beta',
  '--outDir',
  'beta-build/app',
]);
if (process.platform === 'win32') {
  // npm does not run install scripts here. This one only picks the 7-Zip
  // program for this processor from the package's own files.
  const winstaller = dirname(
    require.resolve('electron-winstaller/package.json'),
  );
  run(join(winstaller, 'script/select-7z-arch.js'), [], winstaller);
}
run(bin('@electron-forge/cli', 'electron-forge'), [
  'make',
  `--arch=${architectures}`,
]);
