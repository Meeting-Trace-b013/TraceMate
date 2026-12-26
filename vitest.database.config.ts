import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each file creates its own disposable databases and hashes passwords with
    // bcrypt (cost 12), so running them side by side on a small machine pushes
    // the slowest tests past the default 5 s timeout. One file at a time is
    // slower in total (about 4 minutes) and stays green at the default timeouts.
    fileParallelism: false,
    include: [
      'apps/api/tests/database.integration.ts',
      'apps/api/tests/projects.integration.ts',
      'apps/api/tests/meetings.integration.ts',
      'apps/api/tests/presence.integration.ts',
      'apps/api/tests/roster.integration.ts',
      'apps/api/tests/attendance.integration.ts',
      'apps/api/tests/host-change.integration.ts',
      'apps/api/tests/meeting-deletion.integration.ts',
      'apps/api/tests/recordings.integration.ts',
      'apps/api/tests/clock.integration.ts',
      'apps/api/tests/processing.integration.ts',
      'apps/api/tests/reviews.integration.ts',
      'apps/api/tests/tasks.integration.ts',
      'apps/api/tests/results-schema.integration.ts',
      'apps/api/tests/results-read.integration.ts',
      'apps/api/tests/worker-api.integration.ts',
      'apps/api/tests/worker-audio.integration.ts',
      'apps/api/tests/events.integration.ts',
      'apps/api/tests/agreements.integration.ts',
      'apps/api/tests/account-consent.integration.ts',
      'apps/desktop/tests/recording-timeline.integration.ts',
    ],
  },
});
