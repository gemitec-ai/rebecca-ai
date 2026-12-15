import type { LoungeAttachmentAllowedMimeType } from '@rebecca/types';

/** Binary illustration payload loaded from private Bot Cloud Storage with verified MIME type. */
export interface BotImageBinaryObject {
  readonly buffer: Buffer;
  readonly contentType: LoungeAttachmentAllowedMimeType;
}

/**
 * Read-only storage port streaming private Bot illustration binaries from Cloud Storage
 * through the authenticated Lounge BFF without issuing Signed URLs or public bucket access.
 */
export interface IBotImageBinaryStoragePort {
  /** Reads a pre-cached `thumbnails/<cleanId>.webp` thumbnail if present, returning `null` on 404. */
  readPreCachedThumbnail(cleanId: string): Promise<Buffer | null>;
  /** Reads the original Bot illustration object at `objectPath`, returning `null` on 404. */
  readOriginalObject(objectPath: string): Promise<BotImageBinaryObject | null>;
}

/**
 * Bounded per-process cache port storing pre-rendered WebP gallery thumbnails (`thumbnail` variant).
 * Implementations MUST only be consulted after per-user unlock authorization succeeds.
 */
export interface IBotImageThumbnailCachePort {
  /** Returns cached thumbnail bytes while updating LRU recency, or `null` on cache miss. */
  get(cleanId: string): Buffer | null;
  /** Stores WebP thumbnail bytes under `cleanId`, enforcing configured bounds. */
  set(cleanId: string, buffer: Buffer): void;
  /** Clears all cached thumbnails from memory. */
  clear(): void;
}
