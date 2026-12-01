import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import {
  CommunityLoansController,
  ListingLoansController,
  LoansController,
} from './loans.controllers.js';
import { LoansService } from './loans.service.js';

/** Rental loans: request → approve → pickup → return, disputes, overdue. */
@Module({
  imports: [UsersModule],
  controllers: [
    ListingLoansController,
    LoansController,
    CommunityLoansController,
  ],
  providers: [LoansService],
  exports: [LoansService],
})
export class LoansModule {}
