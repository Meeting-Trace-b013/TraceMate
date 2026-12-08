import { defineConfig } from 'electron-vite';

// Electron-based IDEs can export this flag for their own helper processes.
delete process.env.ELECTRON_RUN_AS_NODE;

const rendererHost = '127.0.0.1';
const rendererPort = 5173;

export default defineConfig({
  main: {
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
