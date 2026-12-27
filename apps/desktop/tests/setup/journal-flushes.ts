import { DatabaseSync } from 'node:sqlite';

/**
 * The recording journal waits for the disk several times on every commit
 * (`PRAGMA synchronous = EXTRA`), so that a power cut loses nothing. No test can
 * cut the power, but each one pays for the wait: 16 to 28 ms a commit on a
 * hosted Windows runner, which took tests with dozens of commits past the 5 s
 * limit. Here the journal keeps its transactions, locks and files and only skips
 * the wait.
 *
 * The app is unchanged, and recording-database.test.ts checks what it asks for.
 * The crash fixtures run in their own process without this file.
 */
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  exec.call(this, sql);
  if (/PRAGMA synchronous\b/u.test(sql))
    exec.call(this, 'PRAGMA synchronous = OFF');
};
