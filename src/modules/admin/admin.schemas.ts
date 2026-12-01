import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import { PlatformRole, UserStatus } from '../../generated/prisma/enums.js';

export const listUsersQuerySchema = paginationQuerySchema.extend({
  /** Name, email or phone. */
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(UserStatus).optional(),
  platformRole: z.enum(PlatformRole).optional(),
  includeDeleted: z.stringbool().default(false),
});

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const updateUserSchema = z
  .strictObject({
    status: z.enum(UserStatus).optional(),
    platformRole: z.enum(PlatformRole).optional(),
    /** Kept in the audit log. */
    reason: z.string().trim().min(3).max(500),
  })
  .refine((v) => v.status !== undefined || v.platformRole !== undefined, {
    message: 'Provide status and/or platformRole',
  });

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const auditLogQuerySchema = paginationQuerySchema.extend({
  communityId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  entityType: z.string().max(64).optional(),
  entityId: z.string().max(64).optional(),
  /** Prefix match, e.g. `membership.` or `loan.dispute_resolved`. */
  action: z.string().max(64).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;

export const updateSettingSchema = z.strictObject({
  value: z.unknown(),
});
