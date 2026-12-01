import { z } from 'zod';

const LOG_LEVELS = [
  'verbose',
  'debug',
  'log',
  'warn',
  'error',
  'fatal',
] as const;

/** Comma-separated list → trimmed, non-empty string array. */
const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

/**
 * Express "trust proxy" setting: `false`, `true`, a hop count, or a named
 * subnet / address list such as `loopback`.
 */
const trustProxy = z.string().transform((value): boolean | number | string => {
  if (value === 'true') return true;
  if (value === 'false' || value === '') return false;
  const hops = Number(value);
  return Number.isInteger(hops) && hops >= 0 ? hops : value;
});

/**
 * Every environment variable the API reads, validated once at startup.
 * Nothing else in the codebase should touch `process.env` directly — inject
 * `ConfigService<Env, true>` instead.
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    CORS_ORIGINS: csv.default([]),
    TRUST_PROXY: trustProxy.default(false),
    SWAGGER_ENABLED: z.stringbool().default(false),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('log'),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** Max Postgres connections per API process. Keep (instances × this) below Postgres max_connections. */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    // ── Clerk (authentication) ──
    /** Backend API key, used to verify tokens (JWKS) and read user profiles. */
    CLERK_SECRET_KEY: z
      .string()
      .regex(
        /^sk_(test|live)_/,
        'must be a Clerk secret key (sk_test_… / sk_live_…)',
      ),
    /**
     * Optional PEM public key ("JWT public key" in the Clerk dashboard). When set,
     * tokens are verified locally with no network call. `\n` escapes are allowed.
     */
    CLERK_JWT_KEY: z
      .string()
      .optional()
      .transform((value) => value?.replace(/\\n/g, '\n') || undefined),
    /** Origins allowed in the token's `azp` claim (the web app). Empty = not checked. */
    CLERK_AUTHORIZED_PARTIES: csv.default([]),
    /** Signing secret of the Clerk webhook endpoint (whsec_…). */
    CLERK_WEBHOOK_SIGNING_SECRET: z
      .string()
      .startsWith('whsec_', 'must be a webhook signing secret (whsec_…)'),

    // ── Object storage (S3-compatible: SeaweedFS locally, R2/S3 in production) ──
    /** Omit for AWS S3. R2: https://<account>.r2.cloudflarestorage.com, local: http://localhost:8333 */
    STORAGE_ENDPOINT: z.url().optional(),
    STORAGE_REGION: z.string().min(1).default('us-east-1'),
    /** Private bucket: files are only reachable through short-lived signed URLs. */
    STORAGE_BUCKET: z.string().min(3).max(63),
    STORAGE_ACCESS_KEY_ID: z.string().min(1),
    STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
    /** true for local S3-compatible servers (bucket in the path, not the host name). */
    STORAGE_FORCE_PATH_STYLE: z.stringbool().default(false),

    // ── Notifications & background jobs ──
    /** Run scheduled jobs (reminders, overdue, expiry) in this process. */
    JOBS_ENABLED: z.stringbool().default(true),
    /** Web app base URL, for links in emails and push notifications. */
    APP_WEB_URL: z.url().default('http://localhost:3001'),
    /** `log` writes emails to the log (development); `resend` sends them. */
    EMAIL_PROVIDER: z.enum(['log', 'resend']).default('log'),
    EMAIL_FROM: z.string().min(3).default('LendLoop <no-reply@lendloop.local>'),
    RESEND_API_KEY: z.string().optional(),
    /** Browser push (VAPID). Generate once: npx web-push generate-vapid-keys */
    WEB_PUSH_PUBLIC_KEY: z.string().optional(),
    WEB_PUSH_PRIVATE_KEY: z.string().optional(),
    WEB_PUSH_SUBJECT: z.string().default('mailto:support@lendloop.local'),
    /** Optional: Expo "enhanced push security" access token. */
    EXPO_ACCESS_TOKEN: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.EMAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['RESEND_API_KEY'],
        message: 'Required when EMAIL_PROVIDER=resend',
      });
    }
    if (
      Boolean(env.WEB_PUSH_PUBLIC_KEY) !== Boolean(env.WEB_PUSH_PRIVATE_KEY)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_PUSH_PRIVATE_KEY'],
        message: 'Set both WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;
export type LogLevelName = (typeof LOG_LEVELS)[number];
export { LOG_LEVELS };

/** Used by ConfigModule: throws one error listing every invalid variable. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map(
        (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`,
      )
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
