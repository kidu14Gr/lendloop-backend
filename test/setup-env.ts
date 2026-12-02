// Minimal valid environment for tests; real values come from CI/.env when present.
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??=
  'postgresql://lendloop:lendloop@localhost:5432/lendloop_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';
// Tests never reach real storage: ObjectStorage is replaced by an in-memory fake.
process.env.STORAGE_BUCKET ??= 'lendloop-test';
process.env.STORAGE_ACCESS_KEY_ID ??= 'test';
process.env.STORAGE_SECRET_ACCESS_KEY ??= 'test-secret';
// No scheduled jobs in tests; tests call the job functions directly.
process.env.JOBS_ENABLED ??= 'false';
process.env.AUTH_JWT_SECRET ??=
  'test-secret-test-secret-test-secret-0123456789';
// Rate limits stay real but generous, so the whole suite can sign up many users.
process.env.AUTH_RATE_LIMIT_MULTIPLIER ??= '1000';
