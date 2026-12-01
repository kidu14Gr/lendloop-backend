import { Injectable } from '@nestjs/common';
import { RequestContext } from '../../common/context/request-context.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

export interface AuditEntry {
  /** e.g. `membership.approved`, `community.updated` */
  action: string;
  entityType: string;
  entityId?: string;
  communityId?: string | null;
  /** Defaults to the signed-in user; null for system actions. */
  actorId?: string | null;
  metadata?: Prisma.InputJsonObject;
}

/**
 * Append-only record of who changed what. Pass the transaction client so the
 * audit row commits (or rolls back) together with the change it describes.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    entry: AuditEntry,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    await client.auditLog.create({
      data: {
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        communityId: entry.communityId ?? null,
        actorId:
          entry.actorId === undefined
            ? (RequestContext.userId ?? null)
            : entry.actorId,
        metadata: entry.metadata ?? {},
        requestId: RequestContext.requestId,
        ipAddress: RequestContext.get()?.ip,
      },
    });
  }
}
