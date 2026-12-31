import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAuthService } from './lounge-auth.service';
import { LoungeFacadeService } from './lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticGalleryItem,
  createSyntheticUser,
  provideInMemoryLoungeBff,
} from '../../testing/lounge-test-fixtures.helpers';

describe('LoungeFacadeService', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    window.history.replaceState({}, '', '/');
    fakeBff = new InMemoryLoungeBffFake();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ...provideInMemoryLoungeBff(fakeBff),
      ],
    });
    facade = TestBed.inject(LoungeFacadeService);
    jest.spyOn(facade, 'navigateExternalUrl').mockImplementation(() => undefined);
    await facade.ready;
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    TestBed.resetTestingModule();
  });

  it('surfaces configLoadError without leaking internals on /config failure and recovers on retry', async () => {
    jest
      .spyOn(fakeBff, 'getRuntimeConfig')
      .mockRejectedValueOnce(
        new LoungeClientApiError(503, 'Service down https://internal.invalid', 'UPSTREAM_UNAVAILABLE'),
      );

    await facade.retryInitializeLounge();
    expect(facade.configLoadError()).toBe(facade.t('configLoadErrorBody'));
    expect(facade.configLoadError()).not.toContain('internal.invalid');
    expect(facade.activeView()).toBe('AUTH');

    await facade.retryInitializeLounge();
    expect(facade.configLoadError()).toBeNull();
    expect(facade.personaBranding().brandName).toBe('Rebecca Private Lounge');
  });

  it('hydrates account, session, chat, and gallery state on login and routes incomplete onboarding', async () => {
    fakeBff.user = createSyntheticUser({ onboardingCompleted: false });
    await facade.submitLoginWithX();
    expect(facade.activeView()).toBe('ONBOARDING');
    expect(facade.messages()).toHaveLength(2);
    expect(facade.galleryItems()).toHaveLength(2);

    await facade.logout();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('LOGIN');
    expect(facade.accountSummary()).toBeNull();
    expect(facade.messages()).toEqual([]);
    expect(facade.galleryItems()).toEqual([]);
  });

  it('resets all local stores and returns to SIGNUP mode after account deletion', async () => {
    await facade.submitLoginWithX();
    facade.openDeleteAccountModal();
    facade.proceedToDeleteAccountStep2();
    facade.setDeleteConfirmIrreversible(true);
    facade.setDeleteConfirmNoRefund(true);

    await facade.confirmDeleteAccount();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('SIGNUP');
    expect(facade.accountSummary()).toBeNull();
    expect(facade.messages()).toEqual([]);
    expect(facade.galleryItems()).toEqual([]);
  });

  it('clears unlock toast and refreshes gallery when navigating to GALLERY', async () => {
    await facade.submitLoginWithX();
    facade.newlyUnlockedGalleryItem.set(createSyntheticGalleryItem());

    facade.navigateTo('GALLERY');
    expect(facade.activeView()).toBe('GALLERY');
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();

    facade.navigateTo('BILLING');
    expect(facade.activeView()).toBe('BILLING');
    expect(facade.billingTab()).toBe('PLANS');
  });

  it('validates and stages image attachments through selectAttachmentFiles and clears errors on valid file', async () => {
    await facade.submitLoginWithX();
    const badSvg = new File(['<svg></svg>'], 'bad.svg', { type: 'image/svg+xml' });
    await facade.selectAttachmentFiles([badSvg]);
    expect(facade.pendingAttachment()).toBeNull();
    expect(facade.errorMessage()).toBe(facade.t('errorAttachmentUnsupportedType'));

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:lounge-test/preview-1');
    URL.revokeObjectURL = jest.fn();
    try {
      const validPng = new File(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])],
        'sketch.png',
        { type: 'image/png' },
      );
      await facade.selectAttachmentFiles([validPng]);
      expect(facade.errorMessage()).toBeNull();
      expect(facade.pendingAttachment()?.name).toBe('sketch.png');

      facade.clearPendingAttachment();
      expect(facade.pendingAttachment()).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('ignores empty attachment selection without surfacing an error toast', async () => {
    await facade.submitLoginWithX();
    await facade.selectAttachmentFiles([]);
    expect(facade.errorMessage()).toBeNull();
    expect(facade.pendingAttachment()).toBeNull();
  });

  it('handles readonly opener safely inside openBlankPopupWindow()', () => {
    const originalOpen = window.open;
    const readOnlyPopup = {
      closed: false,
      get opener() {
        return window;
      },
      set opener(_v: unknown) {
        throw new TypeError('readonly opener');
      },
      close: jest.fn(),
      location: { replace: jest.fn() },
    };
    try {
      window.open = jest.fn(() => readOnlyPopup as unknown as Window);
      expect(facade.openBlankPopupWindow()).toBe(readOnlyPopup);
    } finally {
      window.open = originalOpen;
    }
  });

  it('nulls opener on standard popup windows inside openBlankPopupWindow()', () => {
    const originalOpen = window.open;
    const popup = {
      opener: window as Window | null,
      closed: false,
      close: jest.fn(),
      location: { replace: jest.fn() },
    };
    try {
      window.open = jest.fn(() => popup as unknown as Window);
      expect(facade.openBlankPopupWindow()).toBe(popup);
      expect(popup.opener).toBeNull();
    } finally {
      window.open = originalOpen;
    }
  });

  it('triggers mid-session re-consent callback when sendMessage fails with DISCLAIMER_RECONSENT_REQUIRED', async () => {
    await facade.submitLoginWithX();
    facade.composerDraft.set('unsent message');
    fakeBff.simulatedMidSessionRequiredVersion = 2;

    await facade.sendMessage('unsent message');
    expect(facade.isReconsentRequired()).toBe(true);
    expect(facade.disclaimerVersion()).toBe(2);
    expect(facade.composerDraft()).toBe('unsent message');
    expect(facade.errorMessage()).toBeNull();
  });

  it('exposes auth SDK prefetch and recovers cleanly when getCurrentSession throws during bootstrap', async () => {
    const authService = TestBed.inject(LoungeAuthService);
    const prefetchSpy = jest.spyOn(authService, 'prefetchSdk');
    facade.prefetchAuthSdk();
    expect(prefetchSpy).toHaveBeenCalledTimes(1);

    fakeBff.shouldFailGetCurrentSession = true;
    await facade.initializeLounge();
    expect(facade.isBootstrapping()).toBe(false);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.isReconsentRequired()).toBe(false);
  });

  it('runs handleBillingRedirectReturn after session restore only when onboarding is done and consent is current', async () => {
    fakeBff.currentSessionUser = createSyntheticUser({ onboardingCompleted: true });
    window.history.replaceState({}, '', '/?checkout=cancel');
    await facade.initializeLounge();
    expect(facade.activeView()).toBe('BILLING');
    expect(facade.billingTab()).toBe('PLANS');
    expect(facade.billingBannerNotice()?.tone).toBe('info');
  });

  it('delegates tier, status, product title, and price formatting helpers cleanly', () => {
    expect(facade.getTierLabel('STANDARD')).toBe(facade.t('tierStandardLabel'));
    expect(facade.getSubscriptionStatusLabel('PAST_DUE')).toBe(facade.t('subStatusPastDueLabel'));
    expect(facade.getProductTitle('TRIAL_TICKET_50')).toBe(facade.t('billingTrialTitle'));
    expect(facade.formatProductPrice({ mode: 'payment', formattedPrice: '¥500' })).toBe('¥500');
  });

  it('delegates billing checkout, portal, receipt, resume, and EU withdrawal operations', async () => {
    await facade.submitLoginWithX();
    await facade.openBilling('PLANS');
    facade.openPreCheckoutModal(fakeBff.catalog.products[1]);
    await facade.submitCheckout({
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
    expect(facade.navigateExternalUrl).toHaveBeenCalledWith(fakeBff.nextCheckoutUrl);

    facade.isLoadingBilling.set(false);
    await facade.openCustomerPortal('default');
    expect(facade.navigateExternalUrl).toHaveBeenCalledWith(fakeBff.nextPortalUrl);

    facade.isLoadingBilling.set(false);
    jest.spyOn(facade, 'openBlankPopupWindow').mockReturnValue(null);
    await facade.openOrderReceipt('ch_ord_001');
    expect(facade.navigateExternalUrl).toHaveBeenCalledWith(fakeBff.nextReceiptUrl);

    facade.requestSubscriptionResumeConfirmation();
    expect(facade.pendingSubscriptionResume()).toBe(true);
    facade.cancelSubscriptionResumeConfirmation();
    await facade.confirmResumeSubscription();

    facade.requestEuWithdrawalConfirmation({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
    facade.cancelEuWithdrawalConfirmation();
    await facade.submitEuWithdrawal({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
    expect(facade.billingBannerNotice()?.tone).toBe('success');
  });

  it('delegates toast dismissals, preference updates, onboarding completion, and background sync hooks', async () => {
    await facade.submitLoginWithX();
    facade.errorMessage.set('err');
    facade.dismissError();
    facade.retryableSendError.set('High demand');
    facade.dismissRetryableSendError();
    facade.billingBannerNotice.set({ tone: 'info', text: 'b' });
    facade.dismissBillingBanner();
    facade.optionsSavedNotice.set('saved');
    facade.dismissOptionsSavedNotice();
    facade.newlyUnlockedGalleryItem.set(createSyntheticGalleryItem());
    facade.dismissUnlockedGalleryNotice();
    facade.dismissLowQuotaNudge();

    expect(facade.errorMessage()).toBeNull();
    expect(facade.retryableSendError()).toBeNull();
    expect(facade.billingBannerNotice()).toBeNull();
    expect(facade.optionsSavedNotice()).toBeNull();
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();

    await facade.setLanguage('en');
    await facade.setTimezone('UTC');
    await facade.completeOnboarding();
    await facade.refreshSubscriptionSummarySilently();
    await facade.syncLatestChatOnResume();
    expect(typeof facade.shouldSyncSubscriptionOnVisibility()).toBe('boolean');
  });

  it('auto-switches to SIGNUP with inline guidance banner and suppresses error toast on missing account login', async () => {
    fakeBff.shouldFailLogin = false;
    jest
      .spyOn(fakeBff, 'loginWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(401, 'Not found', 'ACCOUNT_NOT_FOUND'));

    await facade.submitLoginWithX('explicit-token');
    expect(facade.authMode()).toBe('SIGNUP');
    expect(facade.showAccountNotFoundSignUpBanner()).toBe(true);
    expect(facade.errorMessage()).toBeNull();
  });

  it('uses configLoadErrorBody instead of retryable chat copy on HTTP 503 during bootstrap', async () => {
    jest
      .spyOn(fakeBff, 'getRuntimeConfig')
      .mockRejectedValueOnce(new LoungeClientApiError(503, 'Service unavailable'));

    await facade.initializeLounge();
    expect(facade.configLoadError()).toBe(facade.t('configLoadErrorBody'));
    expect(facade.configLoadError()).not.toBe(facade.t('errorAiTemporarilyUnavailable'));
  });
});
