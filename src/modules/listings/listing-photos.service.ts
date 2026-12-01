import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { ObjectStorage } from '../../infra/storage/object-storage.js';
import {
  buildObjectKey,
  UPLOAD_POLICIES,
} from '../../infra/storage/upload-policy.js';
import type { ListingActor } from './listing-actor.js';
import { MAX_PHOTOS_PER_LISTING } from './listings.schemas.js';
import { ListingsService } from './listings.service.js';

const KEY_PATTERN =
  /^listings\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|heic)$/;

/**
 * Photo upload in three steps, so file bytes never pass through the API:
 * 1. `requestUpload` → signed PUT URL for one file of a declared type/size;
 * 2. the client PUTs the file straight to storage;
 * 3. `confirm` → the API checks the object exists and records the photo.
 * Unconfirmed uploads are cleaned up by a background job (Phase 9).
 */
@Injectable()
export class ListingPhotosService {
  private readonly logger = new Logger(ListingPhotosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    private readonly listings: ListingsService,
  ) {}

  async requestUpload(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    file: { contentType: string; contentLength: number },
  ) {
    await this.listings.findOwned(actor, communityId, listingId);
    await this.assertBelowLimit(listingId);

    const key = buildObjectKey(
      `listings/${listingId}`,
      'listingPhoto',
      file.contentType,
    );
    const upload = await this.storage.createUpload(key, file);
    return { key, ...upload };
  }

  async confirm(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    key: string,
  ) {
    await this.listings.findOwned(actor, communityId, listingId);
    if (!KEY_PATTERN.test(key) || !key.startsWith(`listings/${listingId}/`)) {
      throw this.uploadNotFound();
    }

    const photo = await this.prisma.$transaction(async (tx) => {
      // Serialize confirmations for this listing (photo limit, sort order).
      await tx.$queryRaw`SELECT 1 FROM "listings" WHERE "id" = ${listingId}::uuid FOR UPDATE`;

      const existing = await tx.listingPhoto.findFirst({
        where: { listingId, storageKey: key },
      });
      if (existing) return existing; // confirming twice is harmless

      await this.assertBelowLimit(listingId, tx);
      const stored = await this.storage.stat(key);
      if (!stored) throw this.uploadNotFound();
      if (stored.size > UPLOAD_POLICIES.listingPhoto.maxBytes) {
        await this.deleteObject(key);
        throw new AppException(
          ErrorCode.UPLOAD_TOO_LARGE,
          HttpStatus.UNPROCESSABLE_ENTITY,
          {
            params: { maxBytes: UPLOAD_POLICIES.listingPhoto.maxBytes },
          },
        );
      }

      const last = await tx.listingPhoto.findFirst({
        where: { listingId },
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true },
      });
      return tx.listingPhoto.create({
        data: {
          listingId,
          storageKey: key,
          sortOrder: (last?.sortOrder ?? -1) + 1,
        },
      });
    });

    return {
      id: photo.id,
      url: await this.storage.downloadUrl(photo.storageKey),
      sortOrder: photo.sortOrder,
    };
  }

  /** Owner, or a moderator removing an inappropriate photo. */
  async remove(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    photoId: string,
  ): Promise<void> {
    const listing = await this.listings.findListing(communityId, listingId);
    if (listing.ownerId !== actor.userId && !actor.canModerate) {
      throw new AppException(ErrorCode.NOT_LISTING_OWNER, HttpStatus.FORBIDDEN);
    }
    const photo = await this.prisma.listingPhoto.findFirst({
      where: { id: photoId, listingId },
    });
    if (!photo) {
      throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
        message: 'Photo not found',
      });
    }
    await this.prisma.listingPhoto.delete({ where: { id: photo.id } });
    await this.deleteObject(photo.storageKey);
  }

  /** `photoIds` must list every photo of the listing exactly once. */
  async reorder(
    actor: ListingActor,
    communityId: string,
    listingId: string,
    photoIds: string[],
  ): Promise<{ id: string; sortOrder: number }[]> {
    await this.listings.findOwned(actor, communityId, listingId);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.listingPhoto.findMany({
        where: { listingId },
        select: { id: true },
      });
      const same =
        new Set(photoIds).size === photoIds.length &&
        photoIds.length === current.length &&
        current.every((p) => photoIds.includes(p.id));
      if (!same) {
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          {
            message: 'Request validation failed',
            details: [
              {
                field: 'photoIds',
                message: 'Must list every photo of the listing once',
              },
            ],
          },
        );
      }
      for (const [index, id] of photoIds.entries()) {
        await tx.listingPhoto.update({
          where: { id },
          data: { sortOrder: index },
        });
      }
      return photoIds.map((id, sortOrder) => ({ id, sortOrder }));
    });
  }

  private async assertBelowLimit(
    listingId: string,
    client: Pick<PrismaService, 'listingPhoto'> = this.prisma,
  ): Promise<void> {
    const count = await client.listingPhoto.count({ where: { listingId } });
    if (count >= MAX_PHOTOS_PER_LISTING) {
      throw new AppException(
        ErrorCode.PHOTO_LIMIT_REACHED,
        HttpStatus.CONFLICT,
        {
          params: { max: MAX_PHOTOS_PER_LISTING },
        },
      );
    }
  }

  /** Storage cleanup never fails the request; leftovers are swept by a job. */
  private async deleteObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn('Could not delete object', {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private uploadNotFound(): AppException {
    return new AppException(
      ErrorCode.UPLOAD_NOT_FOUND,
      HttpStatus.UNPROCESSABLE_ENTITY,
      {
        message: 'Upload the file to the signed URL first',
      },
    );
  }
}
