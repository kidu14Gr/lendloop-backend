import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import {
  ReportReason,
  ReportStatus,
  ReportTargetType,
} from '../../generated/prisma/enums.js';

export const createReportSchema = z.strictObject({
  targetType: z.enum(ReportTargetType),
  targetId: z.uuid(),
  reason: z.enum(ReportReason),
  description: z.string().trim().max(2000).optional(),
});

export type CreateReportInput = z.infer<typeof createReportSchema>;

export const listReportsQuerySchema = paginationQuerySchema.extend({
  /** Default: OPEN and REVIEWING. */
  status: z.enum(ReportStatus).optional(),
  targetType: z.enum(ReportTargetType).optional(),
});

export type ListReportsQuery = z.infer<typeof listReportsQuerySchema>;

export const resolveReportSchema = z.strictObject({
  /** What was done, kept with the report and in the audit log. */
  resolution: z.string().trim().min(3).max(2000),
  /** Also remove the reported listing / post / message / review. */
  removeContent: z.boolean().default(false),
});

export const dismissReportSchema = z.strictObject({
  resolution: z.string().trim().max(2000).optional(),
});
