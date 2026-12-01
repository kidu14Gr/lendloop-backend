import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  type PaginationQuery,
  paginationQuerySchema,
} from '../../common/utils/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { ReviewsService } from './reviews.service.js';

const uuid = z.uuid();

const createReviewSchema = z.strictObject({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional(),
});

@ApiTags('reviews')
@ApiBearerAuth()
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('loans/:loanId/reviews')
  @ApiOperation({
    summary: 'Rate the other party after the item was returned',
    description: 'Once per person per loan, within 30 days of the return.',
  })
  create(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
    @Body({ schema: createReviewSchema })
    body: z.infer<typeof createReviewSchema>,
  ) {
    return this.reviews.create(user, loanId, body);
  }

  @Get('users/:userId/reviews')
  @ApiOperation({ summary: "A neighbor's reviews and average rating" })
  forUser(
    @CurrentUser() user: User,
    @Param('userId', { schema: uuid }) userId: string,
    @Query({ schema: paginationQuerySchema }) query: PaginationQuery,
  ) {
    return this.reviews.forUser(user, userId, query);
  }
}
