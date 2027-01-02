import { Injectable, inject, signal } from '@angular/core';
import type { LoungeGalleryItem, LoungeGalleryListResponseDto } from '@rebecca/types';
import { LoungeGalleryPort } from '../ports/lounge-gallery.port';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeShellStore } from './lounge-shell.store';

/** Fixed page size for numbered Gallery collection pagination (12 slots/page). */
export const LOUNGE_GALLERY_PAGE_SIZE = 12;

/**
 * Feature store managing unlocked artwork Gallery pagination, authoritative server counts,
 * and message-scoped live unlock badges/notifications.
 */
@Injectable({ providedIn: 'root' })
export class LoungeGalleryStore {
  private readonly galleryPort = inject(LoungeGalleryPort);
  private readonly shell = inject(LoungeShellStore);
  private readonly accountStore = inject(LoungeAccountOptionsStore);

  private galleryNeedsRefresh = false;

  public readonly galleryItems = signal<readonly LoungeGalleryItem[]>([]);
  public readonly isLoadingGalleryPage = signal<boolean>(false);
  public readonly galleryCurrentPage = signal<number>(1);
  public readonly galleryTotalPages = signal<number>(1);
  public readonly galleryTotalItems = signal<number>(0);
  public readonly galleryCatalogTotalCount = signal<number>(0);
  public readonly galleryUnlockedCount = signal<number>(0);
  public readonly newlyUnlockedGalleryItem = signal<LoungeGalleryItem | null>(null);
  public readonly newlyUnlockedMessageIds = signal<readonly string[]>([]);

  /** Applies initial Gallery page metadata loaded during Lounge session hydration. */
  public hydrateInitialGallery(
    galleryPage: LoungeGalleryListResponseDto,
    catalogTotal: number,
  ): void {
    this.galleryItems.set(galleryPage.data);
    this.galleryCurrentPage.set(galleryPage.meta.currentPage);
    this.galleryTotalPages.set(galleryPage.meta.totalPages);
    this.galleryTotalItems.set(galleryPage.meta.totalItems);
    this.galleryCatalogTotalCount.set(catalogTotal);
    this.galleryUnlockedCount.set(galleryPage.summary.unlockedCount);
    this.galleryNeedsRefresh = false;
  }

  /** Clears stale unlock notifications and triggers a page-1 refresh if out-of-page unlocks occurred. */
  public onEnterGallery(hasActiveSession: boolean): void {
    this.newlyUnlockedGalleryItem.set(null);
    if (this.galleryNeedsRefresh) {
      void this.loadGalleryPage(1, hasActiveSession);
    }
  }

  /** Loads a specific 1-based Gallery page via the unified bounded pagination contract. */
  public async loadGalleryPage(page: number, hasActiveSession: boolean): Promise<void> {
    if (!Number.isFinite(page)) {
      return;
    }
    const targetPage = Math.max(1, Math.trunc(page));
    if (this.isLoadingGalleryPage() || !hasActiveSession) {
      return;
    }
    this.isLoadingGalleryPage.set(true);
    this.shell.errorMessage.set(null);
    try {
      const res = await this.galleryPort.listGallery({
        page: targetPage,
        limit: LOUNGE_GALLERY_PAGE_SIZE,
      });
      this.galleryItems.set(res.data);
      this.galleryCurrentPage.set(res.meta.currentPage);
      this.galleryTotalPages.set(res.meta.totalPages);
      this.galleryTotalItems.set(res.meta.totalItems);
      this.galleryUnlockedCount.set(res.summary.unlockedCount);
      this.galleryCatalogTotalCount.set(res.summary.totalCount);
      this.galleryNeedsRefresh = false;
      this.accountStore.syncGalleryTotals(res.summary.unlockedCount, res.summary.totalCount);
    } catch (err) {
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      this.isLoadingGalleryPage.set(false);
    }
  }

