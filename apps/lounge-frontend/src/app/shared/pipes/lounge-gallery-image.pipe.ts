import { ChangeDetectorRef, OnDestroy, Pipe, type PipeTransform, inject } from '@angular/core';
import type { LoungeGalleryImageSize } from '../../core/ports/lounge-gallery.port';
import {
  LoungeGalleryBlobCacheService,
  parseLoungeGalleryImageAssetId,
} from '../../core/services/lounge-gallery-blob-cache.service';

/**
 * Resolves Private Lounge BFF gallery image URLs (`/api/v1/lounge/gallery/<assetId>/image`)
 * into authenticated `blob:` ObjectURLs via `LoungeGalleryBlobCacheService` (`Authorization: Bearer`
 * attached by `loungeAuthInterceptor`), while stripping any accidental `gs://` URIs and passing
 * non-API static/test asset URLs through unchanged.
 */
@Pipe({
  name: 'loungeGalleryImage',
  standalone: true,
  pure: false,
})
export class LoungeGalleryImagePipe implements PipeTransform, OnDestroy {
  private readonly blobCache = inject(LoungeGalleryBlobCacheService);
  private readonly cdr = inject(ChangeDetectorRef);

  private lastCacheKey: string | null = null;
  private latestResult = '';
  private requestEpoch = 0;

  /** Transforms a BFF gallery path or static URL into a renderable `src` string. */
  public transform(
    url: string | null | undefined,
    size: LoungeGalleryImageSize = 'thumbnail',
  ): string {
    if (typeof url !== 'string') {
      this.resetState();
      return '';
    }
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith('gs://')) {
      this.resetState();
      return '';
    }

    const assetId = parseLoungeGalleryImageAssetId(trimmed);
    if (!assetId) {
      this.resetState();
      return trimmed;
    }

    const cacheKey = `${size}:${assetId}`;
    if (cacheKey === this.lastCacheKey) {
      return this.latestResult;
    }

    this.lastCacheKey = cacheKey;
    this.latestResult = '';
    const epoch = ++this.requestEpoch;

    void this.blobCache
      .getOrFetchObjectUrl(assetId, size)
      .then((objectUrl) => {
        if (epoch !== this.requestEpoch) {
          return;
        }
        this.latestResult = objectUrl;
        this.cdr.markForCheck();
      })
      .catch(() => {
        if (epoch !== this.requestEpoch) {
          return;
        }
        this.latestResult = '';
        this.cdr.markForCheck();
      });

    return this.latestResult;
  }

  public ngOnDestroy(): void {
    this.requestEpoch += 1;
    this.lastCacheKey = null;
    this.latestResult = '';
  }

  private resetState(): void {
    this.requestEpoch += 1;
    this.lastCacheKey = null;
    this.latestResult = '';
  }
}
