import { Module } from '@nestjs/common';
import {
  AdminController,
  CommunityInsightsController,
  PublicSettingsController,
} from './admin.controllers.js';
import { AdminService } from './admin.service.js';
import { SettingsService } from './settings.service.js';

@Module({
  controllers: [
    AdminController,
    CommunityInsightsController,
    PublicSettingsController,
  ],
  providers: [AdminService, SettingsService],
})
export class AdminModule {}