  /**
   * Reconciles a server-confirmed first-time Gallery unlock returned from `POST /session/messages`.
   * Presence of `unlocked` is authoritative (already-unlocked re-displays omit the field on the
   * backend); counts are overwritten strictly with `serverUnlockedCount` (never client `+1` math),
   * and the "New Gallery" badge is bound solely to `assistantMessageId`.
   */
  public applyUnlockedItem(
    unlocked: LoungeGalleryItem | undefined,
    serverUnlockedCount?: number,
    assistantMessageId?: string,
  ): {
    readonly nextUnlockedCount: number;
    readonly nextCatalogTotal: number;
  } {
    let nextUnlockedCount = this.galleryUnlockedCount();
    let nextTotalItems = this.galleryTotalItems();
    let nextCatalogTotal = this.galleryCatalogTotalCount();

    if (!unlocked) {
      return { nextUnlockedCount, nextCatalogTotal };
    }

    let updatedInPlace = false;
    let replacedLockedSlot = false;
    let insertedOnPage1 = false;
    this.galleryItems.update((items) => {
      const exists = items.some(
        (item) => item.id === unlocked.id || item.assetId === unlocked.assetId,
      );
      if (exists) {
        updatedInPlace = true;
        return items.map((item) =>
          item.id === unlocked.id || item.assetId === unlocked.assetId ? unlocked : item,
        );
      }
      if (this.galleryCurrentPage() === 1) {
        const firstLockedIdx = items.findIndex((item) => !item.unlocked);
        if (firstLockedIdx !== -1) {
          replacedLockedSlot = true;
          return [
            ...items.slice(0, firstLockedIdx),
            unlocked,
            ...items.slice(firstLockedIdx + 1),
          ];
        }
        if (this.galleryTotalItems() < LOUNGE_GALLERY_PAGE_SIZE) {
          insertedOnPage1 = true;
          return [...items, unlocked];
        }
      }
      return items;
    });

    if (insertedOnPage1) {
      nextTotalItems += 1;
      this.galleryTotalItems.set(nextTotalItems);
      this.galleryTotalPages.set(Math.max(1, Math.ceil(nextTotalItems / LOUNGE_GALLERY_PAGE_SIZE)));
    } else if (replacedLockedSlot || !updatedInPlace) {
      this.galleryNeedsRefresh = true;
    }

    if (
      typeof serverUnlockedCount === 'number' &&
      Number.isInteger(serverUnlockedCount) &&
      serverUnlockedCount >= 0
    ) {
      nextUnlockedCount = serverUnlockedCount;
      this.galleryUnlockedCount.set(nextUnlockedCount);
      nextCatalogTotal = Math.max(nextCatalogTotal, nextUnlockedCount);
      this.galleryCatalogTotalCount.set(nextCatalogTotal);
      this.accountStore.syncGalleryTotals(nextUnlockedCount, nextCatalogTotal);
    } else {
      this.galleryNeedsRefresh = true;
    }

    this.newlyUnlockedGalleryItem.set(unlocked);
    const trimmedMessageId = assistantMessageId?.trim();
    if (trimmedMessageId) {
      this.newlyUnlockedMessageIds.update((ids) =>
        ids.includes(trimmedMessageId) ? ids : [...ids, trimmedMessageId],
      );
    }

    return { nextUnlockedCount, nextCatalogTotal };
  }

  /** Dismisses the celebratory New Gallery Unlock toast notification cleanly. */
  public dismissUnlockedGalleryNotice(): void {
    this.newlyUnlockedGalleryItem.set(null);
  }

  /** Returns whether the given assistant message ID triggered a first-time gallery unlock. */
  public isNewlyUnlockedMessage(messageId?: string): boolean {
    return Boolean(messageId && this.newlyUnlockedMessageIds().includes(messageId));
  }

  /** Clears all Gallery pagination and newly-unlocked state on logout or deletion. */
  public reset(): void {
    this.galleryItems.set([]);
    this.isLoadingGalleryPage.set(false);
    this.galleryCurrentPage.set(1);
    this.galleryTotalPages.set(1);
    this.galleryTotalItems.set(0);
    this.galleryCatalogTotalCount.set(0);
    this.galleryUnlockedCount.set(0);
    this.newlyUnlockedGalleryItem.set(null);
    this.newlyUnlockedMessageIds.set([]);
    this.galleryNeedsRefresh = false;
  }
}
