import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  type PaginationQuery,
  paginationQuerySchema,
} from '../../common/utils/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { Permission } from '../auth/permissions.js';
import {
  type CreateCommunityInput,
  communityIdParam,
  createCommunitySchema,
  type UpdateCommunityInput,
  updateCommunitySchema,
} from './communities.schemas.js';
import { CommunitiesService } from './communities.service.js';

@ApiTags('communities')
@ApiBearerAuth()
@Controller('communities')
export class CommunitiesController {
  constructor(private readonly communities: CommunitiesService) {}

  @Post()
  @RequirePermissions(Permission.PLATFORM_COMMUNITIES_MANAGE)
  @ApiOperation({ summary: 'Create a community (platform admin)' })
  create(@Body({ schema: createCommunitySchema }) body: CreateCommunityInput) {
    return this.communities.create(body);
  }

  @Get()
  @ApiOperation({
    summary: 'List communities',
    description:
      'Active communities a user can apply to (all for platform admins).',
  })
  list(
    @CurrentUser() user: User,
    @Query({ schema: paginationQuerySchema }) query: PaginationQuery,
  ) {
    return this.communities.list(user, query);
  }

  @Get('by-slug/:slug')
  @ApiOperation({ summary: 'Find a community by its slug (for share links)' })
  getBySlug(@Param('slug', { schema: z.string().max(80) }) slug: string) {
    return this.communities.getBySlug(slug);
  }

  @Get(':communityId')
  @ApiOperation({ summary: 'Community details (any signed-in user)' })
  get(@Param('communityId', { schema: communityIdParam }) id: string) {
    return this.communities.getById(id);
  }

  @Patch(':communityId')
  @RequirePermissions(Permission.COMMUNITY_SETTINGS_MANAGE)
  @ApiOperation({
    summary: 'Update community details and settings (community admin)',
    description: '`isActive` can only be changed by platform admins.',
  })
  update(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) id: string,
    @Body({ schema: updateCommunitySchema }) body: UpdateCommunityInput,
  ) {
    return this.communities.update(user, id, body);
  }
}
