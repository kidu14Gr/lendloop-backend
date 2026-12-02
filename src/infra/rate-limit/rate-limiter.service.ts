import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Env } from '../../config/env.schema.js';
import { RedisService } from '../redis/redis.service.js';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters in Redis (shared by all API instances): sign-in
 * attempts, verification codes, sign-ups… Limits are multiplied by
 * AUTH_RATE_LIMIT_MULTIPLIER (tests raise it).
 */
@Injectable()
export class RateLimiter {
  private readonly multiplier: number;
  /** Per environment, so the test suite never fills the dev server's counters. */
  private readonly prefix: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.multiplier = config.get('AUTH_RATE_LIMIT_MULTIPLIER', { infer: true });
    this.prefix = `rl:${config.get('NODE_ENV', { infer: true })}:`;
  }

  /** Counts one hit against `key`. `exact` ignores the multiplier (cooldowns). */
  async hit(
    key: string,
    limit: number,
    windowSeconds: number,
    exact = false,
  ): Promise<RateLimitResult> {
    const max = exact ? limit : Math.ceil(limit * this.multiplier);
    const redisKey = `${this.prefix}${key}`;
    const results = await this.redis
      .multi()
      .incr(redisKey)
      .ttl(redisKey)
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    let ttl = Number(results?.[1]?.[1] ?? -1);
    if (ttl < 0) {
      await this.redis.expire(redisKey, windowSeconds);
      ttl = windowSeconds;
    }
    return {
      allowed: count <= max,
      remaining: Math.max(0, max - count),
      retryAfterSeconds: ttl,
    };
  }

  /** Whether `key` is already over its limit (without counting a hit). */
  async isBlocked(key: string, limit: number): Promise<RateLimitResult> {
    const max = Math.ceil(limit * this.multiplier);
    const redisKey = `${this.prefix}${key}`;
    const [count, ttl] = await Promise.all([
      this.redis.get(redisKey),
      this.redis.ttl(redisKey),
    ]);
    const used = Number(count ?? 0);
    return {
      allowed: used < max,
      remaining: Math.max(0, max - used),
      retryAfterSeconds: Math.max(ttl, 0),
    };
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(`${this.prefix}${key}`);
  }

  /** hit() that throws 429 TOO_MANY_ATTEMPTS when over the limit. */
  async enforce(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const result = await this.hit(key, limit, windowSeconds);
    if (!result.allowed) throw tooManyAttempts(result.retryAfterSeconds);
  }
}

export function tooManyAttempts(retryAfterSeconds: number): AppException {
  return new AppException(
    ErrorCode.TOO_MANY_ATTEMPTS,
    HttpStatus.TOO_MANY_REQUESTS,
    {
      message: 'Too many attempts, try again later',
      params: { retryAfterSeconds },
    },
  );
}
