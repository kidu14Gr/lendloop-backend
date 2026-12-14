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

    // ── Authentication (own system) ──
    /** Signs access tokens (HS256). At least 32 random characters; never share it. */
    AUTH_JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(60)
      .default(15),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** Cookie domain shared by web and API in production, e.g. `.lendloop.et`. Empty = API host. */
    COOKIE_DOMAIN: z.string().optional(),
    /** Send cookies over HTTPS only. Defaults to true in production. */
    COOKIE_SECURE: z.stringbool().optional(),
    /** Google sign-in (OAuth client ID from Google Cloud). Empty = Google sign-in disabled. */
    GOOGLE_CLIENT_ID: z.string().optional(),
    /** `log` prints SMS codes to the console (development). Real providers plug in later. */
    SMS_PROVIDER: z.enum(['log']).default('log'),
    /** Multiplies every auth rate limit (tests raise it). */
    AUTH_RATE_LIMIT_MULTIPLIER: z.coerce.number().positive().default(1),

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
    EMAIL_PROVIDER: z.enum(['log', 'resend', 'brevo']).default('log'),
    EMAIL_FROM: z.string().min(3).default('LendLoop <no-reply@lendloop.local>'),
    RESEND_API_KEY: z.string().optional(),
    BREVO_API_KEY: z.string().optional(),
    /** Also write every email (codes included) to the log while sending it for real. */
    EMAIL_LOG_COPY: z.stringbool().default(false),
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
    if (env.EMAIL_PROVIDER === 'brevo' && !env.BREVO_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['BREVO_API_KEY'],
        message: 'Required when EMAIL_PROVIDER=brevo',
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
