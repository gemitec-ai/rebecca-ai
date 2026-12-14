import { Storage, type Bucket } from '@google-cloud/storage';
import { detectRasterMimeByMagicBytes } from '../../../utils/loungeImage.utils';
import type {
  BotImageBinaryObject,
  IBotImageBinaryStoragePort,
} from '../ports/botImageBinaryStorage.port';

/** Strict character allowlist for Bot illustration asset identifiers surfaced via BFF image URLs. */
export const LOUNGE_GALLERY_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const SAFE_GCS_BUCKET_PATTERN = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const UNSAFE_URI_CONTROL_CHARS = /[\r\n\0\\]/;

/** Parsed bucket and object path extracted from a canonical `gs://` Bot catalog URI. */
export interface ParsedAllowedBotImageGsUri {
  readonly bucket: string;
  readonly objectPath: string;
}

/**
 * Builds the canonical authenticated BFF relative path for streaming an unlocked Bot illustration.
 *
 * @throws Error When `assetId` is empty or fails strict safe identifier validation.
 */
export function buildLoungeGalleryImagePath(assetId: string): string {
  const cleanId = assetId.trim();
  if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
    throw new Error('Invalid Bot gallery assetId');
  }
  return `/api/v1/lounge/gallery/${encodeURIComponent(cleanId)}/image`;
}

/**
 * Rewrites persisted `gs://` Bot catalog URIs into authenticated BFF proxy paths at response
 * boundaries so raw `gs://` URIs never reach the browser. Preserves non-`gs://` test/asset URLs.
 */
export function resolveLoungeGalleryResponseUrl(
  rawUrl: string | undefined,
  assetId: string | undefined,
): string | undefined {
  if (typeof rawUrl !== 'string') {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('gs://')) {
    if (typeof assetId !== 'string') {
      return undefined;
    }
    const cleanId = assetId.trim();
    if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
      return undefined;
    }
    return buildLoungeGalleryImagePath(cleanId);
  }
  return trimmed;
}

/**
 * Parses and authorizes a canonical `gs://<bucket>/<objectPath>` Bot catalog URI against bucket
 * isolation rules and path-traversal guards.
 */
export function parseAllowedBotImageGsUri(
  rawUrl: string,
  allowedBucketName: string | undefined,
  forbiddenBucketName: string | undefined,
): ParsedAllowedBotImageGsUri | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('gs://') || UNSAFE_URI_CONTROL_CHARS.test(trimmed)) {
    return null;
  }
  const remainder = trimmed.slice('gs://'.length);
  const slashIdx = remainder.indexOf('/');
  if (slashIdx <= 0) {
    return null;
  }
  const bucket = remainder.slice(0, slashIdx);
  const objectPath = remainder.slice(slashIdx + 1).replace(/^\/+/, '');
  if (!SAFE_GCS_BUCKET_PATTERN.test(bucket) || !objectPath) {
    return null;
  }
  const segments = objectPath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  if (forbiddenBucketName && bucket === forbiddenBucketName) {
    return null;
  }
  if (allowedBucketName && bucket !== allowedBucketName) {
    return null;
  }
  return { bucket, objectPath };
}

/**
 * Bounded per-process LRU memory cache for read-only Bot illustration WebP thumbnails.
 * Authorization (`requireActiveGeoEligibleUser` + `unlocked === true` ownership check) MUST always
 * execute before consulting this cache.
 */
