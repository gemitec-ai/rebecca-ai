/**
 * @fileoverview Constructor-DI Google Cloud Storage service implementation.
 * Manages uploading, downloading, and signed URL generation for private image assets.
 */

import { Storage, type Bucket } from '@google-cloud/storage';
import type { IStorageService } from '../types';

/** Required runtime settings for {@link GcsStorageService}. */
export interface GcsStorageConfig {
  readonly bucketName: string;
  readonly emulatorHost?: string;
}

/**
 * Manages object storage operations against a single configured GCS bucket.
 */
export class GcsStorageService implements IStorageService {
  private readonly bucket: Bucket;
  private readonly bucketName: string;
  private readonly emulatorHost?: string;

  constructor(config: GcsStorageConfig, storageClient?: Storage) {
    this.bucketName = config.bucketName;
    this.emulatorHost = config.emulatorHost;
    const client = storageClient ?? new Storage();
    this.bucket = client.bucket(this.bucketName);
  }

  /**
   * Uploads an image buffer to Google Cloud Storage privately.
   *
   * @param hash - A unique SHA-256 hash used as the destination filename.
   * @param buffer - The binary image data to upload.
   * @param mimeType - The MIME type associated with the image data.
   * @returns The internal Google Cloud Storage URI (`gs://...`).
   */
  public async uploadImage(hash: string, buffer: Buffer, mimeType: string): Promise<string> {
    const filePath = `images/${hash}`;
    const file = this.bucket.file(filePath);
    await file.save(buffer, {
      metadata: { contentType: mimeType },
    });
    return `gs://${this.bucketName}/${filePath}`;
  }

  /**
   * Downloads an image from a private Google Cloud Storage bucket.
   *
   * @throws Error When path traversal or a disallowed bucket URI is detected.
   */
  public async downloadImage(gsUri: string): Promise<Buffer> {
    if (gsUri.includes('..')) {
      throw new Error(`Path traversal detected in storage URI: ${gsUri}`);
    }
    const expectedPrefix = `gs://${this.bucketName}/`;
    if (gsUri.startsWith('gs://') && !gsUri.startsWith(expectedPrefix)) {
      throw new Error(`Disallowed storage bucket in URI: ${gsUri}`);
    }
    const filePath = gsUri.replace(expectedPrefix, '').replace(/^\/+/, '');
    if (!filePath || filePath.includes('..')) {
      throw new Error(`Invalid storage object path: ${gsUri}`);
    }
    const file = this.bucket.file(filePath);
    const [buffer] = await file.download();
    return buffer;
  }

  /**
   * Generates a time-limited v4 signed URL for direct client downloads from private Cloud Storage.
   *
   * @throws Error When the storage path is invalid or signed URL generation fails.
   */
  public async generateSignedUrl(
    storagePathOrGsUri: string,
    expiresInMinutes = 30,
  ): Promise<string> {
    const normalizedPath = storagePathOrGsUri.replace(/^gs:\/\/[^/]+\//, '').replace(/^\//, '');
    if (!normalizedPath || normalizedPath.includes('..')) {
      throw new Error(`Invalid storage path for signed URL: ${storagePathOrGsUri}`);
    }
    if (this.emulatorHost) {
      return `http://${this.emulatorHost}/v0/b/${this.bucket.name}/o/${encodeURIComponent(normalizedPath)}?alt=media`;
    }
    try {
      const file = this.bucket.file(normalizedPath);
      const [url] = await file.getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + expiresInMinutes * 60 * 1000,
      });
      return url;
    } catch (err) {
      throw new Error(`Failed to generate signed URL for ${normalizedPath}`, { cause: err });
    }
  }
}
