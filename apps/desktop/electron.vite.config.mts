import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'electron-vite';

// Electron-based IDEs can export this flag for their own helper processes.
delete process.env.ELECTRON_RUN_AS_NODE;

const rendererHost = '127.0.0.1';
const rendererPort = 5173;

export default defineConfig({
  main: {
    plugins:
      process.platform === 'darwin'
        ? [
            {
              name: 'tracemate-macos-system-mute',
              writeBundle({ dir }) {
                if (!dir)
                  throw new Error(
                    'The macOS mute helper needs a build directory.',
                  );
                execFileSync(
                  'xcrun',
                  [
                    'clang',
                    '-std=c11',
                    '-fblocks',
                    '-O2',
                    '-Wall',
                    '-Wextra',
                    '-Werror',
                    '-mmacosx-version-min=12.0',
                    '-arch',
                    process.arch === 'x64' ? 'x86_64' : process.arch,
                    fileURLToPath(
                      new URL('./native/macos-system-mute.c', import.meta.url),
                    ),
                    '-framework',
                    'CoreAudio',
                    '-o',
                    join(dir, 'tracemate-macos-mute'),
                  ],
                  { stdio: 'inherit' },
                );
              },
            },
          ]
        : [],
    build: {
      externalizeDeps: {
        exclude: ['@tracemate/contracts', '@tracemate/shared'],
      },
    },
  },
  preload: { build: { externalizeDeps: false } },
  renderer: {
    build: { minify: true },
    server: { host: rendererHost, port: rendererPort, strictPort: true },
    plugins: [
      {
        name: 'tracemate-dev-csp',
        transformIndexHtml(html, { server }) {
          if (!server) return html;

          return html
            .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
            .replace(
              "connect-src 'none'",
              `connect-src 'self' ws://${rendererHost}:${rendererPort}`,
            );
        },
      },
    ],
  },
});
