import { Module } from '@nestjs/common';
import { ListingsModule } from '../listings/listings.module.js';
import { ShareBoardModule } from '../share-board/share-board.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [ListingsModule, ShareBoardModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
