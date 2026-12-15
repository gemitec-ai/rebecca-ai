import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import { LoungeGalleryPort, type LoungeGalleryImageSize } from '../ports/lounge-gallery.port';

const SAFE_GALLERY_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const GALLERY_IMAGE_PATH_PATTERN = /^\/api\/v1\/lounge\/gallery\/([^/]+)\/image$/;
const DEFAULT_MAX_CACHED_GALLERY_BLOBS = 64;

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
 * Session-scoped bounded LRU memory cache managing `URL.createObjectURL` handles for authenticated
 * BFF Bot gallery illustration blobs (`thumbnail` and `full`), deduplicating concurrent fetches,
 * invalidating in-flight requests across session resets, and revoking all handles on sign-out.
 */
@Injectable({ providedIn: 'root' })
export class LoungeGalleryBlobCacheService implements OnDestroy {
  private readonly galleryPort = inject(LoungeGalleryPort);
  private readonly maxEntries = DEFAULT_MAX_CACHED_GALLERY_BLOBS;
  private readonly urlByKey = new Map<string, string>();
  private readonly inFlightByKey = new Map<string, Promise<string>>();
  private readonly generation = signal(0);

  /** Returns the monotonic cache session generation incremented on every `revokeAll()`. */
  public currentGeneration(): number {
    return this.generation();
  }

  /** Synchronously returns a cached `blob:` ObjectURL while refreshing LRU recency, or `null`. */
  public getCachedObjectUrl(assetId: string, size: LoungeGalleryImageSize): string | null {
    const cleanId = assetId.trim();
    if (!SAFE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
      return null;
    }
    const cacheKey = `${cleanId}:${size}`;
    const cached = this.urlByKey.get(cacheKey);
    if (!cached) {
      return null;
    }
    this.urlByKey.delete(cacheKey);
    this.urlByKey.set(cacheKey, cached);
    return cached;
  }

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
    const cached = this.getCachedObjectUrl(cleanId, size);
    if (cached) {
      return Promise.resolve(cached);
    }

    const cacheKey = `${cleanId}:${size}`;
    const pending = this.inFlightByKey.get(cacheKey);
    if (pending) {
      return pending;
    }

    const capturedGeneration = this.generation();
    const requestPromise = this.galleryPort
      .fetchGalleryImageBlob(cleanId, size)
      .then((blob) => {
        if (this.generation() !== capturedGeneration) {
          throw new Error('Gallery blob cache was invalidated before fetch completed');
        }
        const objectUrl = URL.createObjectURL(blob);
        const existing = this.urlByKey.get(cacheKey);
        if (existing) {
          URL.revokeObjectURL(existing);
          this.urlByKey.delete(cacheKey);
        }
        this.urlByKey.set(cacheKey, objectUrl);
        this.evictIfNeeded();
        return objectUrl;
      })
      .finally(() => {
        if (this.inFlightByKey.get(cacheKey) === requestPromise) {
          this.inFlightByKey.delete(cacheKey);
        }
      });

    this.inFlightByKey.set(cacheKey, requestPromise);
    return requestPromise;
  }

  /** Revokes all cached `ObjectURL` handles and invalidates in-flight fetches on logout/reset. */
  public revokeAll(): void {
    this.generation.update((n) => n + 1);
    for (const objectUrl of this.urlByKey.values()) {
      URL.revokeObjectURL(objectUrl);
    }
    this.urlByKey.clear();
    this.inFlightByKey.clear();
  }

  public ngOnDestroy(): void {
    this.revokeAll();
  }

  private evictIfNeeded(): void {
    while (this.urlByKey.size > this.maxEntries) {
      const oldest = this.urlByKey.entries().next().value;
      if (!oldest) {
        break;
      }
      const [oldestKey, oldestUrl] = oldest;
      this.urlByKey.delete(oldestKey);
      URL.revokeObjectURL(oldestUrl);
    }
  }
}
