import { Module } from '@nestjs/common';
import { LoansModule } from '../loans/loans.module.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

/** Record-only (manual) payments for rental loans. */
@Module({
  imports: [LoansModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
