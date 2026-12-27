import { Injectable, computed, inject, signal } from '@angular/core';
import type { LoungeAnnouncementItemDto } from '@rebecca/types';
import { LoungeAnnouncementPort } from '../ports/lounge-announcement.port';
import { LoungeShellStore } from './lounge-shell.store';

/** Fixed page size for paginated Announcement history view. */
export const LOUNGE_ANNOUNCEMENTS_PAGE_SIZE = 10;

/**
 * Feature store managing in-app Private Lounge announcements, startup unread popup stepper state,
 * unread indicator badge count, and paginated history view.
 */
@Injectable({ providedIn: 'root' })
export class LoungeAnnouncementStore {
  private readonly announcementPort = inject(LoungeAnnouncementPort, { optional: true });
  private readonly shell = inject(LoungeShellStore);

  private loadSeq = 0;
  private startupPopupCheckedForSession = false;

  public readonly items = signal<readonly LoungeAnnouncementItemDto[]>([]);
  public readonly currentPage = signal<number>(1);
  public readonly totalPages = signal<number>(1);
  public readonly totalItems = signal<number>(0);
  public readonly isLoadingList = signal<boolean>(false);
  public readonly listLoadError = signal<boolean>(false);

  public readonly unreadItems = signal<readonly LoungeAnnouncementItemDto[]>([]);
  public readonly unreadCount = signal<number>(0);
  public readonly formattedUnreadBadge = computed(() => {
    const count = this.unreadCount();
    return count > 99 ? '99+' : String(count);
  });

  /** Active startup popup stepper queue (fixed snapshot taken when popup opens). */
  public readonly popupQueue = signal<readonly LoungeAnnouncementItemDto[]>([]);
  public readonly popupIndex = signal<number>(0);
  public readonly isPopupOpen = signal<boolean>(false);

  /** Single-item detail modal state when opening a card from history view. */
  public readonly selectedDetailItem = signal<LoungeAnnouncementItemDto | null>(null);
  public readonly isMarkingRead = signal<boolean>(false);
  public readonly markReadError = signal<string | null>(null);

  public readonly activeModalItem = computed<LoungeAnnouncementItemDto | null>(() => {
    if (this.isPopupOpen()) {
      const queue = this.popupQueue();
      const idx = this.popupIndex();
      return queue[idx] ?? null;
    }
    return this.selectedDetailItem();
  });

  public readonly hasMoreInPopup = computed(
    () => this.isPopupOpen() && this.popupIndex() + 1 < this.popupQueue().length,
  );

  /**
   * Fetches bounded active-window unread announcements once per authenticated session bootstrap.
   * Safe to call repeatedly when gating behind legal re-consent completion.
   */
  public async loadUnreadForSessionBootstrap(): Promise<void> {
    if (!this.announcementPort) {
      return;
    }
    try {
      const res = await this.announcementPort.listUnreadAnnouncements();
      this.unreadItems.set(res.items);
      this.unreadCount.set(res.unreadCount);
    } catch {
      // Fault isolation: unread announcement fetch failure must not block Lounge login.
    }
  }

  /**
   * Opens the startup unread popup stepper exactly once per authenticated session when
   * higher-priority legal modals are inactive and at least one unread announcement exists.
   */
  public maybeOpenStartupPopup(): void {
    if (this.startupPopupCheckedForSession) {
      return;
    }
    const queue = this.unreadItems();
    if (queue.length === 0) {
      return;
    }
    this.startupPopupCheckedForSession = true;
    this.popupQueue.set(queue);
    this.popupIndex.set(0);
    this.markReadError.set(null);
    this.isPopupOpen.set(true);
  }

  /** Loads a 1-based page of published announcement history. */
  public async loadPage(page = 1): Promise<void> {
    if (!this.announcementPort) {
      return;
    }
    const seq = ++this.loadSeq;
    this.isLoadingList.set(true);
    this.listLoadError.set(false);
    try {
      const res = await this.announcementPort.listAnnouncements({
        page,
        limit: LOUNGE_ANNOUNCEMENTS_PAGE_SIZE,
      });
      if (seq !== this.loadSeq) {
        return;
      }
      this.items.set(res.data);
      this.currentPage.set(res.meta.currentPage);
      this.totalPages.set(res.meta.totalPages);
      this.totalItems.set(res.meta.totalItems);
      this.unreadCount.set(res.unreadCount);
    } catch {
      if (seq !== this.loadSeq) {
        return;
      }
      this.listLoadError.set(true);
    } finally {
      if (seq === this.loadSeq) {
        this.isLoadingList.set(false);
      }
    }
  }

  /** Opens an announcement card inside the shared detail modal. */
  public openDetail(item: LoungeAnnouncementItemDto): void {
    this.markReadError.set(null);
    this.selectedDetailItem.set(item);
  }

  /** Safely closes popup stepper or detail dialog WITHOUT marking unread items as read. */
  public closeModalSafely(): void {
    this.markReadError.set(null);
    this.isPopupOpen.set(false);
    this.popupQueue.set([]);
    this.popupIndex.set(0);
    this.selectedDetailItem.set(null);
  }

  /**
   * Marks the currently displayed announcement as read and either advances the startup stepper,
   * closes the popup, or updates the history list card in place.
   */
  public async markActiveAsRead(): Promise<void> {
    const active = this.activeModalItem();
    if (!active || !this.announcementPort || this.isMarkingRead()) {
      return;
    }
    if (active.isRead) {
      this.advanceOrClose();
      return;
    }
    this.isMarkingRead.set(true);
    this.markReadError.set(null);
    try {
      const { readAt } = await this.announcementPort.markRead(active.id);
      this.applyReadStateLocally(active.id, readAt);
      this.advanceOrClose();
    } catch {
      this.markReadError.set(this.shell.t('announcementMarkReadError'));
    } finally {
      this.isMarkingRead.set(false);
    }
  }

  private advanceOrClose(): void {
    if (this.isPopupOpen()) {
      const nextIdx = this.popupIndex() + 1;
      if (nextIdx < this.popupQueue().length) {
        this.popupIndex.set(nextIdx);
        return;
      }
      this.closeModalSafely();
      return;
    }
    this.selectedDetailItem.set(null);
  }

  private applyReadStateLocally(id: string, readAt: string): void {
    this.items.update((list) =>
      list.map((entry) => (entry.id === id ? { ...entry, isRead: true, readAt } : entry)),
    );
    const wasUnread = this.unreadItems().some((entry) => entry.id === id);
    this.unreadItems.update((list) => list.filter((entry) => entry.id !== id));
    if (wasUnread) {
      this.unreadCount.update((count) => Math.max(0, count - 1));
    }
    const detail = this.selectedDetailItem();
    if (detail && detail.id === id) {
      this.selectedDetailItem.set({ ...detail, isRead: true, readAt });
    }
  }

  /** Resets announcement state cleanly on logout or account deletion. */
  public reset(): void {
    this.loadSeq += 1;
    this.startupPopupCheckedForSession = false;
    this.items.set([]);
    this.currentPage.set(1);
    this.totalPages.set(1);
    this.totalItems.set(0);
    this.isLoadingList.set(false);
    this.listLoadError.set(false);
    this.unreadItems.set([]);
    this.unreadCount.set(0);
    this.isMarkingRead.set(false);
    this.closeModalSafely();
  }
}
