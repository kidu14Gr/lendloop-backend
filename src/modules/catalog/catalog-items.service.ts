import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  cursorArgs,
  type PaginationQuery,
  toPage,
} from '../../common/utils/pagination.js';
import { type CatalogItem, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreateCatalogItemInput,
  ListCatalogItemsQuery,
  UpdateCatalogItemInput,
} from './catalog.schemas.js';
import { localize } from './localize.js';

/** Max matches considered for a name search before pagination. */
const SEARCH_LIMIT = 500;

/**
 * Trigram word similarity needed for a fuzzy match. Measured: English typos
 * score ~0.8; unrelated Amharic words that share a syllable score 0.40 (each
 * Ge'ez character is a syllable, so words are short). Partial Amharic input
 * is covered by the substring match instead.
 */
const FUZZY_THRESHOLD = 0.45;

function suggestedPrice(item: CatalogItem) {
  return item.suggestedPriceMinor !== null &&
    item.suggestedCurrency &&
    item.suggestedPricingPeriod
    ? {
        amountMinor: item.suggestedPriceMinor,
        currency: item.suggestedCurrency,
        period: item.suggestedPricingPeriod,
      }
    : null;
}

/** What members see when picking a template for a new listing. */
function toView(item: CatalogItem) {
  return {
    id: item.id,
    slug: item.slug,
    categoryId: item.categoryId,
    ...localize(item.translations, item.slug),
    imageKey: item.imageKey,
    suggestedPrice: suggestedPrice(item),
  };
}

function toAdminView(item: CatalogItem) {
  return {
    id: item.id,
    slug: item.slug,
    categoryId: item.categoryId,
    translations: item.translations,
    imageKey: item.imageKey,
    suggestedPrice: suggestedPrice(item),
    sortOrder: item.sortOrder,
    isActive: item.isActive,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function priceColumns(price: CreateCatalogItemInput['suggestedPrice']) {
  if (price === undefined) return {};
  return {
    suggestedPriceMinor: price?.amountMinor ?? null,
    suggestedCurrency: price?.currency ?? null,
    suggestedPricingPeriod: price?.period ?? null,
  };
}

/**
 * Catalog items are platform-managed templates ("Electric drill",
 * "Extension ladder") under global categories. Members start a listing from
 * one (Phase 6) and get the name, category and suggested price pre-filled.
 */
@Injectable()
export class CatalogItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Active templates whose category is active, in the request's language. */
  async list(query: ListCatalogItemsQuery) {
    const where: Prisma.CatalogItemWhereInput = {
      isActive: true,
      category: { isActive: true },
    };
    if (query.categoryId) {
      // A top-level category includes its children's items.
      where.OR = [
        { categoryId: query.categoryId },
        { category: { parentId: query.categoryId } },
      ];
    }
    if (query.q) where.id = { in: await this.searchIds(query.q) };

    const rows = await this.prisma.catalogItem.findMany({
      where,
      orderBy: { id: 'asc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return { ...page, items: page.items.map(toView) };
  }

  async get(id: string) {
    const item = await this.prisma.catalogItem.findFirst({
      where: { id, isActive: true, category: { isActive: true } },
    });
    if (!item) throw this.notFound();
    return toView(item);
  }

  async adminList(query: PaginationQuery & { includeInactive: boolean }) {
    const rows = await this.prisma.catalogItem.findMany({
      where: query.includeInactive ? {} : { isActive: true },
      orderBy: { id: 'asc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return { ...page, items: page.items.map(toAdminView) };
  }

  async create(input: CreateCatalogItemInput) {
    return this.withSlugCheck(input.slug, () =>
      this.prisma.$transaction(async (tx) => {
        await this.assertGlobalCategory(tx, input.categoryId);
        const item = await tx.catalogItem.create({
          data: {
            slug: input.slug,
            categoryId: input.categoryId,
            translations: input.translations,
            sortOrder: input.sortOrder,
            isActive: input.isActive,
            ...priceColumns(input.suggestedPrice),
          },
        });
        await this.audit.record(
          {
            action: 'catalog_item.created',
            entityType: 'catalog_item',
            entityId: item.id,
            metadata: { slug: item.slug },
          },
          tx,
        );
        return toAdminView(item);
      }),
    );
  }

  async update(id: string, input: UpdateCatalogItemInput) {
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.catalogItem.count({ where: { id } });
      if (!exists) throw this.notFound();
      if (input.categoryId)
        await this.assertGlobalCategory(tx, input.categoryId);

      const item = await tx.catalogItem.update({
        where: { id },
        data: {
          categoryId: input.categoryId,
          translations: input.translations,
          sortOrder: input.sortOrder,
          isActive: input.isActive,
          ...priceColumns(input.suggestedPrice),
        },
      });
      await this.audit.record(
        {
          action: 'catalog_item.updated',
          entityType: 'catalog_item',
          entityId: id,
          metadata: { changes: input as Prisma.InputJsonObject },
        },
        tx,
      );
      return toAdminView(item);
    });
  }

  /**
   * Ids whose English or Amharic name matches `q`: substring match, or
   * trigram word similarity for typos (works for Ge'ez script too).
   */
  private async searchIds(q: string): Promise<string[]> {
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "catalog_items"
      WHERE "translations"->'en'->>'name' ILIKE ${pattern}
         OR "translations"->'am'->>'name' ILIKE ${pattern}
         OR word_similarity(${q}, "translations"->'en'->>'name') > ${FUZZY_THRESHOLD}
         OR word_similarity(${q}, coalesce("translations"->'am'->>'name', '')) > ${FUZZY_THRESHOLD}
      LIMIT ${SEARCH_LIMIT}`;
    return rows.map((r) => r.id);
  }

  /** Templates live under global categories only. */
  private async assertGlobalCategory(
    tx: Prisma.TransactionClient,
    categoryId: string,
  ): Promise<void> {
    const category = await tx.category.findUnique({
      where: { id: categoryId },
    });
    if (!category || category.communityId !== null) {
      throw new AppException(
        ErrorCode.CATEGORY_NOT_USABLE,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { params: { reason: category ? 'community' : 'not_found' } },
      );
    }
  }

  private async withSlugCheck<T>(
    slug: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(ErrorCode.SLUG_TAKEN, HttpStatus.CONFLICT, {
          params: { slug },
        });
      }
      throw error;
    }
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Catalog item not found',
    });
  }
}
