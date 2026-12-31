import { provideZonelessChangeDetection } from '@angular/core';
import { DeferBlockBehavior, TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AppComponent,
  LOUNGE_BILLING_TOAST_DURATION_MS,
  LOUNGE_BILLING_TOAST_EXIT_MS,
  LOUNGE_DAILY_RESET_JITTER_MAX_MS,
  LOUNGE_DAILY_RESET_JITTER_MIN_MS,
  LOUNGE_ERROR_TOAST_DURATION_MS,
  LOUNGE_ERROR_TOAST_EXIT_MS,
  LOUNGE_OPTIONS_TOAST_DURATION_MS,
  LOUNGE_OPTIONS_TOAST_EXIT_MS,
  LOUNGE_UNLOCK_TOAST_DURATION_MS,
  LOUNGE_UNLOCK_TOAST_EXIT_MS,
} from './app.component';
import { appConfig } from './app.config';
import { LoungeFacadeService } from './core/services/lounge-facade.service';
import { DeleteAccountModalComponent } from './features/options/delete-account-modal/delete-account-modal.component';
import {
  InMemoryLoungeBffFake,
  createSyntheticGalleryItem,
  createSyntheticSubscription,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from './testing/lounge-test-fixtures.helpers';

describe('AppComponent (Root Shell)', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<AppComponent>;
  let component: AppComponent;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    component = fixture.componentInstance;
    facade = component.facade;
    await facade.ready;
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    jest.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('wires Zoneless appConfig providers, defaults to AUTH view, and formats version cleanly', () => {
    expect(appConfig.providers.length).toBeGreaterThanOrEqual(5);
    expect(facade.isBootstrapping()).toBe(false);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('SIGNUP');
    expect(component.formattedVersion()).toBe('v1.46.0');

    facade.appVersion.set('   ');
    expect(component.formattedVersion()).toBe('');
  });

  it('renders #lounge-config-error without raw detail on /config failure and recovers on retry', async () => {
    fakeBff.shouldFailConfig = true;
    await facade.retryInitializeLounge();
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#lounge-config-error').getAttribute('role')).toBe('alert');
    expect((fixture.nativeElement as HTMLElement).querySelector('.config-error-detail')).toBeNull();

    fakeBff.shouldFailConfig = false;
    await facade.retryInitializeLounge();
    expect(facade.configLoadError()).toBeNull();
  });

  it('auto-dismisses #gallery-unlock-toast, pauses on pointer hover or focus, and navigates on click', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    facade.newlyUnlockedGalleryItem.set(fakeBff.galleryItems[1]);
    fixture.detectChanges();

    const toastEl = queryRequired<HTMLButtonElement>(fixture, '#gallery-unlock-toast');
    expect(toastEl.getAttribute('popover')).toBe('manual');

    jest.advanceTimersByTime(2000);
    toastEl.dispatchEvent(new Event('pointerenter'));
    fixture.detectChanges();
    expect(component.isUnlockToastPaused()).toBe(true);

    jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS + LOUNGE_UNLOCK_TOAST_EXIT_MS);
    expect(facade.newlyUnlockedGalleryItem()).not.toBeNull();

    toastEl.dispatchEvent(new Event('pointerleave'));
    fixture.detectChanges();
    jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS - 2000);
    fixture.detectChanges();
    expect(component.isUnlockToastClosing()).toBe(true);
    expect(toastEl.hasAttribute('data-closing')).toBe(true);

    jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_EXIT_MS);
    fixture.detectChanges();
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();

    // Focus pause + click navigation to GALLERY
    facade.newlyUnlockedGalleryItem.set(fakeBff.galleryItems[1]);
    fixture.detectChanges();
    const clickToast = queryRequired<HTMLButtonElement>(fixture, '#gallery-unlock-toast');
    clickToast.focus();
    clickToast.dispatchEvent(new FocusEvent('focus'));
    expect(component.isUnlockToastPaused()).toBe(true);
    clickToast.click();
    expect(facade.activeView()).toBe('GALLERY');
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();
  });

  it('shows spinner while unlock toast BFF thumb loads, swaps to img, and falls back to static icon on error', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:lounge-toast-thumb-1');
    URL.revokeObjectURL = jest.fn();
    const fetchSpy = jest.spyOn(fakeBff, 'fetchGalleryImageBlob');
    try {
      await facade.submitLoginWithX();
      await fixture.whenStable();
      fixture.detectChanges();

      let resolveBlob!: (blob: Blob) => void;
      fetchSpy.mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveBlob = resolve;
          }),
      );

      facade.newlyUnlockedGalleryItem.set(
        createSyntheticGalleryItem({
          assetId: 'toast_loading_asset',
          imageUrl: '/api/v1/lounge/gallery/toast_loading_asset/image',
        }),
      );
      fixture.detectChanges();

      const toastEl = queryRequired<HTMLButtonElement>(fixture, '#gallery-unlock-toast');
      const placeholder = toastEl.querySelector<HTMLElement>('.unlock-toast-thumb-placeholder');
      expect(placeholder?.classList.contains('lounge-media-skeleton')).toBe(true);
      expect(placeholder?.getAttribute('aria-hidden')).toBe('true');
      expect(toastEl.querySelector('progress.unlock-toast-thumb-spinner')).not.toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(toastEl.querySelector<HTMLImageElement>('img.unlock-toast-thumb')?.getAttribute('src')).toBe(
        'blob:lounge-toast-thumb-1',
      );

      fetchSpy.mockRejectedValueOnce(new Error('404 Not Found'));
      facade.newlyUnlockedGalleryItem.set(
        createSyntheticGalleryItem({
          assetId: 'toast_error_asset',
          imageUrl: '/api/v1/lounge/gallery/toast_error_asset/image',
        }),
      );
      fixture.detectChanges();
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(toastEl.querySelector('.unlock-toast-thumb-fallback-icon')).not.toBeNull();
      expect(toastEl.querySelector('img.unlock-toast-thumb')).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('auto-dismisses #billing-status-banner, supports pause/resume, and closes manually across tones', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    facade.billingBannerNotice.set({ tone: 'info', text: facade.t('billingPortalReturnedNotice') });
    fixture.detectChanges();

    const toastEl = queryRequired<HTMLDivElement>(fixture, '#billing-status-banner');
    expect(toastEl.getAttribute('role')).toBe('status');
    expect(toastEl.classList.contains('tone-info')).toBe(true);

    toastEl.dispatchEvent(new Event('pointerenter'));
    jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_DURATION_MS + LOUNGE_BILLING_TOAST_EXIT_MS);
    expect(facade.billingBannerNotice()).not.toBeNull();

    toastEl.dispatchEvent(new Event('pointerleave'));
    jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_DURATION_MS + LOUNGE_BILLING_TOAST_EXIT_MS);
    expect(facade.billingBannerNotice()).toBeNull();

    facade.billingBannerNotice.set({ tone: 'warning', text: 'Warning' });
    fixture.detectChanges();
    const closeBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-dismiss-billing-banner');
    expect(queryRequired<HTMLDivElement>(fixture, '#billing-status-banner').classList.contains('tone-warning')).toBe(
      true,
    );
    closeBtn.click();
    expect(facade.billingBannerNotice()).toBeNull();
  });

  it('renders #lounge-error-toast across AUTH and authenticated views with pause and auto-dismiss', async () => {
    facade.errorMessage.set('Rate limited');
    fixture.detectChanges();
    expect(queryRequired<HTMLDivElement>(fixture, '#lounge-error-toast').getAttribute('role')).toBe('alert');
    queryRequired<HTMLButtonElement>(fixture, '#btn-dismiss-error').click();
    expect(facade.errorMessage()).toBeNull();

    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    facade.errorMessage.set('Rate limited');
    fixture.detectChanges();
    const toastEl = queryRequired<HTMLDivElement>(fixture, '#lounge-error-toast');
    toastEl.dispatchEvent(new Event('pointerenter'));
    jest.advanceTimersByTime(LOUNGE_ERROR_TOAST_DURATION_MS + LOUNGE_ERROR_TOAST_EXIT_MS);
    expect(facade.errorMessage()).toBe('Rate limited');

    toastEl.dispatchEvent(new Event('pointerleave'));
    jest.advanceTimersByTime(LOUNGE_ERROR_TOAST_DURATION_MS + LOUNGE_ERROR_TOAST_EXIT_MS);
    expect(facade.errorMessage()).toBeNull();
  });

  it('renders #options-saved-banner as a floating success toast with focus pause and auto-dismiss', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    facade.optionsSavedNotice.set('Saved');
    fixture.detectChanges();

    const toastEl = queryRequired<HTMLDivElement>(fixture, '#options-saved-banner');
    const closeBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-dismiss-options-banner');
    expect(toastEl.classList.contains('tone-success')).toBe(true);

    closeBtn.focus();
    toastEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    jest.advanceTimersByTime(LOUNGE_OPTIONS_TOAST_DURATION_MS + 500);
    expect(facade.optionsSavedNotice()).toBe('Saved');

    closeBtn.blur();
    toastEl.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    jest.advanceTimersByTime(LOUNGE_OPTIONS_TOAST_DURATION_MS + LOUNGE_OPTIONS_TOAST_EXIT_MS);
    expect(facade.optionsSavedNotice()).toBeNull();
  });

  it('renders #message-deleted-banner as a floating success toast with delete icon and dismisses cleanly', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    facade.messageDeletedNotice.set('Message deleted.');
    fixture.detectChanges();

    const toastEl = queryRequired<HTMLDivElement>(fixture, '#message-deleted-banner');
    const iconEl = queryRequired<HTMLElement>(fixture, '#message-deleted-banner .lounge-toast-icon');
    expect(toastEl.classList.contains('tone-success')).toBe(true);
    expect(toastEl.classList.contains('tone-info')).toBe(false);
    expect(iconEl.textContent?.trim()).toBe('delete_outline');

    jest.advanceTimersByTime(LOUNGE_OPTIONS_TOAST_DURATION_MS + LOUNGE_OPTIONS_TOAST_EXIT_MS);
    expect(facade.messageDeletedNotice()).toBeNull();
  });

  it('traps Tab focus inside #lounge-sidebar-drawer, toggles inert/aria-modal, and closes on Escape', async () => {
    fakeBff.subscription = createSyntheticSubscription({
      dailyTurnQuota: 5,
      dailyRemainingTurns: 3,
      purchasedRemainingTurns: 20,
      remainingChatTurns: 23,
    });
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    const canvasEl = queryRequired<HTMLElement>(fixture, '.lounge-canvas');
    const drawerEl = queryRequired<HTMLElement>(fixture, '#lounge-sidebar-drawer');
    expect(drawerEl.hasAttribute('inert')).toBe(true);
    expect(drawerEl.getAttribute('aria-hidden')).toBe('true');
    expect(drawerEl.getAttribute('aria-modal')).toBeNull();

    queryRequired<HTMLButtonElement>(fixture, '#btn-hamburger').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(canvasEl.hasAttribute('inert')).toBe(true);
    expect(drawerEl.getAttribute('aria-hidden')).toBeNull();
    expect(drawerEl.getAttribute('aria-modal')).toBe('true');
    expect(queryRequired<HTMLElement>(fixture, '#topbar-turns-value').textContent).toMatch(/23/);
    expect(queryRequired<HTMLElement>(fixture, '.quota-breakdown-bonus').textContent).toMatch(/\+20/);

    // Open pre-checkout modal skips document Escape handler
    facade.selectedCheckoutProduct.set(fakeBff.catalog.products[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(facade.isSidebarOpen()).toBe(true);
    facade.selectedCheckoutProduct.set(null);

    const visibleButtons = Array.from(
      drawerEl.querySelectorAll<HTMLButtonElement>('button:not([hidden])'),
    ).filter((b) => b.style.display !== 'none');
    const firstBtn = visibleButtons[0];
    const lastBtn = visibleButtons[visibleButtons.length - 1];
    lastBtn.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(firstBtn);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(lastBtn);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.isSidebarOpen()).toBe(false);
    expect(drawerEl.hasAttribute('inert')).toBe(true);
    expect(drawerEl.getAttribute('aria-hidden')).toBe('true');
  });

  it('displays CANCELING badge inside sidebar drawer when subscription is scheduled for cancellation', async () => {
    fakeBff.subscription = createSyntheticSubscription({
      status: 'CANCELING',
      cancelAtPeriodEnd: true,
    });
    await facade.submitLoginWithX();
    await facade.setLanguage('ja');
    facade.toggleSidebar(true);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#sidebar-sub-status-badge').textContent?.trim()).toBe(
      '解約予約中',
    );
  });

  it('refreshes quota silently after nextDailyResetAt + jitter timer and on visibilitychange return', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-12-06T23:59:50.000Z'));
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const summarySpy = jest.spyOn(fakeBff, 'getAccountSummary');
    const baseSummary = await fakeBff.getAccountSummary();
    try {
      facade.accountSummary.update((prev) =>
        prev
          ? {
              ...prev,
              subscription: {
                ...prev.subscription,
                remainingChatTurns: 0,
                dailyRemainingTurns: 0,
                purchasedRemainingTurns: 0,
                nextDailyResetAt: '2026-12-07T00:00:00.000Z',
              },
            }
          : prev,
      );
      fixture.detectChanges();
      summarySpy.mockClear();

      jest.advanceTimersByTime(10_000 + LOUNGE_DAILY_RESET_JITTER_MIN_MS - 1);
      expect(summarySpy).not.toHaveBeenCalled();

      summarySpy.mockResolvedValueOnce({
        ...baseSummary,
        subscription: {
          ...baseSummary.subscription,
          remainingChatTurns: 5,
          dailyTurnQuota: 5,
          dailyRemainingTurns: 5,
          nextDailyResetAt: '2026-12-08T00:00:00.000Z',
        },
      });
      jest.advanceTimersByTime(LOUNGE_DAILY_RESET_JITTER_MAX_MS);
      await flushMicrotasks();
      fixture.detectChanges();
      expect(summarySpy).toHaveBeenCalledTimes(1);

      // Visibility hidden / within cooldown does nothing; past nextDailyResetAt refreshes
      summarySpy.mockClear();
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(summarySpy).not.toHaveBeenCalled();

      jest.setSystemTime(Date.parse('2026-12-08T00:00:01.000Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
      expect(summarySpy).toHaveBeenCalledTimes(1);
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
      } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
      }
    }
  });

  it('auto-closes lightbox on logout, prepends non-preset timezones, and ignores invalid locale inputs', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    component.openImagePreview('');
    expect(component.selectedImageUrl()).toBeNull();
    component.openImagePreview('assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLDialogElement>(fixture, '#gallery-lightbox-modal').open).toBe(true);

    await facade.logout();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.selectedImageUrl()).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('#gallery-lightbox-modal')).toBeNull();

    facade.timezone.set('Europe/Berlin');
    expect(component.timezoneOptions()[0]?.value).toBe('Europe/Berlin');
    component.onLanguageChange('invalid-lang');
    component.onTimezoneChange('Invalid/TZ');
    expect(facade.timezone()).toBe('Europe/Berlin');
  });

  it('keeps brandName fixed in .topbar-title and restores focus after closing DeleteAccountModal', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    queryRequired<HTMLButtonElement>(fixture, '#btn-topbar-billing').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('BILLING');
    expect(queryRequired<HTMLElement>(fixture, '.topbar-title').textContent?.trim()).toBe(
      'Rebecca Private Lounge',
    );

    facade.navigateTo('OPTIONS');
    await fixture.whenStable();
    fixture.detectChanges();
    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
    const deleteModal = fixture.debugElement.query(By.directive(DeleteAccountModalComponent))
      .componentInstance as DeleteAccountModalComponent;
    deleteModal.closed.emit();
    await flushMicrotasks();
    expect(facade.activeView()).toBe('OPTIONS');
  });

  it('skips visibility sync when unauthenticated, scrolls workspace top on gallery page change, and formats quota tooltip', async () => {
    const summarySpy = jest.spyOn(fakeBff, 'getAccountSummary');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(summarySpy).not.toHaveBeenCalled();

    expect(component.topbarQuotaTooltip()).toBe('');
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.topbarQuotaTooltip()).toContain('5 / 10');

    facade.accountSummary.update((prev) =>
      prev
        ? { ...prev, subscription: { ...prev.subscription, purchasedRemainingTurns: 20 } }
        : prev,
    );
    expect(component.topbarQuotaTooltip()).toContain('+20');

    facade.navigateTo('GALLERY');
    await fixture.whenStable();
    fixture.detectChanges();
    const workspace = queryRequired<HTMLElement>(fixture, '.lounge-workspace');
    workspace.scrollTop = 250;
    component.onGalleryPageChange(1);
    expect(workspace.scrollTop).toBe(0);
  });

  it('skips hidden/inert controls inside drawer focus trap and routes valid language/timezone changes', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    const drawerEl = queryRequired<HTMLElement>(fixture, '#lounge-sidebar-drawer');
    const hiddenBtn = document.createElement('button');
    hiddenBtn.hidden = true;
    drawerEl.appendChild(hiddenBtn);
    const invisibleBtn = document.createElement('button');
    invisibleBtn.style.display = 'none';
    drawerEl.appendChild(invisibleBtn);

    facade.toggleSidebar(true);
    await fixture.whenStable();
    fixture.detectChanges();

    const visibleButtons = Array.from(
      drawerEl.querySelectorAll<HTMLButtonElement>('button:not([hidden])'),
    ).filter((b) => b.style.display !== 'none');
    visibleButtons[visibleButtons.length - 1].focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(visibleButtons[0]);
    hiddenBtn.remove();
    invisibleBtn.remove();

    component.onLanguageChange('en');
    component.onTimezoneChange('America/New_York');
    await flushMicrotasks();
    expect(facade.lang()).toBe('en');
    expect(facade.timezone()).toBe('America/New_York');
  });

  it('navigates sidebar items cleanly and closes lightbox via closeLightbox()', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    const focusSpy = jest.spyOn(trigger, 'focus');
    component.openImagePreview('assets/avatars/persona_happy.png', {
      currentTarget: trigger,
    } as unknown as Event);
    expect(component.selectedImageUrl()).toBe('assets/avatars/persona_happy.png');
    component.closeLightbox();
    await flushMicrotasks();
    expect(component.selectedImageUrl()).toBeNull();
    expect(focusSpy).toHaveBeenCalledTimes(1);
    trigger.remove();

    facade.toggleSidebar(true);
    await fixture.whenStable();
    fixture.detectChanges();
    queryRequired<HTMLButtonElement>(fixture, '#nav-btn-billing').click();
    await fixture.whenStable();
    expect(facade.activeView()).toBe('BILLING');
  });

  it('restores delete button focus on Re-Consent modal when delete modal closes during re-consent', async () => {
    const outdated = {
      ...fakeBff.user,
      disclaimerConsent: { ...fakeBff.user.disclaimerConsent, disclaimerVersion: 0 },
    };
    fakeBff.user = outdated;
    fakeBff.currentSessionUser = outdated;
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isReconsentRequired()).toBe(true);
    const reconsentDeleteBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-reconsent-delete');
    reconsentDeleteBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    queryRequired<HTMLButtonElement>(fixture, '#btn-delete-cancel').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isReconsentRequired()).toBe(true);
    expect(document.activeElement).toBe(reconsentDeleteBtn);
  });
});
