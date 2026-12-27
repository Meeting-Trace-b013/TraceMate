import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['apps/desktop/tests/setup/journal-flushes.ts'],
  },
});
