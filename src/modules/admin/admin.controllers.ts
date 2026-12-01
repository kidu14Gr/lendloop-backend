import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { Permission } from '../auth/permissions.js';
import {
  type AuditLogQuery,
  auditLogQuerySchema,
  type ListUsersQuery,
  listUsersQuerySchema,
  type UpdateUserInput,
  updateSettingSchema,
  updateUserSchema,
} from './admin.schemas.js';
import { AdminService } from './admin.service.js';
import { SettingsService } from './settings.service.js';

const uuid = z.uuid();

/** Platform admin dashboard (super admins). */
@ApiTags('admin: platform')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly settings: SettingsService,
  ) {}

  @Get('stats')
  @RequirePermissions(Permission.PLATFORM_AUDIT_READ)
  @ApiOperation({
    summary:
      'Platform overview: users, listings, loans, reports, top categories, loans per day',
  })
  stats() {
    return this.admin.stats();
  }

  @Get('users')
  @RequirePermissions(Permission.PLATFORM_USERS_MANAGE)
  @ApiOperation({ summary: 'Search users (name, email, phone)' })
  users(@Query({ schema: listUsersQuerySchema }) query: ListUsersQuery) {
    return this.admin.listUsers(query);
  }

  @Get('users/:userId')
  @RequirePermissions(Permission.PLATFORM_USERS_MANAGE)
  @ApiOperation({
    summary: 'User details: memberships, loans, listings, reports, rating',
  })
  user(@Param('userId', { schema: uuid }) id: string) {
    return this.admin.getUser(id);
  }

  @Patch('users/:userId')
  @RequirePermissions(Permission.PLATFORM_USERS_MANAGE)
  @ApiOperation({
    summary: 'Suspend / ban / reactivate, or change platform role (audited)',
  })
  updateUser(
    @CurrentUser() actor: User,
    @Param('userId', { schema: uuid }) id: string,
    @Body({ schema: updateUserSchema }) body: UpdateUserInput,
  ) {
    return this.admin.updateUser(actor, id, body);
  }

  @Get('communities')
  @RequirePermissions(Permission.PLATFORM_COMMUNITIES_MANAGE)
  @ApiOperation({
    summary:
      'All communities with members, applications, listings, loans and reports',
  })
  communities() {
    return this.admin.communitiesOverview();
  }

  @Get('audit-logs')
  @RequirePermissions(Permission.PLATFORM_AUDIT_READ)
  @ApiOperation({ summary: 'Who changed what, across the platform' })
  auditLogs(@Query({ schema: auditLogQuerySchema }) query: AuditLogQuery) {
    return this.admin.auditLogs(query);
  }

  @Get('settings')
  @RequirePermissions(Permission.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Platform settings with current values' })
  allSettings() {
    return this.settings.all();
  }

  @Put('settings/:key')
  @RequirePermissions(Permission.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({
    summary: 'Update a platform setting (validated per key, audited)',
  })
  updateSetting(
    @CurrentUser() actor: User,
    @Param('key', { schema: z.string().max(100) }) key: string,
    @Body({ schema: updateSettingSchema })
    body: z.infer<typeof updateSettingSchema>,
  ) {
    return this.settings.update(actor, key, body.value);
  }
}

/** Community admin dashboard. */
@ApiTags('admin: community')
@ApiBearerAuth()
@RequirePermissions(Permission.COMMUNITY_INSIGHTS_READ)
@Controller('communities/:communityId')
export class CommunityInsightsController {
  constructor(private readonly admin: AdminService) {}

  @Get('stats')
  @ApiOperation({
    summary:
      'Community overview: members, listings, loans, share posts, reports',
  })
  stats(@Param('communityId', { schema: uuid }) communityId: string) {
    return this.admin.stats(communityId);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: "This community's audit log" })
  auditLogs(
    @Param('communityId', { schema: uuid }) communityId: string,
    @Query({ schema: auditLogQuerySchema }) query: AuditLogQuery,
  ) {
    return this.admin.auditLogs(query, communityId);
  }
}

/** Read by the apps at start-up, before sign-in. */
@ApiTags('settings')
@Public()
@Controller('settings')
export class PublicSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('public')
  @ApiOperation({
    summary:
      'Public settings: maintenance banner, support contact, minimum app version',
  })
  publicSettings() {
    return this.settings.publicValues();
  }
}
