import {
  ChangeDetectorRef,
  OnDestroy,
  PendingTasks,
  Pipe,
  type PipeTransform,
  inject,
} from '@angular/core';
import type { LoungeGalleryImageSize } from '../../core/ports/lounge-gallery.port';
import {
  LoungeGalleryBlobCacheService,
  parseLoungeGalleryImageAssetId,
} from '../../core/services/lounge-gallery-blob-cache.service';

const GS_URI_PREFIX_PATTERN = /^gs:\/\//i;
const SAFE_STATIC_ASSET_PATH_PATTERN = /^\/?assets\/[^\s"'<>\\]+$/;
const SAFE_HTTPS_IMAGE_URL_PATTERN = /^https:\/\/[^\s"'<>\\]+$/i;
const SAFE_BLOB_URL_PATTERN = /^blob:[^\s"'<>\\]+$/i;

/** Discriminated render state emitted by `LoungeGalleryImagePipe`. */
export type LoungeGalleryImageState =
  | { readonly status: 'empty'; readonly src: '' }
  | { readonly status: 'loading'; readonly src: '' }
  | { readonly status: 'ready'; readonly src: string }
  | { readonly status: 'error'; readonly src: '' };

const EMPTY_STATE: LoungeGalleryImageState = { status: 'empty', src: '' };
const LOADING_STATE: LoungeGalleryImageState = { status: 'loading', src: '' };
const ERROR_STATE: LoungeGalleryImageState = { status: 'error', src: '' };

function isSafePassthroughImageUrl(value: string): boolean {
  return (
    (SAFE_STATIC_ASSET_PATH_PATTERN.test(value) && !value.includes('..')) ||
    SAFE_HTTPS_IMAGE_URL_PATTERN.test(value) ||
    SAFE_BLOB_URL_PATTERN.test(value)
  );
}

/**
 * Resolves Private Lounge BFF gallery image URLs (`/api/v1/lounge/gallery/<assetId>/image`)
 * into structured `LoungeGalleryImageState` updates backed by `LoungeGalleryBlobCacheService`,
 * while stripping `gs://` (case-insensitive) and non-allowlisted URI schemes.
 */
@Pipe({
  name: 'loungeGalleryImage',
  standalone: true,
  pure: false,
})
export class LoungeGalleryImagePipe implements PipeTransform, OnDestroy {
  private readonly blobCache = inject(LoungeGalleryBlobCacheService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly pendingTasks = inject(PendingTasks);

  private lastCacheKey: string | null = null;
  private latestState: LoungeGalleryImageState = EMPTY_STATE;
  private requestEpoch = 0;
  private activeTaskRelease: (() => void) | null = null;

  /** Transforms a BFF gallery path or safe asset URL into a render state + resolved `src`. */
  public transform(
    url: string | null | undefined,
    size: LoungeGalleryImageSize = 'thumbnail',
  ): LoungeGalleryImageState {
    if (typeof url !== 'string') {
      this.resetState();
      return EMPTY_STATE;
    }
    const trimmed = url.trim();
    if (!trimmed || GS_URI_PREFIX_PATTERN.test(trimmed)) {
      this.resetState();
      return EMPTY_STATE;
    }

    const assetId = parseLoungeGalleryImageAssetId(trimmed);
    if (!assetId) {
      this.resetState();
      return isSafePassthroughImageUrl(trimmed)
        ? { status: 'ready', src: trimmed }
        : EMPTY_STATE;
    }

    const generation = this.blobCache.currentGeneration();
    const cacheKey = `${generation}:${size}:${assetId}`;
    const syncCachedUrl = this.blobCache.getCachedObjectUrl(assetId, size);
    if (syncCachedUrl) {
      this.releaseActiveTask();
      this.lastCacheKey = cacheKey;
      this.latestState = { status: 'ready', src: syncCachedUrl };
      return this.latestState;
    }

    if (cacheKey === this.lastCacheKey) {
      return this.latestState;
    }

    this.releaseActiveTask();
    this.lastCacheKey = cacheKey;
    this.latestState = LOADING_STATE;
    const epoch = ++this.requestEpoch;
    const releaseTask = this.pendingTasks.add();
    this.activeTaskRelease = releaseTask;

    const finalizeRequest = (nextState: LoungeGalleryImageState): void => {
      if (epoch === this.requestEpoch) {
        this.latestState = nextState;
        this.cdr.markForCheck();
      }
      if (this.activeTaskRelease === releaseTask) {
        this.activeTaskRelease = null;
        releaseTask();
      }
    };

    void this.blobCache.getOrFetchObjectUrl(assetId, size).then(
      (objectUrl) => finalizeRequest({ status: 'ready', src: objectUrl }),
      () => finalizeRequest(ERROR_STATE),
    );

    return this.latestState;
  }

  public ngOnDestroy(): void {
    this.resetState();
  }

  private resetState(): void {
    this.requestEpoch += 1;
    this.lastCacheKey = null;
    this.latestState = EMPTY_STATE;
    this.releaseActiveTask();
  }

  private releaseActiveTask(): void {
    const release = this.activeTaskRelease;
    if (release) {
      this.activeTaskRelease = null;
      release();
    }
  }
}