export class BotImageThumbnailMemoryCache {
  private readonly entries = new Map<string, Buffer>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number = 128,
    private readonly maxTotalBytes: number = 16 * 1024 * 1024,
  ) {}

  /** Returns cached thumbnail bytes while updating LRU recency, or `null` on miss. */
  public get(cleanId: string): Buffer | null {
    const key = cleanId.trim();
    if (!key) {
      return null;
    }
    const hit = this.entries.get(key);
    if (!hit) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  /** Stores WebP thumbnail bytes under `cleanId`, evicting oldest entries above entry or byte limits. */
  public set(cleanId: string, buffer: Buffer): void {
    const key = cleanId.trim();
    if (!key) {
      throw new Error('Bot image thumbnail cache key must not be empty');
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.length;
      this.entries.delete(key);
    }
    if (buffer.length > this.maxTotalBytes) {
      return;
    }
    this.entries.set(key, buffer);
    this.totalBytes += buffer.length;
    this.evictIfNeeded();
  }

  /** Clears all cached thumbnails from memory. */
  public clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxTotalBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) {
        break;
      }
      const oldestBuf = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldestBuf) {
        this.totalBytes -= oldestBuf.length;
      }
    }
  }
}

/**
 * Read-only Cloud Storage adapter downloading private Bot illustrations and pre-cached
 * `thumbnails/<cleanId>.webp` assets into the Lounge BFF process.
 */
export class GcsBotImageBinaryStorageAdapter implements IBotImageBinaryStoragePort {
  private readonly bucket: Bucket;

  constructor(
    bucketName: string,
    storageClient: Storage = new Storage(),
  ) {
    const normalized = bucketName.trim();
    if (!normalized) {
      throw new Error('Bot image bucket name must not be empty');
    }
    this.bucket = storageClient.bucket(normalized);
  }

  /** @inheritdoc */
  public async readPreCachedThumbnail(cleanId: string): Promise<Buffer | null> {
    const normalized = cleanId.trim();
    if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(normalized)) {
      return null;
    }
    const thumbPath = `thumbnails/${normalized}.webp`;
    let contents: Buffer;
    try {
      [contents] = await this.bucket.file(thumbPath).download();
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 404) {
        return null;
      }
      throw new Error(`Failed to read Bot thumbnail object "${thumbPath}" from GCS`, {
        cause: err,
      });
    }
    const mimeType = detectRasterMimeByMagicBytes(contents);
    if (mimeType !== 'image/webp') {
      throw new Error(`Pre-cached thumbnail "${thumbPath}" has unexpected MIME type "${mimeType}"`);
    }
    return contents;
  }

  /** @inheritdoc */
  public async readOriginalObject(objectPath: string): Promise<BotImageBinaryObject | null> {
    let contents: Buffer;
    try {
      [contents] = await this.bucket.file(objectPath).download();
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 404) {
        return null;
      }
      throw new Error(`Failed to read Bot original image object "${objectPath}" from GCS`, {
        cause: err,
      });
    }
    const contentType = detectRasterMimeByMagicBytes(contents);
    return { buffer: contents, contentType };
  }
}

/**
 * In-memory Bot illustration binary store for local emulator mode and unit tests.
 */
export class InMemoryBotImageBinaryStorageAdapter implements IBotImageBinaryStoragePort {
  private readonly originals = new Map<string, Buffer>();
  private readonly thumbnails = new Map<string, Buffer>();

  /** Seeds a binary original illustration at `objectPath` for local/test streaming. */
  public seedOriginal(objectPath: string, buffer: Buffer): void {
    this.originals.set(objectPath, Buffer.from(buffer));
  }

  /** Seeds a pre-cached WebP thumbnail under `cleanId` for local/test streaming. */
  public seedThumbnail(cleanId: string, buffer: Buffer): void {
    this.thumbnails.set(cleanId, Buffer.from(buffer));
  }

  /** @inheritdoc */
  public async readPreCachedThumbnail(cleanId: string): Promise<Buffer | null> {
    const found = this.thumbnails.get(cleanId);
    return found ? Buffer.from(found) : null;
  }

  /** @inheritdoc */
  public async readOriginalObject(objectPath: string): Promise<BotImageBinaryObject | null> {
    const found = this.originals.get(objectPath);
    if (!found) {
      return null;
    }
    const copy = Buffer.from(found);
    const contentType = detectRasterMimeByMagicBytes(copy);
    return { buffer: copy, contentType };
  }
}
