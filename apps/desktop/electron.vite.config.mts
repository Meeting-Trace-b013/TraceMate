import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'electron-vite';

// Electron-based IDEs can export this flag for their own helper processes.
delete process.env.ELECTRON_RUN_AS_NODE;

const rendererHost = '127.0.0.1';
const rendererPort = 5173;

/** `npm run beta:make` builds with this mode (ADR 045). */
const isBeta = (command: string, mode: string) =>
  command === 'build' && mode === 'beta';

/** One beta build serves the Apple silicon and the Intel installer. */
function macArchitectures(beta: boolean): string[] {
  const own = process.arch === 'x64' ? 'x86_64' : process.arch;
  return (beta ? ['arm64', 'x86_64'] : [own]).flatMap((name) => [
    '-arch',
    name,
  ]);
}

export default defineConfig(({ command, mode }) => ({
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
                    ...macArchitectures(isBeta(command, mode)),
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
                if (
                  isBeta(command, mode) ||
                  (command === 'serve' &&
                    process.env.TRACEMATE_DEV_ZOOM_AX === '1')
                ) {
                  execFileSync(
                    'xcrun',
                    [
                      'clang',
                      '-fobjc-arc',
                      '-O2',
                      '-Wall',
                      '-Wextra',
                      '-Werror',
                      '-mmacosx-version-min=12.0',
                      ...macArchitectures(isBeta(command, mode)),
                      fileURLToPath(
                        new URL('./native/macos-zoom-mute.m', import.meta.url),
                      ),
                      '-framework',
                      'AppKit',
                      '-framework',
                      'ApplicationServices',
                      '-framework',
                      'Security',
                      '-o',
                      join(dir, 'tracemate-macos-zoom-mute'),
                    ],
                    { stdio: 'inherit' },
                  );
                }
              },
            },
          ]
        : process.platform === 'win32'
          ? [
              {
                name: 'tracemate-windows-system-mute',
                writeBundle({ dir }) {
                  if (!dir)
                    throw new Error(
                      'The Windows mute helper needs a build directory.',
                    );
                  // The C# 5 compiler ships with .NET Framework 4.8 in
                  // Windows 10 and 11, so no SDK is needed. ADR 002.
                  const framework = join(
                    process.env.SystemRoot ?? 'C:\\Windows',
                    'Microsoft.NET',
                    'Framework64',
                    'v4.0.30319',
                  );
                  const compilerFlags = [
                    '-nologo',
                    '-noconfig',
                    '-warnaserror+',
                    '-optimize+',
                    '-target:exe',
                    '-platform:anycpu',
                  ];
                  execFileSync(
                    join(framework, 'csc.exe'),
                    [
                      ...compilerFlags,
                      `-out:${join(dir, 'tracemate-windows-mute.exe')}`,
                      fileURLToPath(
                        new URL(
                          './native/windows-system-mute.cs',
                          import.meta.url,
                        ),
                      ),
                    ],
                    { stdio: 'inherit' },
                  );
                  // The Zoom Desktop check is for development and the internal
                  // beta (ADR 045). No other build contains this helper.
                  if (
                    isBeta(command, mode) ||
                    (command === 'serve' &&
                      process.env.TRACEMATE_DEV_ZOOM_MSAA === '1')
                  ) {
                    execFileSync(
                      join(framework, 'csc.exe'),
                      [
                        ...compilerFlags,
                        `-r:${join(framework, 'System.dll')}`,
                        `-r:${join(framework, 'Accessibility.dll')}`,
                        `-out:${join(dir, 'tracemate-windows-zoom-mute.exe')}`,
                        fileURLToPath(
                          new URL(
                            './native/windows-zoom-mute.cs',
                            import.meta.url,
                          ),
                        ),
                      ],
                      { stdio: 'inherit' },
                    );
                  }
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
}));
