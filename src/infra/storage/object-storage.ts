/**
 * Provider-neutral object storage. Features depend on this abstract class
 * (also the DI token); `S3ObjectStorage` implements it for any S3-compatible
 * service, and tests swap in an in-memory fake.
 *
 * Files are private: clients upload with a short-lived signed PUT URL and
 * read with short-lived signed GET URLs. The API never proxies file bytes.
 */

export interface SignedUpload {
  url: string;
  method: 'PUT';
  /** Headers the client must send exactly (Content-Type, Content-Length…). */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface StoredObject {
  size: number;
}

export abstract class ObjectStorage {
  /**
   * A URL the client can PUT one file to. The signature covers the content
   * type and exact length, so the storage refuses anything else (403).
   */
  abstract createUpload(
    key: string,
    file: { contentType: string; contentLength: number },
  ): Promise<SignedUpload>;

  /** Object metadata, or null when nothing was uploaded under `key`. */
  abstract stat(key: string): Promise<StoredObject | null>;

  /** Short-lived URL to display/download the file. */
  abstract downloadUrl(key: string): Promise<string>;

  abstract delete(key: string): Promise<void>;
}
