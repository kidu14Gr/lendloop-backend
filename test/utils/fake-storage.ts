import {
  ObjectStorage,
  type SignedUpload,
  type StoredObject,
} from '../../src/infra/storage/object-storage.js';

/**
 * In-memory stand-in for S3. `createUpload` remembers the declared size;
 * tests call `simulateUpload(key)` to play the client's PUT.
 */
class FakeObjectStorage extends ObjectStorage {
  readonly objects = new Map<string, StoredObject>();
  private readonly declared = new Map<string, number>();

  createUpload(
    key: string,
    file: { contentType: string; contentLength: number },
  ): Promise<SignedUpload> {
    this.declared.set(key, file.contentLength);
    return Promise.resolve({
      url: `https://storage.test/${key}?signature=fake`,
      method: 'PUT',
      headers: {
        'Content-Type': file.contentType,
        'Content-Length': String(file.contentLength),
      },
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
  }

  /** The client's PUT to the signed URL (optionally with another size). */
  simulateUpload(key: string, size = this.declared.get(key) ?? 1): void {
    this.objects.set(key, { size });
  }

  stat(key: string): Promise<StoredObject | null> {
    return Promise.resolve(this.objects.get(key) ?? null);
  }

  downloadUrl(key: string): Promise<string> {
    return Promise.resolve(`https://storage.test/${key}?download=fake`);
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}

export const fakeStorage = new FakeObjectStorage();
