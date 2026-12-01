import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { PaymentsService } from './payments.service.js';

const uuid = z.uuid();

const recordPaymentSchema = z.strictObject({
  /** Minor units, at most what's still owed. */
  amountMinor: z.number().int().positive(),
  /** When the money was received (defaults to now). */
  paidAt: z.iso.datetime({ offset: true }).optional(),
  /** e.g. "cash", "telebirr ref 123". */
  note: z.string().trim().max(500).optional(),
});

const noteSchema = z.strictObject({
  note: z.string().trim().max(500).optional(),
});

@ApiTags('payments')
@ApiBearerAuth()
@Controller('loans/:loanId/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @ApiOperation({ summary: 'Payments recorded for a loan' })
  list(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
  ) {
    return this.payments.list(user, loanId);
  }

  @Post()
  @ApiOperation({
    summary: 'Lender records a payment received',
    description:
      'Manual for now (cash, mobile money). Partial payments are allowed.',
  })
  record(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
    @Body({ schema: recordPaymentSchema })
    body: z.infer<typeof recordPaymentSchema>,
  ) {
    return this.payments.record(user, loanId, body);
  }

  @Post('waive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lender waives the fee' })
  waive(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
    @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>,
  ) {
    return this.payments.waive(user, loanId, body.note);
  }

  @Post(':paymentId/refund')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lender marks a payment as refunded' })
  refund(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
    @Param('paymentId', { schema: uuid }) paymentId: string,
    @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>,
  ) {
    return this.payments.refund(user, loanId, paymentId, body.note);
  }
}
