import { Module } from '@nestjs/common';
import { LoansModule } from '../loans/loans.module.js';
import { UsersModule } from '../users/users.module.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [LoansModule, UsersModule],
  controllers: [ReviewsController],
  providers: [ReviewsService],
})
export class ReviewsModule {}
