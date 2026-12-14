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
