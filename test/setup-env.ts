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
