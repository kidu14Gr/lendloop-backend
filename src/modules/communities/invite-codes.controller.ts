import {
  Body,
  Controller,
  Delete,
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
import { communityIdParam } from './communities.schemas.js';
import {
  type CreateInviteCodeInput,
  createInviteCodeSchema,
  listInviteCodesQuerySchema,
} from './invite-codes.schemas.js';
import { InviteCodesService } from './invite-codes.service.js';

@ApiTags('invite codes')
@ApiBearerAuth()
@RequirePermissions(Permission.INVITES_MANAGE)
@Controller('communities/:communityId/invite-codes')
export class InviteCodesController {
  constructor(private readonly inviteCodes: InviteCodesService) {}

  @Post()
  @ApiOperation({ summary: 'Create an invite code' })
  create(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Body({ schema: createInviteCodeSchema }) body: CreateInviteCodeInput,
  ) {
    return this.inviteCodes.create(communityId, user.id, body);
  }

  @Get()
  @ApiOperation({ summary: 'List invite codes (active only by default)' })
  list(
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Query({ schema: listInviteCodesQuerySchema })
    query: z.infer<typeof listInviteCodesQuerySchema>,
  ) {
    return this.inviteCodes.list(communityId, query.includeInactive);
  }

  @Delete(':inviteCodeId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an invite code' })
  revoke(
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('inviteCodeId', { schema: z.uuid() }) id: string,
  ): Promise<void> {
    return this.inviteCodes.revoke(communityId, id);
  }
}
