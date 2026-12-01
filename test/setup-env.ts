// Minimal valid environment for tests; real values come from CI/.env when present.
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??=
  'postgresql://lendloop:lendloop@localhost:5432/lendloop_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.CLERK_SECRET_KEY ??= 'sk_test_lendloop_dummy';
// Standard Webhooks secret: "whsec_" + base64 key. Tests sign payloads with it.
process.env.CLERK_WEBHOOK_SIGNING_SECRET ??= `whsec_${Buffer.from(
  'lendloop-test-webhook-signing-key',
).toString('base64')}`;
// Tests never reach real storage: ObjectStorage is replaced by an in-memory fake.
process.env.STORAGE_BUCKET ??= 'lendloop-test';
process.env.STORAGE_ACCESS_KEY_ID ??= 'test';
process.env.STORAGE_SECRET_ACCESS_KEY ??= 'test-secret';
// No scheduled jobs in tests; tests call the job functions directly.
process.env.JOBS_ENABLED ??= 'false';
