import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { Permission } from '../auth/permissions.js';
import { listingActor } from './listing-actor.js';
import { ListingPhotosService } from './listing-photos.service.js';
import {
  type BlockedPeriodInput,
  blockedPeriodSchema,
  type CreateListingInput,
  confirmPhotoSchema,
  createListingSchema,
  type ListListingsQuery,
  listListingsQuerySchema,
  photoUploadRequestSchema,
  reorderPhotosSchema,
  type UpdateListingInput,
  updateListingSchema,
} from './listings.schemas.js';
import { ListingsService } from './listings.service.js';

const uuid = z.uuid();

/** The Rentals tab. Every route needs an active membership in the community. */
@ApiTags('listings (Rentals)')
@ApiBearerAuth()
@Controller('communities/:communityId/listings')
export class ListingsController {
  constructor(
    private readonly listings: ListingsService,
    private readonly photos: ListingPhotosService,
  ) {}

  @Get()
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary: 'Browse listings',
    description:
      'Active listings, newest first. Filters: q (title search, EN/AM, typo-tolerant), categoryId, pricing, maxPriceMinor, condition, availableFrom+availableTo. `owner=me` shows my own listings in every status.',
  })
  list(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Query({ schema: listListingsQuerySchema }) query: ListListingsQuery,
  ) {
    return this.listings.list(listingActor(user, req), communityId, query);
  }

  @Post()
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({
    summary: 'Create a listing',
    description:
      'Price is shown to borrowers before they request. Add photos afterwards.',
  })
  create(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Body({ schema: createListingSchema }) body: CreateListingInput,
  ) {
    return this.listings.create(listingActor(user, req), communityId, body);
  }

  @Get(':listingId')
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({ summary: 'Listing details (photos, price, blocked dates)' })
  get(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
  ) {
    return this.listings.get(listingActor(user, req), communityId, id);
  }

  @Patch(':listingId')
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary: 'Edit a listing (owner) or pause/archive it (moderator)',
  })
  update(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Body({ schema: updateListingSchema }) body: UpdateListingInput,
  ) {
    return this.listings.update(listingActor(user, req), communityId, id, body);
  }

  @Delete(':listingId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({
    summary: 'Delete a listing (owner) or remove it (moderator)',
  })
  remove(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
  ): Promise<void> {
    return this.listings.remove(listingActor(user, req), communityId, id);
  }

  // ── Photos ──

  @Post(':listingId/photos/upload-url')
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({
    summary: 'Step 1: get a signed URL to upload one photo',
    description:
      'PUT the file to `url` with exactly the returned `headers`, then confirm with POST /photos { key }. URLs expire after 10 minutes.',
  })
  requestPhotoUpload(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Body({ schema: photoUploadRequestSchema })
    body: z.infer<typeof photoUploadRequestSchema>,
  ) {
    return this.photos.requestUpload(
      listingActor(user, req),
      communityId,
      id,
      body,
    );
  }

  @Post(':listingId/photos')
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({ summary: 'Step 2: confirm an uploaded photo' })
  confirmPhoto(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Body({ schema: confirmPhotoSchema })
    body: z.infer<typeof confirmPhotoSchema>,
  ) {
    return this.photos.confirm(
      listingActor(user, req),
      communityId,
      id,
      body.key,
    );
  }

  @Put(':listingId/photos/order')
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({ summary: 'Reorder photos (the first one is the cover)' })
  reorderPhotos(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Body({ schema: reorderPhotosSchema })
    body: z.infer<typeof reorderPhotosSchema>,
  ) {
    return this.photos.reorder(
      listingActor(user, req),
      communityId,
      id,
      body.photoIds,
    );
  }

  @Delete(':listingId/photos/:photoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.COMMUNITY_READ)
  @ApiOperation({ summary: 'Delete a photo (owner or moderator)' })
  removePhoto(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Param('photoId', { schema: uuid }) photoId: string,
  ): Promise<void> {
    return this.photos.remove(
      listingActor(user, req),
      communityId,
      id,
      photoId,
    );
  }

  // ── Blocked dates ──

  @Post(':listingId/blocked-periods')
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({ summary: 'Mark dates when the item is not available' })
  addBlockedPeriod(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Body({ schema: blockedPeriodSchema }) body: BlockedPeriodInput,
  ) {
    return this.listings.addBlockedPeriod(
      listingActor(user, req),
      communityId,
      id,
      body,
    );
  }

  @Delete(':listingId/blocked-periods/:periodId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.LISTINGS_CREATE)
  @ApiOperation({ summary: 'Remove blocked dates' })
  removeBlockedPeriod(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: uuid }) communityId: string,
    @Param('listingId', { schema: uuid }) id: string,
    @Param('periodId', { schema: uuid }) periodId: string,
  ): Promise<void> {
    return this.listings.removeBlockedPeriod(
      listingActor(user, req),
      communityId,
      id,
      periodId,
    );
  }
}
