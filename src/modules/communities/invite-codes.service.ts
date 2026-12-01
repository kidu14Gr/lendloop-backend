import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { type InviteCode, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  generateInviteCode,
  inviteCodeState,
  normalizeInviteCode,
} from './invite-code.js';
import type { CreateInviteCodeInput } from './invite-codes.schemas.js';

const MAX_GENERATION_ATTEMPTS = 5;

function toView(code: InviteCode) {
  return {
    id: code.id,
    code: code.code,
    maxUses: code.maxUses,
    usedCount: code.usedCount,
    expiresAt: code.expiresAt,
    revokedAt: code.revokedAt,
    state: inviteCodeState(code),
    createdById: code.createdById,
    createdAt: code.createdAt,
  };
}

@Injectable()
export class InviteCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(
    communityId: string,
    createdById: string,
    input: CreateInviteCodeInput,
  ) {
    for (let attempt = 1; ; attempt++) {
      try {
        const code = await this.prisma.$transaction(async (tx) => {
          const created = await tx.inviteCode.create({
            data: {
              communityId,
              createdById,
              code: generateInviteCode(),
              maxUses: input.maxUses ?? null,
              expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
            },
          });
          await this.audit.record(
            {
              action: 'invite_code.created',
              entityType: 'invite_code',
              entityId: created.id,
              communityId,
              metadata: {
                maxUses: created.maxUses,
                expiresAt: created.expiresAt?.toISOString() ?? null,
              },
            },
            tx,
          );
          return created;
        });
        return toView(code);
      } catch (error) {
        const collision =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!collision || attempt >= MAX_GENERATION_ATTEMPTS) throw error;
      }
    }
  }

  async list(communityId: string, includeInactive: boolean) {
    const codes = await this.prisma.inviteCode.findMany({
      where: { communityId },
      orderBy: { id: 'desc' },
    });
    const views = codes.map(toView);
    return includeInactive ? views : views.filter((c) => c.state === 'ACTIVE');
  }

  async revoke(communityId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.inviteCode.updateMany({
        where: { id, communityId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) {
        const exists = await tx.inviteCode.count({
          where: { id, communityId },
        });
        if (!exists) {
          throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
            message: 'Invite code not found',
          });
        }
        return; // already revoked: idempotent
      }
      await this.audit.record(
        {
          action: 'invite_code.revoked',
          entityType: 'invite_code',
          entityId: id,
          communityId,
        },
        tx,
      );
    });
  }

  /**
   * Uses one slot of an invite code inside the caller's transaction and
   * returns its id. A single conditional UPDATE does every check, so
   * concurrent applications can never exceed `max_uses`.
   */
  async redeem(
    tx: Prisma.TransactionClient,
    communityId: string,
    input: string,
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "invite_codes"
      SET "used_count" = "used_count" + 1
      WHERE "code" = ${normalizeInviteCode(input)}
        AND "community_id" = ${communityId}::uuid
        AND "revoked_at" IS NULL
        AND ("expires_at" IS NULL OR "expires_at" > now())
        AND ("max_uses" IS NULL OR "used_count" < "max_uses")
      RETURNING "id"`;
    if (!rows[0]) {
      throw new AppException(
        ErrorCode.INVITE_CODE_INVALID,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { message: 'Invite code is invalid, expired or used up' },
      );
    }
    return rows[0].id;
  }
}
