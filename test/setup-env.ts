// Minimal valid environment for tests; real values come from CI/.env when present.
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??=
  'postgresql://lendloop:lendloop@localhost:5432/lendloop_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';
