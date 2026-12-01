import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  CLERK_SECRET_KEY: 'sk_test_abc',
  CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_abc',
  STORAGE_BUCKET: 'lendloop',
  STORAGE_ACCESS_KEY_ID: 'key',
  STORAGE_SECRET_ACCESS_KEY: 'secret',
};

describe('validateEnv', () => {
  it('applies safe defaults', () => {
    const env = validateEnv(base);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.SWAGGER_ENABLED).toBe(false);
  });

  it('coerces and parses typed values', () => {
    const env = validateEnv({
      ...base,
      PORT: '8080',
      CORS_ORIGINS: 'http://a.test, http://b.test ,',
      SWAGGER_ENABLED: 'true',
    });
    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
    expect(env.SWAGGER_ENABLED).toBe(true);
  });

  it.each([
    ['false', false],
    ['true', true],
    ['1', 1],
    ['loopback', 'loopback'],
  ])('parses TRUST_PROXY=%s', (raw, expected) => {
    expect(validateEnv({ ...base, TRUST_PROXY: raw }).TRUST_PROXY).toBe(
      expected,
    );
  });

  it('reports every invalid variable at once', () => {
    const invalid = {
      PORT: 'abc',
      DATABASE_URL: 'mysql://x',
      NODE_ENV: 'staging',
    };
    expect(() => validateEnv(invalid)).toThrow(
      'Invalid environment configuration',
    );

    const message = (() => {
      try {
        validateEnv(invalid);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    })();
    for (const key of ['PORT', 'NODE_ENV', 'DATABASE_URL', 'REDIS_URL']) {
      expect(message).toContain(key);
    }
  });
});
