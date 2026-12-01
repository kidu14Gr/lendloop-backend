import { Module } from '@nestjs/common';
import { CatalogItemsService } from './catalog-items.service.js';
import {
  AdminCatalogItemsController,
  AdminCategoriesController,
  CatalogItemsController,
  CategoriesController,
  CommunityCategoriesController,
} from './catalog.controllers.js';
import { CategoriesService } from './categories.service.js';

/** Categories (global + per community) and catalog item templates, EN/AM. */
@Module({
  controllers: [
    CategoriesController,
    CatalogItemsController,
    AdminCategoriesController,
    AdminCatalogItemsController,
    CommunityCategoriesController,
  ],
  providers: [CategoriesService, CatalogItemsService],
  exports: [CategoriesService, CatalogItemsService],
})
export class CatalogModule {}
