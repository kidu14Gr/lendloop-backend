import { defineConfig } from 'vitest/config';

/** E2E tests: boot the real app over HTTP. From Phase 2 on they need Postgres/Redis (docker compose). */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    setupFiles: ['./test/setup-env.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
