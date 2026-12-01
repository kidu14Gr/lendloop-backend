import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Disk, StorageFileNotFoundError } from '@nestjs/storage';
import type { Env } from '../../config/env.schema.js';
import {
  ObjectStorage,
  type SignedUpload,
  type StoredObject,
} from './object-storage.js';

const UPLOAD_URL_TTL = '10m';
const DOWNLOAD_URL_TTL = '1h';

/** Any S3-compatible service (AWS S3, Cloudflare R2, SeaweedFS…) via @nestjs/storage. */
@Injectable()
export class S3ObjectStorage extends ObjectStorage {
  private readonly disk: S3Disk;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.disk = new S3Disk({
      endpoint: config.get('STORAGE_ENDPOINT', { infer: true }),
      region: config.get('STORAGE_REGION', { infer: true }),
      bucket: config.get('STORAGE_BUCKET', { infer: true }),
      forcePathStyle: config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }),
      credentials: {
        accessKeyId: config.get('STORAGE_ACCESS_KEY_ID', { infer: true }),
        secretAccessKey: config.get('STORAGE_SECRET_ACCESS_KEY', {
          infer: true,
        }),
      },
    });
  }

  async createUpload(
    key: string,
    file: { contentType: string; contentLength: number },
  ): Promise<SignedUpload> {
    const upload = await this.disk.signedUpload(key, {
      contentType: file.contentType,
      contentLength: file.contentLength,
      expiresIn: UPLOAD_URL_TTL,
    });
    return {
      url: upload.url,
      method: 'PUT',
      headers: upload.headers,
      expiresAt: new Date(upload.expiresAt),
    };
  }

  async stat(key: string): Promise<StoredObject | null> {
    try {
      const file = await this.disk.stat(key);
      return { size: file.size };
    } catch (error) {
      if (error instanceof StorageFileNotFoundError) return null;
      throw error;
    }
  }

  downloadUrl(key: string): Promise<string> {
    return Promise.resolve(
      this.disk.signedUrl(key, { expiresIn: DOWNLOAD_URL_TTL }),
    );
  }

  async delete(key: string): Promise<void> {
    await this.disk.delete(key);
  }
}
