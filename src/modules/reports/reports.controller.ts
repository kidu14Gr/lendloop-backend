import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { Permission } from '../auth/permissions.js';
import {
  type CreateReportInput,
  createReportSchema,
  dismissReportSchema,
  type ListReportsQuery,
  listReportsQuerySchema,
  resolveReportSchema,
} from './reports.schemas.js';
import { ReportsService } from './reports.service.js';

const uuid = z.uuid();

@ApiTags('reports & moderation')
@ApiBearerAuth()
@Controller('communities/:communityId/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @RequirePermissions(Permission.REPORTS_CREATE)
  @ApiOperation({
    summary: 'Report a user, listing, post, message, loan or review',
    description:
      'Moderators are notified. Messages can only be reported by a participant of the chat.',
  })
  create(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Body({ schema: createReportSchema }) body: CreateReportInput,
  ) {
    return this.reports.create(user, communityId, body);
  }

  @Get()
  @RequirePermissions(Permission.REPORTS_MANAGE)
  @ApiOperation({
    summary: 'Moderation queue (open + reviewing by default, oldest first)',
  })
  list(
    @Param('communityId', { schema: uuid }) communityId: string,
    @Query({ schema: listReportsQuerySchema }) query: ListReportsQuery,
  ) {
    return this.reports.list(communityId, query);
  }

  @Get(':reportId')
  @RequirePermissions(Permission.REPORTS_MANAGE)
  @ApiOperation({ summary: 'One report, with the content snapshot' })
  get(
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('reportId', { schema: uuid }) id: string,
  ) {
    return this.reports.get(communityId, id);
  }

  @Post(':reportId/review')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.REPORTS_MANAGE)
  @ApiOperation({ summary: 'Start reviewing (marks it as being handled)' })
  review(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('reportId', { schema: uuid }) id: string,
  ) {
    return this.reports.startReview(user, communityId, id);
  }

  @Post(':reportId/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.REPORTS_MANAGE)
  @ApiOperation({
    summary:
      'Resolve (optionally removing the content); closes all open reports on the same item',
  })
  resolve(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('reportId', { schema: uuid }) id: string,
    @Body({ schema: resolveReportSchema })
    body: z.infer<typeof resolveReportSchema>,
  ) {
    return this.reports.close(user, communityId, id, 'RESOLVED', body);
  }

  @Post(':reportId/dismiss')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.REPORTS_MANAGE)
  @ApiOperation({ summary: 'Dismiss (nothing wrong found)' })
  dismiss(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('reportId', { schema: uuid }) id: string,
    @Body({ schema: dismissReportSchema })
    body: z.infer<typeof dismissReportSchema>,
  ) {
    return this.reports.close(user, communityId, id, 'DISMISSED', body);
  }
}
