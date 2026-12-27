import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  LOUNGE_LANGUAGE_OPTIONS,
  buildLoungeTimezoneOptions,
} from './core/i18n';
import { LoungeFacadeService } from './core/services/lounge-facade.service';
import { LOUNGE_GALLERY_PAGE_SIZE } from './core/stores/lounge-gallery.store';
import { LoungeToastTimerController } from './core/utils/lounge-toast-timer.helpers';
import { EntranceViewComponent } from './features/auth/entrance-view/entrance-view.component';
import { ReconsentModalComponent } from './features/auth/reconsent-modal/reconsent-modal.component';
import { BillingHubComponent } from './features/billing/billing-hub/billing-hub.component';
import { ChatViewComponent } from './features/chat/chat-view/chat-view.component';
import {
  DeleteMessageModalComponent,
  type DeleteMessageModalCloseEvent,
} from './features/chat/delete-message-modal/delete-message-modal.component';
import { GalleryLightboxModalComponent } from './features/gallery/gallery-lightbox-modal/gallery-lightbox-modal.component';
import { GalleryViewComponent } from './features/gallery/gallery-view/gallery-view.component';
import { DeleteAccountModalComponent } from './features/options/delete-account-modal/delete-account-modal.component';
import { OptionsViewComponent } from './features/options/options-view/options-view.component';
import { AnnouncementModalComponent } from './features/announcements/announcement-modal/announcement-modal.component';
import { AnnouncementsViewComponent } from './features/announcements/announcements-view/announcements-view.component';
import { LoungeGalleryImagePipe } from './shared/pipes/lounge-gallery-image.pipe';

/** Auto-dismiss delay for global API/validation error toasts. */
export const LOUNGE_ERROR_TOAST_DURATION_MS = 6000;
/** Exit animation duration synchronized with `styles.css` unified status toast transitions. */
export const LOUNGE_ERROR_TOAST_EXIT_MS = 240;
/** Auto-dismiss delay balancing peripheral notice, 2-line readability, and click affordance. */
export const LOUNGE_UNLOCK_TOAST_DURATION_MS = 5500;
/** Exit animation duration synchronized with `styles.css` unlock toast transitions. */
export const LOUNGE_UNLOCK_TOAST_EXIT_MS = 240;
/** Auto-dismiss delay for Billing / Portal sync status toast notifications. */
export const LOUNGE_BILLING_TOAST_DURATION_MS = 5000;
/** Exit animation duration synchronized with `styles.css` unified status toast transitions. */
export const LOUNGE_BILLING_TOAST_EXIT_MS = 240;
/** Auto-dismiss delay for Options saved confirmation toasts. */
export const LOUNGE_OPTIONS_TOAST_DURATION_MS = 4000;
/** Exit animation duration synchronized with `styles.css` unified status toast transitions. */
export const LOUNGE_OPTIONS_TOAST_EXIT_MS = 240;
/** Minimum random jitter (2s) added after `nextDailyResetAt` to avoid clock-skew races and 00:00 spikes. */
export const LOUNGE_DAILY_RESET_JITTER_MIN_MS = 2000;
/** Maximum random jitter (7s) added after `nextDailyResetAt` for one-shot quota refresh. */
export const LOUNGE_DAILY_RESET_JITTER_MAX_MS = 7000;

const MAX_SET_TIMEOUT_DELAY_MS = 2_147_483_647;

/**
 * Root presentation shell orchestrating Boot/Config error chrome, Topbar, Slide-Over Sidebar
 * navigation drawer, view switching across Entrance/Chat/Gallery/Billing/Options, and top-layer modals.
 */
