/**
 * @fileoverview Constructor-DI Google Cloud Storage service implementation.
 * Manages uploading, downloading, and signed URL generation for private image assets.
 */

import { Storage, type Bucket } from '@google-cloud/storage';
import { PassThroughClient } from 'google-auth-library';
import type { IStorageService } from '../types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Validates and normalizes a local Storage emulator endpoint origin.
 * Enforces `http:` protocol, explicit non-zero port, empty credentials, and loopback hostname.
 *
 * @throws Error When the endpoint is empty, malformed, non-HTTP, missing a port, has userinfo, or is non-loopback.
 */
function parseLoopbackEmulatorEndpoint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Storage emulator endpoint must not be blank.');
  }
  const withProtocol = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch (err) {
    throw new Error(`Invalid storage emulator endpoint "${trimmed}"`, { cause: err });
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`Storage emulator endpoint must use http:// protocol: "${trimmed}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Storage emulator endpoint must not contain credentials: "${trimmed}"`);
  }
  if (!parsed.port || parsed.port === '0') {
    throw new Error(`Storage emulator endpoint must specify an explicit non-zero port: "${trimmed}"`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Storage emulator endpoint must target a loopback host (127.0.0.1, localhost, or ::1): "${trimmed}"`,
    );
  }
  return parsed.origin;
}

/** Required runtime settings for {@link GcsStorageService}. */
export interface GcsStorageConfig {
  readonly bucketName: string;
  readonly emulatorHost?: string;
  readonly allowLocalStorageEmulator?: boolean;
}

/**
 * Manages object storage operations against a single configured GCS bucket.
 */
export class GcsStorageService implements IStorageService {
  private readonly bucket: Bucket;
  private readonly bucketName: string;
  private readonly emulatorEndpoint?: string;

  constructor(config: GcsStorageConfig, storageClient?: Storage) {
    this.bucketName = config.bucketName;
    // Fail-closed: only enable local emulator mode when explicitly opted in by dev/test config.
    const validatedEndpoint =
      config.allowLocalStorageEmulator === true && config.emulatorHost !== undefined
        ? parseLoopbackEmulatorEndpoint(config.emulatorHost)
        : undefined;
    this.emulatorEndpoint = validatedEndpoint;

    let client: Storage;
    if (storageClient) {
      client = storageClient;
    } else if (validatedEndpoint) {
      // `@google-cloud/storage` v9 requires an authClient even for custom endpoints;
      // restrict PassThroughClient strictly to validated loopback emulators in explicit dev/test mode.
      client = new Storage({
        apiEndpoint: validatedEndpoint,
        authClient: new PassThroughClient(),
      });
    } else {
      client = new Storage();
    }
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
    if (this.emulatorEndpoint) {
      return `${this.emulatorEndpoint}/v0/b/${this.bucket.name}/o/${encodeURIComponent(normalizedPath)}?alt=media`;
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
