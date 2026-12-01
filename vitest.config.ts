import { defineConfig } from 'vitest/config';

/** Unit tests: `*.spec.ts` next to the code in src/. No external services. */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['src/**/*.spec.ts'],
    setupFiles: ['./test/setup-env.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/main.ts', 'src/generated/**', 'src/**/*.d.ts'],
    },
  },
});
