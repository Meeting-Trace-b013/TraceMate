import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'apps/api/tests/database.integration.ts',
      'apps/api/tests/projects.integration.ts',
      'apps/api/tests/meetings.integration.ts',
      'apps/api/tests/presence.integration.ts',
      'apps/api/tests/recordings.integration.ts',
      'apps/api/tests/processing.integration.ts',
    ],
  },
});
