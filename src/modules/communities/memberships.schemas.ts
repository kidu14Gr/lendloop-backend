import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import {
  CommunityRole,
  MembershipStatus,
} from '../../generated/prisma/enums.js';

export const applySchema = z.strictObject({
  /** Address inside the neighborhood; shown to community admins only. */
  addressLine: z.string().trim().min(3).max(255),
  /** Optional note to the admins ("I live next to the school…"). */
  applicantNote: z.string().trim().max(500).optional(),
  inviteCode: z.string().trim().min(4).max(32).optional(),
});

export type ApplyInput = z.infer<typeof applySchema>;

export const listMembershipsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(MembershipStatus).optional(),
  role: z.enum(CommunityRole).optional(),
  /** Search by display name. */
  q: z.string().trim().min(1).max(80).optional(),
});

export type ListMembershipsQuery = z.infer<typeof listMembershipsQuerySchema>;

export const reasonSchema = z.strictObject({
  /** Shown to the applicant on rejection; kept in the audit log. */
  reason: z.string().trim().max(500).optional(),
});

export type ReasonInput = z.infer<typeof reasonSchema>;

export const changeRoleSchema = z.strictObject({
  role: z.enum(CommunityRole),
});

export type ChangeRoleInput = z.infer<typeof changeRoleSchema>;
