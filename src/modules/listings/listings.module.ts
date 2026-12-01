import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ListingPhotosService } from './listing-photos.service.js';
import { ListingsController } from './listings.controller.js';
import { ListingsService } from './listings.service.js';

/** Rentals tab: listings, photos and blocked dates. */
@Module({
  imports: [CatalogModule],
  controllers: [ListingsController],
  providers: [ListingsService, ListingPhotosService],
  exports: [ListingsService],
})
export class ListingsModule {}
