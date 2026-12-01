import { execSync } from 'node:child_process';
import './setup-env.js';
import { ensureTestDatabase } from './utils/test-database.js';

/**
 * Runs once before the e2e suite: makes sure the test database exists and
 * has every migration applied, exactly as `prisma migrate deploy` does in
 * production.
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.DATABASE_URL!;
  await ensureTestDatabase(url);
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: url },
  });
}
