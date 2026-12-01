import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { hasCommunityPermission, Permission } from '../auth/permissions.js';
import {
  acceptSchema,
  type CreateSharePostInput,
  createSharePostSchema,
  type ListSharePostsQuery,
  listSharePostsQuerySchema,
  respondSchema,
  type UpdateSharePostInput,
  updateSharePostSchema,
} from './share-board.schemas.js';
import { type ShareActor, ShareBoardService } from './share-board.service.js';

const uuid = z.uuid();

function shareActor(user: User, req: Request): ShareActor {
  return {
    userId: user.id,
    canModerate: hasCommunityPermission(
      user.platformRole,
      req.membership,
      Permission.SHARE_POSTS_MODERATE,
    ),
  };
}

/** The Neighbor Share tab. Every route needs an active membership. */
@ApiTags('share board (Neighbor Share)')
@ApiBearerAuth()
@Controller('communities/:communityId/share-posts')
export class ShareBoardController {
  constructor(private readonly board: ShareBoardService) {}

  @Get()
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary: 'Open posts, newest first',
    description:
      'Filters: type (NEED/OFFER), categoryId, q. `author=me` shows my posts in every status.',
  })
  list(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Query({ schema: listSharePostsQuerySchema }) query: ListSharePostsQuery,
  ) {
    return this.board.list(shareActor(user, req), communityId, query);
  }

  @Post()
  @RequirePermissions(Permission.SHARE_POSTS_CREATE)
  @ApiOperation({
    summary: 'Post "I need…" or "I can lend…" (free, expires automatically)',
  })
  create(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Body({ schema: createSharePostSchema }) body: CreateSharePostInput,
  ) {
    return this.board.create(shareActor(user, req), communityId, body);
  }

  @Get(':postId')
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({ summary: 'Post details (the author sees all responses)' })
  get(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
  ) {
    return this.board.get(shareActor(user, req), communityId, postId);
  }

  @Patch(':postId')
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary:
      'Edit, close, mark fulfilled or extend (author); close (moderator)',
  })
  update(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
    @Body({ schema: updateSharePostSchema }) body: UpdateSharePostInput,
  ) {
    return this.board.update(shareActor(user, req), communityId, postId, body);
  }

  @Delete(':postId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({ summary: 'Delete (author) or remove (moderator)' })
  remove(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
  ): Promise<void> {
    return this.board.remove(shareActor(user, req), communityId, postId);
  }

  @Post(':postId/responses')
  @RequirePermissions(Permission.SHARE_POSTS_CREATE)
  @ApiOperation({ summary: 'Respond to a post (opens a chat with the author)' })
  respond(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
    @Body({ schema: respondSchema }) body: z.infer<typeof respondSchema>,
  ) {
    return this.board.respond(
      shareActor(user, req),
      communityId,
      postId,
      body.message,
    );
  }

  @Post(':postId/responses/:responseId/accept')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary: 'Author accepts a response (optionally closing the post)',
  })
  accept(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
    @Param('responseId', { schema: uuid }) responseId: string,
    @Body({ schema: acceptSchema }) body: z.infer<typeof acceptSchema>,
  ) {
    return this.board.actOnResponse(
      shareActor(user, req),
      communityId,
      postId,
      responseId,
      'accept',
      body,
    );
  }

  @Post(':postId/responses/:responseId/:action')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary:
      'decline (author) · withdraw (responder) · lent · returned (either side)',
  })
  act(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('postId', { schema: uuid }) postId: string,
    @Param('responseId', { schema: uuid }) responseId: string,
    @Param('action', {
      schema: z.enum(['decline', 'withdraw', 'lent', 'returned']),
    })
    action: 'decline' | 'withdraw' | 'lent' | 'returned',
  ) {
    return this.board.actOnResponse(
      shareActor(user, req),
      communityId,
      postId,
      responseId,
      action,
    );
  }
}
