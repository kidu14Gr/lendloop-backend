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
  availabilityQuerySchema,
  disputeSchema,
  listCommunityLoansQuerySchema,
  type ListMyLoansQuery,
  listMyLoansQuerySchema,
  noteSchema,
  reasonSchema,
  type RequestExtensionInput,
  requestExtensionSchema,
  type RequestLoanInput,
  requestLoanSchema,
  resolveSchema,
} from './loans.schemas.js';
import { LoansService } from './loans.service.js';

const uuid = z.uuid();

/** Borrowing from a listing (Rentals tab). */
@ApiTags('loans')
@ApiBearerAuth()
@Controller('communities/:communityId/listings/:listingId')
export class ListingLoansController {
  constructor(private readonly loans: LoansService) {}

  @Post('loans')
  @RequirePermissions(Permission.LOANS_REQUEST)
  @ApiOperation({
    summary: 'Request to borrow',
    description:
      'Total = price × periods × quantity, quoted from the current price and fixed from then on. The owner approves or rejects.',
  })
  request(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) listingId: string,
    @Body({ schema: requestLoanSchema }) body: RequestLoanInput,
  ) {
    return this.loans.request(user, communityId, listingId, body);
  }

  @Get('availability')
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({ summary: 'Booked and blocked dates (calendar)' })
  availability(
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) listingId: string,
    @Query({ schema: availabilityQuerySchema })
    query: z.infer<typeof availabilityQuerySchema>,
  ) {
    return this.loans.availability(
      communityId,
      listingId,
      query.from,
      query.to,
    );
  }
}

/** The signed-in user's loans, as borrower or lender. */
@ApiTags('loans')
@ApiBearerAuth()
@Controller('loans')
export class LoansController {
  constructor(private readonly loans: LoansService) {}

  @Get()
  @ApiOperation({
    summary: 'My loans',
    description:
      '`role=borrower` (things I borrow) or `role=lender` (requests for my items); `state=open|closed`.',
  })
  list(
    @CurrentUser() user: User,
    @Query({ schema: listMyLoansQuerySchema }) query: ListMyLoansQuery,
  ) {
    return this.loans.listMine(user, query);
  }

  @Get(':loanId')
  @ApiOperation({
    summary: 'Loan details',
    description:
      'History, payments, reviews, and `allowedActions` for the viewer (show these as buttons).',
  })
  get(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
  ) {
    return this.loans.get(user, id);
  }

  @Post(':loanId/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Owner approves (checks the item is free for those dates)',
  })
  approve(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>,
  ) {
    return this.loans.act(user, id, 'approve', body.note);
  }

  @Post(':loanId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Owner rejects (optional reason shown to the borrower)',
  })
  reject(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: reasonSchema }) body: z.infer<typeof reasonSchema>,
  ) {
    return this.loans.act(user, id, 'reject', body.reason);
  }

  @Post(':loanId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel (borrower before pickup; owner after approving)',
  })
  cancel(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: reasonSchema }) body: z.infer<typeof reasonSchema>,
  ) {
    return this.loans.act(user, id, 'cancel', body.reason);
  }

  @Post(':loanId/pickup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Owner confirms the item was handed over' })
  pickup(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>,
  ) {
    return this.loans.act(user, id, 'pickup', body.note);
  }

  @Post(':loanId/return')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Owner confirms the item came back' })
  markReturned(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>,
  ) {
    return this.loans.act(user, id, 'return', body.note);
  }

  @Post(':loanId/extension')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Borrower asks for a later due date',
    description:
      'Replaces any pending ask. The owner approves (extra days must be free; the total is re-priced) or declines.',
  })
  requestExtension(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: requestExtensionSchema }) body: RequestExtensionInput,
  ) {
    return this.loans.requestExtension(user, id, body);
  }

  @Post(':loanId/extension/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Owner approves the new due date' })
  approveExtension(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
  ) {
    return this.loans.decideExtension(user, id, true);
  }

  @Post(':loanId/extension/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Owner keeps the current due date' })
  declineExtension(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: reasonSchema }) body: z.infer<typeof reasonSchema>,
  ) {
    return this.loans.decideExtension(user, id, false, body.reason);
  }

  @Post(':loanId/dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Report a problem (damage, not returned…); a moderator resolves it',
  })
  dispute(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: disputeSchema }) body: z.infer<typeof disputeSchema>,
  ) {
    return this.loans.act(user, id, 'dispute', body.reason);
  }
}

/** Moderators: the community's loans and the dispute queue. */
@ApiTags('loans (moderation)')
@ApiBearerAuth()
@RequirePermissions(Permission.LOANS_RESOLVE_DISPUTES)
@Controller('communities/:communityId/loans')
export class CommunityLoansController {
  constructor(private readonly loans: LoansService) {}

  @Get()
  @ApiOperation({
    summary: 'Community loans (filter `status=DISPUTED` for the queue)',
  })
  list(
    @Param('communityId', { schema: uuid }) communityId: string,
    @Query({ schema: listCommunityLoansQuerySchema })
    query: z.infer<typeof listCommunityLoansQuerySchema>,
  ) {
    return this.loans.listForCommunity(communityId, query);
  }

  @Post(':loanId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resolve a dispute: RETURNED (closed normally) or CANCELLED',
  })
  resolve(
    @CurrentUser() user: User,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('loanId', { schema: uuid }) id: string,
    @Body({ schema: resolveSchema }) body: z.infer<typeof resolveSchema>,
  ) {
    return this.loans.resolve(user, communityId, id, body.outcome, body.note);
  }
}
