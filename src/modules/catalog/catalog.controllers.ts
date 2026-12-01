import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { Permission } from '../auth/permissions.js';
import { CatalogItemsService } from './catalog-items.service.js';
import {
  adminListQuerySchema,
  type CreateCatalogItemInput,
  type CreateCategoryInput,
  createCatalogItemSchema,
  createCategorySchema,
  type ListCatalogItemsQuery,
  type ListCategoriesQuery,
  listCatalogItemsQuerySchema,
  listCategoriesQuerySchema,
  type UpdateCatalogItemInput,
  type UpdateCategoryInput,
  updateCatalogItemSchema,
  updateCategorySchema,
} from './catalog.schemas.js';
import { CategoriesService } from './categories.service.js';

const id = z.uuid();
const adminCatalogListQuery = paginationQuerySchema.extend(
  adminListQuerySchema.shape,
);

// ── Read side: any signed-in user, localized ──────────────────────

@ApiTags('categories')
@ApiBearerAuth()
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ApiOperation({
    summary: 'Category tree for a tab',
    description:
      '`scope=RENTAL` (Rentals tab) or `scope=SHARE` (Neighbor Share tab); BOTH-scoped categories appear in both. ' +
      'Pass `communityId` to include that community’s own categories. Names follow the request language.',
  })
  tree(
    @Query({ schema: listCategoriesQuerySchema }) query: ListCategoriesQuery,
  ) {
    return this.categories.tree(query);
  }
}

@ApiTags('catalog')
@ApiBearerAuth()
@Controller('catalog-items')
export class CatalogItemsController {
  constructor(private readonly catalog: CatalogItemsService) {}

  @Get()
  @ApiOperation({
    summary: 'Browse or search item templates',
    description:
      'Used when creating a listing. `q` matches English or Amharic names, typo-tolerant.',
  })
  list(
    @Query({ schema: listCatalogItemsQuerySchema })
    query: ListCatalogItemsQuery,
  ) {
    return this.catalog.list(query);
  }

  @Get(':catalogItemId')
  @ApiOperation({ summary: 'One item template' })
  get(@Param('catalogItemId', { schema: id }) itemId: string) {
    return this.catalog.get(itemId);
  }
}

// ── Platform admin: global categories and the catalog ─────────────

@ApiTags('admin: catalog')
@ApiBearerAuth()
@RequirePermissions(Permission.PLATFORM_CATALOG_MANAGE)
@Controller('admin/categories')
export class AdminCategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ApiOperation({
    summary: 'All global categories (incl. inactive, all languages)',
  })
  list() {
    return this.categories.adminList(null);
  }

  @Post()
  @ApiOperation({ summary: 'Create a global category' })
  create(@Body({ schema: createCategorySchema }) body: CreateCategoryInput) {
    return this.categories.create(null, body);
  }

  @Patch(':categoryId')
  @ApiOperation({
    summary: 'Update a global category (set isActive=false to hide it)',
  })
  update(
    @Param('categoryId', { schema: id }) categoryId: string,
    @Body({ schema: updateCategorySchema }) body: UpdateCategoryInput,
  ) {
    return this.categories.update(null, categoryId, body);
  }
}

@ApiTags('admin: catalog')
@ApiBearerAuth()
@RequirePermissions(Permission.PLATFORM_CATALOG_MANAGE)
@Controller('admin/catalog-items')
export class AdminCatalogItemsController {
  constructor(private readonly catalog: CatalogItemsService) {}

  @Get()
  @ApiOperation({
    summary: 'All item templates (incl. inactive, all languages)',
  })
  list(
    @Query({ schema: adminCatalogListQuery })
    query: z.infer<typeof adminCatalogListQuery>,
  ) {
    return this.catalog.adminList(query);
  }

  @Post()
  @ApiOperation({ summary: 'Create an item template' })
  create(
    @Body({ schema: createCatalogItemSchema }) body: CreateCatalogItemInput,
  ) {
    return this.catalog.create(body);
  }

  @Patch(':catalogItemId')
  @ApiOperation({
    summary: 'Update an item template (set isActive=false to hide it)',
  })
  update(
    @Param('catalogItemId', { schema: id }) itemId: string,
    @Body({ schema: updateCatalogItemSchema }) body: UpdateCatalogItemInput,
  ) {
    return this.catalog.update(itemId, body);
  }
}

// ── Community admins: their own extra categories ──────────────────

@ApiTags('community categories')
@ApiBearerAuth()
@RequirePermissions(Permission.CATEGORIES_MANAGE)
@Controller('communities/:communityId/categories')
export class CommunityCategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ApiOperation({
    summary: "This community's own categories (incl. inactive, all languages)",
  })
  list(@Param('communityId', { schema: id }) communityId: string) {
    return this.categories.adminList(communityId);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a community category',
    description:
      'May sit under a global top-level category, e.g. a local "Injera baking" under "Kitchen".',
  })
  create(
    @Param('communityId', { schema: id }) communityId: string,
    @Body({ schema: createCategorySchema }) body: CreateCategoryInput,
  ) {
    return this.categories.create(communityId, body);
  }

  @Patch(':categoryId')
  @ApiOperation({ summary: 'Update a community category' })
  update(
    @Param('communityId', { schema: id }) communityId: string,
    @Param('categoryId', { schema: id }) categoryId: string,
    @Body({ schema: updateCategorySchema }) body: UpdateCategoryInput,
  ) {
    return this.categories.update(communityId, categoryId, body);
  }
}
