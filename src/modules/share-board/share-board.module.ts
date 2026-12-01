import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ChatModule } from '../chat/chat.module.js';
import { ShareBoardController } from './share-board.controller.js';
import { ShareBoardService } from './share-board.service.js';

/** Neighbor Share tab: NEED/OFFER posts, responses, expiry. */
@Module({
  imports: [CatalogModule, ChatModule],
  controllers: [ShareBoardController],
  providers: [ShareBoardService],
  exports: [ShareBoardService],
})
export class ShareBoardModule {}
