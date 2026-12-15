import { HttpStatus, Injectable } from '@nestjs/common';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { toPricingView } from '../../common/utils/money.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import {
  type Listing,
  type ListingStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ObjectStorage } from '../../infra/storage/object-storage.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../catalog/categories.service.js';
import { localize } from '../catalog/localize.js';
import { OPEN_STATUSES } from '../loans/loan-rules.js';
import type { ListingActor } from './listing-actor.js';
import type {
  BlockedPeriodInput,
  CreateListingInput,
  ListListingsQuery,
  PricingInput,
  UpdateListingInput,
} from './listings.schemas.js';

/** Same threshold as catalog search (measured on Amharic and English). */
const FUZZY_THRESHOLD = 0.45;
const SEARCH_LIMIT = 500;

/** Statuses only the owner (and moderators) can see. */
const PRIVATE_STATUSES: ListingStatus[] = ['DRAFT', 'PAUSED', 'ARCHIVED'];

const summaryInclude = {
  owner: { select: { id: true, displayName: true, avatarUrl: true } },
  category: { select: { id: true, slug: true, translations: true } },
  photos: { orderBy: { sortOrder: 'asc' }, take: 1 },
} satisfies Prisma.ListingInclude;

/** Detail relations; blocked periods that already ended are left out. */
const detailInclude = (now: Date) =>
  ({
    owner: { select: { id: true, displayName: true, avatarUrl: true } },
    category: { select: { id: true, slug: true, translations: true } },
    photos: { orderBy: { sortOrder: 'asc' } },
    blockedPeriods: {
      where: { endsAt: { gt: now } },
      orderBy: { startsAt: 'asc' },
    },
  }) satisfies Prisma.ListingInclude;

type ListingSummaryRow = Prisma.ListingGetPayload<{
  include: typeof summaryInclude;
}>;
type ListingDetailRow = Prisma.ListingGetPayload<{
  include: ReturnType<typeof detailInclude>;
}>;

/** DB columns for a price, keeping the CHECK constraints satisfied. */
function pricingColumns(
  pricing: PricingInput,
  depositMinor: number | null,
  fallbackCurrency: string,
) {
  const currency =
    pricing.type === 'PAID'
      ? (pricing.currency ?? fallbackCurrency)
      : depositMinor !== null
        ? fallbackCurrency
        : null;
  return {
    pricingType: pricing.type,
    priceMinor: pricing.type === 'PAID' ? pricing.amountMinor : null,
    pricingPeriod: pricing.type === 'PAID' ? pricing.period : null,
    currency,
    depositMinor,
  };
}

function pricingFromRow(listing: Listing): PricingInput {
  return listing.pricingType === 'PAID' &&
    listing.priceMinor !== null &&
    listing.pricingPeriod
    ? {
        type: 'PAID',
        amountMinor: listing.priceMinor,
        currency: listing.currency ?? undefined,
        period: listing.pricingPeriod,
      }
    : { type: 'FREE' };
}

