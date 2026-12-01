import { Module } from '@nestjs/common';
import { CommunitiesController } from './communities.controller.js';
import { CommunitiesService } from './communities.service.js';
import { InviteCodesController } from './invite-codes.controller.js';
import { InviteCodesService } from './invite-codes.service.js';
import { MembershipsController } from './memberships.controller.js';
import { MembershipsService } from './memberships.service.js';

@Module({
  controllers: [
    CommunitiesController,
    InviteCodesController,
    MembershipsController,
  ],
  providers: [CommunitiesService, InviteCodesService, MembershipsService],
  exports: [CommunitiesService],
})
export class CommunitiesModule {}
