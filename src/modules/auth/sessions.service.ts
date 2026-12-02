import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';

/** Two tabs refreshing at the same moment both present the old token; allow that briefly. */
const REUSE_GRACE_MS = 30_000;

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

/**
 * Sign-in sessions (one per device). Refresh tokens are random, stored only
 * as hashes, and rotate on every use. Presenting an already-rotated token
 * (outside a short grace window) means it was copied: the session is revoked.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs =
      config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * 86_400_000;
  }

  async create(userId: string, meta: RequestMeta) {
    const refreshToken = newToken();
    const expiresAt = new Date(Date.now() + this.ttlMs);
    const session = await this.prisma.authSession.create({
      data: {
        userId,
        refreshTokenHash: sha256(refreshToken),
        userAgent: meta.userAgent?.slice(0, 400),
        ipAddress: meta.ip,
        expiresAt,
      },
    });
    return { sessionId: session.id, refreshToken, expiresAt };
  }

  /** Exchanges a refresh token for a new one (sliding expiry). */
  async rotate(refreshToken: string, meta: RequestMeta) {
    const hash = sha256(refreshToken);
    const now = new Date();
    let session = await this.prisma.authSession.findUnique({
      where: { refreshTokenHash: hash },
    });

    if (!session) {
      const previous = await this.prisma.authSession.findFirst({
        where: { previousTokenHash: hash },
      });
      const withinGrace =
        previous?.rotatedAt &&
        now.getTime() - previous.rotatedAt.getTime() < REUSE_GRACE_MS &&
        !previous.revokedAt;
      if (previous && !withinGrace) {
        await this.revoke(previous.id, previous.userId, 'refresh_token_reused');
        this.logger.warn('Refresh token reuse detected; session revoked', {
          sessionId: previous.id,
        });
      }
      if (!previous || !withinGrace) throw this.expired();
      session = previous;
    }
    if (session.revokedAt || session.expiresAt <= now) throw this.expired();

    const next = newToken();
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    const { count } = await this.prisma.authSession.updateMany({
      where: { id: session.id, revokedAt: null },
      data: {
        previousTokenHash:
          session.refreshTokenHash === hash ? hash : session.previousTokenHash,
        refreshTokenHash: sha256(next),
        rotatedAt: now,
        lastUsedAt: now,
        expiresAt,
        ipAddress: meta.ip ?? session.ipAddress,
        userAgent: meta.userAgent?.slice(0, 400) ?? session.userAgent,
      },
    });
    if (!count) throw this.expired();
    return {
      userId: session.userId,
      sessionId: session.id,
      refreshToken: next,
      expiresAt,
    };
  }

  /** Sign-out: revokes the session owning this refresh token (current or just-rotated). */
  async revokeByToken(refreshToken: string): Promise<void> {
    const hash = sha256(refreshToken);
    await this.prisma.authSession.updateMany({
      where: {
        revokedAt: null,
        OR: [{ refreshTokenHash: hash }, { previousTokenHash: hash }],
      },
      data: { revokedAt: new Date() },
    });
  }

  /** For AuthGuard: is the session behind an access token still valid? */
  async isActive(sessionId: string, userId: string): Promise<boolean> {
    const session = await this.prisma.authSession.findUnique({
      where: { id: sessionId },
      select: { userId: true, revokedAt: true, expiresAt: true },
    });
    return Boolean(
      session &&
      session.userId === userId &&
      !session.revokedAt &&
      session.expiresAt > new Date(),
    );
  }

  async revoke(
    sessionId: string,
    userId: string,
    reason = 'signed_out',
  ): Promise<boolean> {
    const { count } = await this.prisma.authSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count && reason !== 'signed_out') {
      await this.audit.record({
        action: `auth.session_revoked`,
        entityType: 'auth_session',
        entityId: sessionId,
        actorId: userId,
        metadata: { reason },
      });
    }
    return count > 0;
  }

  /** Signs out every device (optionally keeping the current one). */
  async revokeAll(userId: string, exceptSessionId?: string): Promise<number> {
    const { count } = await this.prisma.authSession.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId && { id: { not: exceptSessionId } }),
      },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** Active devices, newest first. */
  async list(userId: string, currentSessionId?: string) {
    const sessions = await this.prisma.authSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return sessions.map((s) => ({
      id: s.id,
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      current: s.id === currentSessionId,
    }));
  }

  private expired(): AppException {
    return new AppException(
      ErrorCode.SESSION_EXPIRED,
      HttpStatus.UNAUTHORIZED,
      { message: 'Session expired, sign in again' },
    );
  }
}