@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    private readonly categories: CategoriesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Read ───────────────────────────────────────────────────────

  async list(
    actor: ListingActor,
    communityId: string,
    query: ListListingsQuery,
  ) {
    const where: Prisma.ListingWhereInput = { communityId, deletedAt: null };

    if (query.owner === 'me') {
      where.ownerId = actor.userId;
    } else {
      where.status = 'ACTIVE';
      if (query.owner) where.ownerId = query.owner;
    }
    if (query.categoryId) {
      where.OR = [
        { categoryId: query.categoryId },
        { category: { parentId: query.categoryId } },
      ];
    }
    if (query.pricing) where.pricingType = query.pricing;
    if (query.maxPriceMinor) {
      where.pricingType = 'PAID';
      where.priceMinor = { lte: query.maxPriceMinor };
    }
    if (query.condition) where.condition = query.condition;
    if (query.availableFrom || query.availableTo) {
      if (!query.availableFrom || !query.availableTo) {
        throw this.validation(
          query.availableFrom ? 'availableTo' : 'availableFrom',
          'Provide both availableFrom and availableTo',
        );
      }
      const from = new Date(query.availableFrom);
      const to = new Date(query.availableTo);
      where.blockedPeriods = {
        none: { startsAt: { lt: to }, endsAt: { gt: from } },
      };
      // Single-unit items already lent out in the window are hidden too.
      // (Multi-unit items stay listed; the exact check runs on request/approve.)
      where.AND = [
        {
          OR: [
            { quantity: { gt: 1 } },
            {
              loans: {
                none: {
                  OR: [
                    {
                      status: { in: ['APPROVED', 'PICKED_UP'] },
                      startsAt: { lt: to },
                      endsAt: { gt: from },
                    },
                    { status: 'OVERDUE', startsAt: { lt: to } },
                  ],
                },
              },
            },
          ],
        },
      ];
    }
    if (query.q) where.id = { in: await this.searchIds(communityId, query.q) };

    const rows = await this.prisma.listing.findMany({
      where,
      include: summaryInclude,
      orderBy: { id: query.sort === 'newest' ? 'desc' : 'asc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: await Promise.all(page.items.map((row) => this.toSummary(row))),
    };
  }

  async get(actor: ListingActor, communityId: string, id: string) {
    const listing = await this.prisma.listing.findFirst({
      where: { id, communityId, deletedAt: null },
      include: detailInclude(new Date()),
    });
    if (
      !listing ||
      (PRIVATE_STATUSES.includes(listing.status) &&
        listing.ownerId !== actor.userId &&
        !actor.canModerate)
    ) {
      throw this.notFound();
    }
    return this.toDetail(listing);
  }

  // ── Write ──────────────────────────────────────────────────────

  async create(
    actor: ListingActor,
    communityId: string,
    input: CreateListingInput,
  ) {
    const community = await this.prisma.community.findUniqueOrThrow({
      where: { id: communityId },
      select: { currency: true },
    });
    await this.categories.assertUsable(input.categoryId, communityId, 'RENTAL');
    if (input.catalogItemId) await this.assertCatalogItem(input.catalogItemId);

    const listing = await this.prisma.listing.create({
      data: {
        communityId,
        ownerId: actor.userId,
        categoryId: input.categoryId,
        catalogItemId: input.catalogItemId ?? null,
        title: input.title,
        description: input.description ?? null,
        language: input.language ?? RequestContext.locale,
        condition: input.condition,
        status: input.status,
        quantity: input.quantity,
        pickupNotes: input.pickupNotes ?? null,
        ...pricingColumns(
          input.pricing,
          input.depositMinor ?? null,
          community.currency,
        ),
      },
    });
    if (listing.status === 'ACTIVE') await this.announce(listing);
    return this.get(actor, communityId, listing.id);
  }

  /**
   * Owners edit everything. Moderators who aren't the owner may only change
   * the status to PAUSED or ARCHIVED (audited).
   */
  async update(
    actor: ListingActor,
    communityId: string,
    id: string,
    input: UpdateListingInput,
  ) {
    const listing = await this.findOwnedOrModerated(
      actor,
      communityId,
      id,
      input,
    );
    const isOwner = listing.ownerId === actor.userId;

    if (input.categoryId && input.categoryId !== listing.categoryId) {
      await this.categories.assertUsable(
        input.categoryId,
        communityId,
        'RENTAL',
      );
    }
    if (input.catalogItemId) await this.assertCatalogItem(input.catalogItemId);

    let pricing = {};
    if (input.pricing !== undefined || input.depositMinor !== undefined) {
      const community = await this.prisma.community.findUniqueOrThrow({
        where: { id: communityId },
        select: { currency: true },
      });
      pricing = pricingColumns(
        input.pricing ?? pricingFromRow(listing),
        input.depositMinor !== undefined
          ? input.depositMinor
          : listing.depositMinor,
        listing.currency ?? community.currency,
      );
    }

    const { pricing: _ignored, depositMinor: _deposit, ...fields } = input;
    await this.prisma.$transaction(async (tx) => {
      await tx.listing.update({
        where: { id },
        data: { ...fields, ...pricing },
      });
      if (!isOwner) {
        await this.audit.record(
          {
            action: 'listing.moderated',
            entityType: 'listing',
            entityId: id,
            communityId,
            metadata: {
              ownerId: listing.ownerId,
              from: listing.status,
              to: input.status ?? null,
            },
          },
          tx,
        );
      }
    });
    // First time live (published from a draft): tell the neighbors.
    if (isOwner && listing.status === 'DRAFT' && input.status === 'ACTIVE') {
      await this.announce({ ...listing, title: input.title ?? listing.title });
    }
    return this.get(actor, communityId, id);
  }

  private announce(listing: {
    id: string;
    communityId: string;
    ownerId: string;
    title: string;
  }): Promise<void> {
    return this.notifications.announce(
      listing.communityId,
      listing.ownerId,
      'listing.published',
      { listingId: listing.id, listingTitle: listing.title },
    );
  }

  /** Soft delete (loans and reviews keep pointing at it). Owner or moderator. */
  async remove(
    actor: ListingActor,
    communityId: string,
    id: string,
  ): Promise<void> {
    const listing = await this.findListing(communityId, id);
    const isOwner = listing.ownerId === actor.userId;
    if (!isOwner && !actor.canModerate) throw this.notOwner();

    // Loans reference the listing; finish or resolve them first. Pending
    // requests can't be approved once the listing is gone.
    const openLoans = await this.prisma.loan.count({
      where: { listingId: id, status: { in: [...OPEN_STATUSES] } },
    });
    if (openLoans) {
      throw new AppException(
        ErrorCode.LISTING_HAS_ACTIVE_LOANS,
        HttpStatus.CONFLICT,
        {
          params: { count: openLoans },
        },
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.listing.update({
        where: { id },
        data: { deletedAt: new Date(), status: 'ARCHIVED' },
      });
      if (!isOwner) {
        await this.audit.record(
          {
            action: 'listing.removed',
            entityType: 'listing',
            entityId: id,
            communityId,
            metadata: { ownerId: listing.ownerId, title: listing.title },
          },
          tx,
        );
      }
    });
  }

  // ── Blocked periods (owner marks dates the item isn't available) ──

  async addBlockedPeriod(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    input: BlockedPeriodInput,
  ) {
    await this.findOwned(actor, communityId, listingId);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);

    return this.prisma.$transaction(async (tx) => {
      // Serialize concurrent additions for this listing.
      await tx.$queryRaw`SELECT 1 FROM "listings" WHERE "id" = ${listingId}::uuid FOR UPDATE`;
      const overlap = await tx.listingBlockedPeriod.count({
        where: {
          listingId,
          startsAt: { lt: endsAt },
          endsAt: { gt: startsAt },
        },
      });
      if (overlap) {
        throw new AppException(
          ErrorCode.BLOCKED_PERIOD_OVERLAP,
          HttpStatus.CONFLICT,
        );
      }
      const period = await tx.listingBlockedPeriod.create({
        data: { listingId, startsAt, endsAt, reason: input.reason ?? null },
      });
      return {
        id: period.id,
        startsAt: period.startsAt,
        endsAt: period.endsAt,
        reason: period.reason,
      };
    });
  }

  async removeBlockedPeriod(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    periodId: string,
  ): Promise<void> {
    await this.findOwned(actor, communityId, listingId);
    const { count } = await this.prisma.listingBlockedPeriod.deleteMany({
      where: { id: periodId, listingId },
    });
    if (!count) {
      throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
        message: 'Blocked period not found',
      });
    }
  }

  // ── Shared helpers (also used by ListingPhotosService) ─────────

  /** A live listing of the community, or 404. */
  async findListing(communityId: string, id: string): Promise<Listing> {
    const listing = await this.prisma.listing.findFirst({
      where: { id, communityId, deletedAt: null },
    });
    if (!listing) throw this.notFound();
    return listing;
  }

  /** The listing if the actor owns it; 403 otherwise. */
  async findOwned(
    actor: ListingActor,
    communityId: string,
    id: string,
  ): Promise<Listing> {
    const listing = await this.findListing(communityId, id);
    if (listing.ownerId !== actor.userId) throw this.notOwner();
    return listing;
  }

  private async findOwnedOrModerated(
    actor: ListingActor,
    communityId: string,
    id: string,
    input: UpdateListingInput,
  ): Promise<Listing> {
    const listing = await this.findListing(communityId, id);
    if (listing.ownerId === actor.userId) return listing;

    const statusOnly = Object.keys(input).every((key) => key === 'status');
    const allowed =
      actor.canModerate &&
      statusOnly &&
      (input.status === 'PAUSED' || input.status === 'ARCHIVED');
    if (!allowed) throw this.notOwner();
    return listing;
  }

  private async assertCatalogItem(id: string): Promise<void> {
    const item = await this.prisma.catalogItem.findFirst({
      where: { id, isActive: true },
      select: { id: true },
    });
    if (!item) {
      throw new AppException(
        ErrorCode.CATALOG_ITEM_NOT_USABLE,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  /** Listing ids whose title/description match `q` (substring or typo-tolerant). */
  private async searchIds(communityId: string, q: string): Promise<string[]> {
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "listings"
      WHERE "community_id" = ${communityId}::uuid
        AND "deleted_at" IS NULL
        AND ("title" ILIKE ${pattern}
          OR "description" ILIKE ${pattern}
          OR word_similarity(${q}, "title") > ${FUZZY_THRESHOLD})
      ORDER BY word_similarity(${q}, "title") DESC
      LIMIT ${SEARCH_LIMIT}`;
    return rows.map((r) => r.id);
  }

  private async toSummary(row: ListingSummaryRow) {
    const cover = row.photos[0];
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      condition: row.condition,
      pricing: toPricingView(row),
      depositMinor: row.depositMinor,
      currency: row.currency,
      quantity: row.quantity,
      category: {
        id: row.category.id,
        name: localize(row.category.translations, row.category.slug).name,
      },
      owner: row.owner,
      coverPhotoUrl: cover
        ? await this.storage.downloadUrl(cover.storageKey)
        : null,
      createdAt: row.createdAt,
    };
  }

  private async toDetail(row: ListingDetailRow) {
    return {
      id: row.id,
      communityId: row.communityId,
      title: row.title,
      description: row.description,
      language: row.language,
      status: row.status,
      condition: row.condition,
      pricing: toPricingView(row),
      depositMinor: row.depositMinor,
      currency: row.currency,
      quantity: row.quantity,
      pickupNotes: row.pickupNotes,
      catalogItemId: row.catalogItemId,
      category: {
        id: row.category.id,
        name: localize(row.category.translations, row.category.slug).name,
      },
      owner: row.owner,
      photos: await Promise.all(
        row.photos.map(async (photo) => ({
          id: photo.id,
          url: await this.storage.downloadUrl(photo.storageKey),
          width: photo.width,
          height: photo.height,
          sortOrder: photo.sortOrder,
        })),
      ),
      blockedPeriods: row.blockedPeriods.map((p) => ({
        id: p.id,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        reason: p.reason,
      })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private validation(field: string, message: string): AppException {
    return new AppException(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      {
        message: 'Request validation failed',
        details: [{ field, message }],
      },
    );
  }

  private notOwner(): AppException {
    return new AppException(ErrorCode.NOT_LISTING_OWNER, HttpStatus.FORBIDDEN);
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Listing not found',
    });
  }
}