@Component({
  selector: 'app-root',
  imports: [
    EntranceViewComponent,
    ChatViewComponent,
    GalleryViewComponent,
    OptionsViewComponent,
    ReconsentModalComponent,
    BillingHubComponent,
    DeleteAccountModalComponent,
    DeleteMessageModalComponent,
    GalleryLightboxModalComponent,
    AnnouncementModalComponent,
    AnnouncementsViewComponent,
    LoungeGalleryImagePipe,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  public readonly facade = inject(LoungeFacadeService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  public readonly languageOptions = LOUNGE_LANGUAGE_OPTIONS;
  public readonly timezoneOptions = computed(() =>
    buildLoungeTimezoneOptions(this.facade.timezone()),
  );
  public readonly galleryPageSize = LOUNGE_GALLERY_PAGE_SIZE;

  public readonly errorToastDurationMs = LOUNGE_ERROR_TOAST_DURATION_MS;
  public readonly billingToastDurationMs = LOUNGE_BILLING_TOAST_DURATION_MS;
  public readonly optionsToastDurationMs = LOUNGE_OPTIONS_TOAST_DURATION_MS;

  public readonly selectedImageUrl = signal<string | null>(null);
  public readonly isAuthenticatedShell = computed(
    () =>
      !this.facade.isBootstrapping() &&
      !this.facade.configLoadError() &&
      this.facade.activeView() !== 'AUTH' &&
      this.facade.activeView() !== 'ONBOARDING',
  );

  private readonly errorToastRef = viewChild<ElementRef<HTMLDivElement>>('errorToastEl');
  private readonly unlockToastRef = viewChild<ElementRef<HTMLButtonElement>>('unlockToastEl');
  private readonly billingToastRef = viewChild<ElementRef<HTMLDivElement>>('billingToastEl');
  private readonly optionsToastRef = viewChild<ElementRef<HTMLDivElement>>('optionsToastEl');
  private readonly messageDeletedToastRef =
    viewChild<ElementRef<HTMLDivElement>>('messageDeletedToastEl');

  public readonly errorToast = new LoungeToastTimerController({
    autoDismissMs: LOUNGE_ERROR_TOAST_DURATION_MS,
    exitAnimationMs: LOUNGE_ERROR_TOAST_EXIT_MS,
    getElement: () => this.errorToastRef()?.nativeElement,
    onDismiss: () => this.facade.dismissError(),
  });
  public readonly unlockToast = new LoungeToastTimerController({
    autoDismissMs: LOUNGE_UNLOCK_TOAST_DURATION_MS,
    exitAnimationMs: LOUNGE_UNLOCK_TOAST_EXIT_MS,
    getElement: () => this.unlockToastRef()?.nativeElement,
    onDismiss: () => this.facade.dismissUnlockedGalleryNotice(),
  });
  public readonly billingToast = new LoungeToastTimerController({
    autoDismissMs: LOUNGE_BILLING_TOAST_DURATION_MS,
    exitAnimationMs: LOUNGE_BILLING_TOAST_EXIT_MS,
    getElement: () => this.billingToastRef()?.nativeElement,
    onDismiss: () => this.facade.dismissBillingBanner(),
  });
  public readonly optionsToast = new LoungeToastTimerController({
    autoDismissMs: LOUNGE_OPTIONS_TOAST_DURATION_MS,
    exitAnimationMs: LOUNGE_OPTIONS_TOAST_EXIT_MS,
    getElement: () => this.optionsToastRef()?.nativeElement,
    onDismiss: () => this.facade.dismissOptionsSavedNotice(),
  });
  public readonly messageDeletedToast = new LoungeToastTimerController({
    autoDismissMs: LOUNGE_OPTIONS_TOAST_DURATION_MS,
    exitAnimationMs: LOUNGE_OPTIONS_TOAST_EXIT_MS,
    getElement: () => this.messageDeletedToastRef()?.nativeElement,
    onDismiss: () => this.facade.dismissMessageDeletedNotice(),
  });

  public readonly isErrorToastClosing = this.errorToast.isClosing;
  public readonly isErrorToastPaused = this.errorToast.isPaused;
  public readonly isUnlockToastClosing = this.unlockToast.isClosing;
  public readonly isUnlockToastPaused = this.unlockToast.isPaused;
  public readonly isBillingToastClosing = this.billingToast.isClosing;
  public readonly isBillingToastPaused = this.billingToast.isPaused;
  public readonly isOptionsToastClosing = this.optionsToast.isClosing;
  public readonly isOptionsToastPaused = this.optionsToast.isPaused;
  public readonly isMessageDeletedToastClosing = this.messageDeletedToast.isClosing;
  public readonly isMessageDeletedToastPaused = this.messageDeletedToast.isPaused;

  public readonly formattedVersion = computed(() => {
    const raw = this.facade.appVersion().trim();
    if (!raw) {
      return '';
    }
    return raw.startsWith('v') ? raw : `v${raw}`;
  });

  public readonly topbarQuotaTooltip = computed(() => {
    const sub = this.facade.accountSummary()?.subscription;
    if (!sub) {
      return '';
    }
    const dailyPart = `${this.facade.t('subDailyBucketLabel')}: ${sub.dailyRemainingTurns} / ${sub.dailyTurnQuota}`;
    if (sub.purchasedRemainingTurns > 0) {
      return `${dailyPart} · ${this.facade.t('subPurchasedBucketLabel')}: +${sub.purchasedRemainingTurns} ${this.facade.t('remainingTurnsUnit')}`;
    }
    return dailyPart;
  });

  public readonly unlockedGalleryCount = computed(() =>
    this.facade.galleryTotalItems() > 0 || this.facade.galleryUnlockedCount() > 0
      ? this.facade.galleryUnlockedCount()
      : (this.facade.accountSummary()?.unlockedGalleryCount ?? 0),
  );

  public readonly totalGalleryCount = computed(() =>
    this.facade.galleryCatalogTotalCount() > 0
      ? this.facade.galleryCatalogTotalCount()
      : (this.facade.accountSummary()?.totalGalleryCount ?? 0),
  );

  private readonly loungeWorkspaceRef = viewChild<ElementRef<HTMLElement>>('loungeWorkspace');
  private readonly sidebarDrawerRef = viewChild<ElementRef<HTMLElement>>('sidebarDrawer');
  private readonly closeSidebarButtonRef =
    viewChild<ElementRef<HTMLButtonElement>>('closeSidebarButton');
  private readonly hamburgerButtonRef =
    viewChild<ElementRef<HTMLButtonElement>>('hamburgerButton');
  private readonly reconsentModalRef = viewChild<ReconsentModalComponent>('reconsentModal');
  private readonly optionsViewRef = viewChild<OptionsViewComponent>('optionsView');
  private readonly chatViewRef = viewChild<ChatViewComponent>('chatView');

  private lastLightboxTriggerEl: HTMLElement | null = null;
  private wasSidebarOpen = false;
  private dailyResetTimerId: ReturnType<typeof setTimeout> | null = null;
  private attemptedResetAnchor: string | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.errorToast.clearTimers();
      this.unlockToast.clearTimers();
      this.billingToast.clearTimers();
      this.optionsToast.clearTimers();
      this.messageDeletedToast.clearTimers();
      this.clearDailyResetTimer();
    });

    effect(() => {
      if (!this.isAuthenticatedShell() && this.selectedImageUrl() !== null) {
        this.selectedImageUrl.set(null);
        this.lastLightboxTriggerEl = null;
      }
    });

    // Strict modal priority gate: startup unread announcements popup only opens once per
    // authenticated session when re-consent and account-deletion modals are inactive.
    effect(() => {
      const canShowPopup =
        this.isAuthenticatedShell() &&
        !this.facade.isReconsentRequired() &&
        this.facade.deleteAccountStep() === 0 &&
        this.facade.selectedCheckoutProduct() === null &&
        this.selectedImageUrl() === null &&
        !this.facade.isSidebarOpen() &&
        this.facade.announcementUnreadCount() > 0;
      if (canShowPopup) {
        queueMicrotask(() => {
          if (
            this.isAuthenticatedShell() &&
            !this.facade.isReconsentRequired() &&
            this.facade.deleteAccountStep() === 0 &&
            this.facade.selectedCheckoutProduct() === null &&
            this.selectedImageUrl() === null &&
            !this.facade.isSidebarOpen() &&
            this.facade.announcementUnreadCount() > 0
          ) {
            this.facade.maybeOpenStartupAnnouncementPopup();
          }
        });
      }
    });

    effect((onCleanup) => {
      const isAuth = this.isAuthenticatedShell();
      const nextResetIso = this.facade.accountSummary()?.subscription.nextDailyResetAt ?? null;
      this.clearDailyResetTimer();
      if (!isAuth || !nextResetIso) {
        this.attemptedResetAnchor = null;
        return;
      }
      const resetMs = Date.parse(nextResetIso);
      if (!Number.isFinite(resetMs)) {
        return;
      }
      const remainingMs = resetMs - Date.now();
      if (remainingMs > MAX_SET_TIMEOUT_DELAY_MS) {
        return;
      }
      if (remainingMs <= 0 && this.attemptedResetAnchor === nextResetIso) {
        return;
      }
      const jitterSpan = LOUNGE_DAILY_RESET_JITTER_MAX_MS - LOUNGE_DAILY_RESET_JITTER_MIN_MS;
      const jitterMs = LOUNGE_DAILY_RESET_JITTER_MIN_MS + Math.floor(Math.random() * jitterSpan);
      const delayMs = Math.max(0, remainingMs) + jitterMs;

      this.dailyResetTimerId = setTimeout(() => {
        this.dailyResetTimerId = null;
        this.attemptedResetAnchor = nextResetIso;
        void this.facade.refreshSubscriptionSummarySilently();
      }, delayMs);

      onCleanup(() => {
        this.clearDailyResetTimer();
      });
    });

    effect(() => {
      const isOpen = this.facade.isSidebarOpen();
      if (isOpen && !this.wasSidebarOpen) {
        queueMicrotask(() => {
          this.closeSidebarButtonRef()?.nativeElement.focus();
        });
      } else if (!isOpen && this.wasSidebarOpen) {
        queueMicrotask(() => {
          this.hamburgerButtonRef()?.nativeElement.focus();
        });
      }
      this.wasSidebarOpen = isOpen;
    });

    this.bindToastEffect(
      () => this.facade.errorMessage(),
      this.errorToast,
      (errMsg) => errMsg,
    );

    this.bindToastEffect(
      () => (this.isAuthenticatedShell() ? this.facade.newlyUnlockedGalleryItem() : null),
      this.unlockToast,
      () =>
        `${this.facade.t('newGalleryUnlockedTitle')}. ${this.facade.t('newGalleryUnlockedSub')}. Actions available`,
    );

    this.bindToastEffect(
      () => (this.isAuthenticatedShell() ? this.facade.billingBannerNotice() : null),
      this.billingToast,
      (notice) => notice.text,
    );

    this.bindToastEffect(
      () => (this.isAuthenticatedShell() ? this.facade.optionsSavedNotice() : null),
      this.optionsToast,
      (savedMsg) => savedMsg,
    );

    // Omit redundant ariaNotify because #chat-message-stream (aria-live="polite") already reflects tombstones.
    this.bindToastEffect(
      () => (this.isAuthenticatedShell() ? this.facade.messageDeletedNotice() : null),
      this.messageDeletedToast,
      () => null,
    );
  }

  /**
   * Silently refreshes account quota when returning to a visible browser tab across a daily reset
   * anchor or after the background cooldown elapses.
   */
  @HostListener('document:visibilitychange')
  public onDocumentVisibilityChange(): void {
    if (
      typeof document === 'undefined' ||
      document.visibilityState !== 'visible' ||
      !this.isAuthenticatedShell()
    ) {
      return;
    }
    if (this.facade.shouldSyncSubscriptionOnVisibility()) {
      void this.facade.refreshSubscriptionSummarySilently();
    }
    if (this.facade.activeView() === 'CHAT') {
      void this.facade.syncLatestChatOnResume();
    }
  }

  /**
   * Handles Escape dismissal and keyboard Tab focus wrapping strictly for the slide-over
   * `#lounge-sidebar-drawer` landmark when open and unobstructed by native modal dialogs.
   */
  @HostListener('document:keydown', ['$event'])
  public onDocumentKeydown(event: KeyboardEvent): void {
    if (
      this.facade.deleteAccountStep() > 0 ||
      this.facade.pendingDeleteMessage() !== null ||
      this.facade.isReconsentRequired() ||
      this.facade.selectedCheckoutProduct() !== null ||
      this.facade.activeAnnouncementModalItem() !== null ||
      this.selectedImageUrl() !== null
    ) {
      return;
    }

    const drawerEl = this.sidebarDrawerRef()?.nativeElement;
    if (this.facade.isSidebarOpen() && drawerEl) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.facade.toggleSidebar(false);
        return;
      }
      if (event.key === 'Tab') {
        this.trapFocusWithinContainer(event, drawerEl);
      }
    }
  }

  /** Changes the active Gallery page and scrolls the gallery workspace back to top. */
  public onGalleryPageChange(page: number): void {
    const workspaceEl = this.loungeWorkspaceRef()?.nativeElement;
    if (workspaceEl) {
      workspaceEl.scrollTop = 0;
    }
    void this.facade.loadGalleryPage(page);
  }

  /** Changes the active Announcements history page and scrolls the workspace back to top. */
  public onAnnouncementsPageChange(page: number): void {
    const workspaceEl = this.loungeWorkspaceRef()?.nativeElement;
    if (workspaceEl) {
      workspaceEl.scrollTop = 0;
    }
    void this.facade.loadAnnouncementsPage(page);
  }

  /** Switches active UI and conversational response language via allowlisted options. */
  public onLanguageChange(value: string): void {
    const matched = LOUNGE_LANGUAGE_OPTIONS.find((opt) => opt.value === value);
    if (matched) {
      void this.facade.setLanguage(matched.value);
    }
  }

  /** Updates user IANA timezone so day/night greeting context aligns with local time. */
  public onTimezoneChange(value: string): void {
    const matched = this.timezoneOptions().find((opt) => opt.value === value);
    if (matched) {
      void this.facade.setTimezone(matched.value);
    }
  }

  /** Opens the full-resolution illustration lightbox and saves focus restoration target. */
  public openImagePreview(imageUrl: string, event?: Event): void {
    if (!imageUrl) {
      return;
    }
    this.lastLightboxTriggerEl =
      event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.selectedImageUrl.set(imageUrl);
  }

  /** Closes the illustration lightbox and restores keyboard focus to its opening control. */
  public closeLightbox(): void {
    this.selectedImageUrl.set(null);
    const trigger = this.lastLightboxTriggerEl;
    this.lastLightboxTriggerEl = null;
    if (trigger) {
      queueMicrotask(() => {
        trigger.focus();
      });
    }
  }

  /** Restores keyboard focus cleanly back to the triggering delete control after modal dismissal. */
  public onDeleteModalClosed(): void {
    if (this.facade.isReconsentRequired()) {
      this.reconsentModalRef()?.focusDeleteButton();
    } else {
      this.optionsViewRef()?.focusOpenDeleteButton();
    }
  }

  /** Restores keyboard focus to the delete trigger on cancel or the tombstone bubble on confirmed deletion. */
  public onDeleteMessageModalClosed(event: DeleteMessageModalCloseEvent): void {
    this.chatViewRef()?.restoreFocusAfterDeleteModal(event);
  }

  /** Navigates directly to the unlocked Lounge illustration gallery from the celebration toast. */
  public openGalleryFromUnlockToast(): void {
    this.unlockToast.dismissNow();
    this.facade.navigateTo('GALLERY');
  }

  private clearDailyResetTimer(): void {
    if (this.dailyResetTimerId !== null) {
      clearTimeout(this.dailyResetTimerId);
      this.dailyResetTimerId = null;
    }
  }

  private bindToastEffect<T>(
    source: () => T | null | undefined,
    controller: LoungeToastTimerController,
    getAnnouncement: (value: T) => string | null,
  ): void {
    effect(() => {
      const value = source();
      if (!value) {
        controller.resetOnly();
        return;
      }

      controller.resetAndStart();
      afterNextRender(
        () => {
          controller.showPopover();
          const announcement = getAnnouncement(value);
          if (announcement) {
            const doc = document as Document & { ariaNotify?: (text: string) => void };
            doc.ariaNotify?.(announcement);
          }
        },
        { injector: this.injector },
      );
    });
  }

  private isFocusableVisible(el: HTMLElement, container: HTMLElement): boolean {
    let cursor: HTMLElement | null = el;
    while (cursor) {
      if (
        cursor.hasAttribute('hidden') ||
        cursor.getAttribute('aria-hidden') === 'true' ||
        cursor.hasAttribute('inert')
      ) {
        return false;
      }
      const style = window.getComputedStyle(cursor);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
      if (cursor === container) {
        break;
      }
      cursor = cursor.parentElement;
    }
    return true;
  }

  private trapFocusWithinContainer(event: KeyboardEvent, container: HTMLElement): void {
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => this.isFocusableVisible(el, container));
    if (focusables.length === 0) {
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const activeIndex = active instanceof HTMLElement ? focusables.indexOf(active) : -1;

    if (event.shiftKey) {
      if (activeIndex <= 0) {
        event.preventDefault();
        last.focus();
      }
      return;
    }

    if (activeIndex === -1 || activeIndex === focusables.length - 1) {
      event.preventDefault();
      first.focus();
    }
  }
}
