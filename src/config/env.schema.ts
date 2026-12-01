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
export const envSchema = z.object({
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
