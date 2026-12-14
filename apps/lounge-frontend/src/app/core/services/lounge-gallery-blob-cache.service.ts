import { Injectable, OnDestroy, inject } from '@angular/core';
import { LoungeGalleryPort, type LoungeGalleryImageSize } from '../ports/lounge-gallery.port';

const SAFE_GALLERY_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const GALLERY_IMAGE_PATH_PATTERN = /^\/api\/v1\/lounge\/gallery\/([^/]+)\/image$/;

/**
 * Extracts a validated `assetId` from a canonical Lounge BFF gallery image URL
 * (`/api/v1/lounge/gallery/<assetId>/image`), or returns `null` for external/static asset paths.
 */
export function parseLoungeGalleryImageAssetId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  let pathname: string;
  try {
    pathname = new URL(trimmed, 'http://localhost').pathname;
  } catch {
    return null;
  }
  const match = GALLERY_IMAGE_PATH_PATTERN.exec(pathname);
  if (!match) {
    return null;
  }
  let decodedId: string;
  try {
    decodedId = decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
  return SAFE_GALLERY_ASSET_ID_PATTERN.test(decodedId) ? decodedId : null;
}

/**
 * Session-scoped memory cache managing `URL.createObjectURL` handles for authenticated BFF Bot
 * gallery illustration blobs (`thumbnail` and `full`), deduplicating concurrent fetches and
 * revoking all handles on sign-out or withdrawal.
 */
@Injectable({ providedIn: 'root' })
export class LoungeGalleryBlobCacheService implements OnDestroy {
  private readonly galleryPort = inject(LoungeGalleryPort);
  private readonly urlByKey = new Map<string, string>();
  private readonly inFlightByKey = new Map<string, Promise<string>>();

  /**
   * Resolves a session-scoped `blob:` ObjectURL for `(assetId, size)`, fetching via the
   * authenticated BFF port on cache miss and coalescing duplicate concurrent requests.
   */
  public getOrFetchObjectUrl(
    assetId: string,
    size: LoungeGalleryImageSize,
  ): Promise<string> {
    const cleanId = assetId.trim();
    if (!SAFE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
      return Promise.reject(new Error('Invalid gallery assetId'));
    }
    const cacheKey = `${cleanId}:${size}`;
    const cached = this.urlByKey.get(cacheKey);
    if (cached) {
      return Promise.resolve(cached);
    }

    const pending = this.inFlightByKey.get(cacheKey);
    if (pending) {
      return pending;
    }

    const requestPromise = this.galleryPort
      .fetchGalleryImageBlob(cleanId, size)
      .then((blob) => {
        const objectUrl = URL.createObjectURL(blob);
        const existing = this.urlByKey.get(cacheKey);
        if (existing) {
          URL.revokeObjectURL(existing);
        }
        this.urlByKey.set(cacheKey, objectUrl);
        return objectUrl;
      })
      .finally(() => {
        this.inFlightByKey.delete(cacheKey);
      });

    this.inFlightByKey.set(cacheKey, requestPromise);
    return requestPromise;
  }

  /** Revokes all cached `ObjectURL` handles to prevent memory leaks and cross-account stale renders. */
  public revokeAll(): void {
    for (const objectUrl of this.urlByKey.values()) {
      URL.revokeObjectURL(objectUrl);
    }
    this.urlByKey.clear();
    this.inFlightByKey.clear();
  }

  public ngOnDestroy(): void {
    this.revokeAll();
  }
}
