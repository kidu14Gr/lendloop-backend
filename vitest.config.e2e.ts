import { defineConfig } from 'vitest/config';

/**
 * E2E tests: boot the real app over HTTP against real Postgres + Redis
 * (`docker compose up -d`). The test database (`*_test`) is created and
 * migrated automatically by test/global-setup.ts.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    setupFiles: ['./test/setup-env.ts'],
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
