import { readDatabaseConfig } from '../../config/database.js';
import { createDatabase } from '../../db/connection.js';
import { isNewPassword, normalizeEmail } from './inputs.js';
import { resetPassword } from './store.js';

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error('Provide the new password through standard input.');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 74)
      throw new Error(
        'The new password does not meet the account password policy.',
      );
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes))
    throw new Error('The new password must use UTF-8.');
  return text.replace(/\r?\n$/u, '');
}

async function main() {
  const [emailArgument, ...extra] = process.argv.slice(2);
  const email = normalizeEmail(emailArgument);
  if (!email || extra.length)
    throw new Error(
      'Usage: npm run auth:reset-password -- account@example.test',
    );
  const config = readDatabaseConfig();
  if (!config)
    throw new Error('DATABASE_URL is required to reset an account password.');
  const password = await readPassword();
  if (!isNewPassword(password))
    throw new Error(
      'The new password does not meet the account password policy.',
    );

  let updated: boolean;
  try {
    const database = createDatabase(config, () => {});
    try {
      updated = await resetPassword(database, email, password);
    } finally {
      await database.$client.end();
    }
  } catch {
    throw new Error(
      'Password reset failed. Check the database connection and migrations.',
    );
  }
  if (!updated) throw new Error('Account not found.');

  console.log('Password reset. Existing sessions are revoked.');
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Password reset failed.',
  );
  process.exitCode = 1;
}
