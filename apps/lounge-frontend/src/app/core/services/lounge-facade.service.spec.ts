import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  LoungeAccountSummaryDto,
  LoungeBillingCatalogDto,
  LoungeLanguage,
  LoungeRuntimeConfigDto,
  LoungeSubscription,
  LoungeSubscriptionDetailResponseDto,
  LoungeUser,
} from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeAuthPort } from '../ports/lounge-auth.port';
import { LoungeBillingPort } from '../ports/lounge-billing.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAttachmentPort } from '../ports/lounge-attachment.port';
import { LoungeGalleryPort } from '../ports/lounge-gallery.port';
import { LoungeSessionPort } from '../ports/lounge-session.port';
import {
  assertNonEmptyChatMessage,
  assertValidDeleteAccountRequest,
  assertValidPreCheckoutConsent,
  assertValidReconsentSubmission,
  assertValidSignUpConsent,
} from '../validators/lounge-business.validator';
import { LOUNGE_SILENT_REFRESH_COOLDOWN_MS } from '../stores/lounge-account-options.store';
import { LoungeShellStore } from '../stores/lounge-shell.store';
import { LoungeAuthService } from './lounge-auth.service';
import { LoungeFacadeService } from './lounge-facade.service';
import {
  buildLoungeTimezoneOptions,
  formatLoungeCopy,
  loadLoungeDictionary,
} from '../i18n';

describe('LoungeFacadeService', () => {
  let configMock: { getRuntimeConfig: jest.Mock<Promise<LoungeRuntimeConfigDto>, []> };
  let authMock: {
    getCurrentSession: jest.Mock;
    startXOAuth2Authorize: jest.Mock;
    exchangeXOAuth2Code: jest.Mock;
    loginWithX: jest.Mock;
    signUpWithX: jest.Mock;
    logout: jest.Mock;
  };
  let accountMock: {
    getAccountSummary: jest.Mock<Promise<LoungeAccountSummaryDto>, []>;
    updatePreferences: jest.Mock;
    updateDisclaimerConsent: jest.Mock;
    deleteAccount: jest.Mock;
  };
  let billingMock: {
    getCatalog: jest.Mock;
    createCheckout: jest.Mock;
    reconcileCheckoutSession: jest.Mock;
    createPortal: jest.Mock;
    getSubscriptionDetail: jest.Mock;
    withdrawEu: jest.Mock;
    listOrders: jest.Mock;
    getOrderReceipt: jest.Mock;
  };
  let sessionMock: { getSession: jest.Mock; listMessages: jest.Mock; sendMessage: jest.Mock };
  let galleryMock: { listGallery: jest.Mock };

  const baseSubscription: LoungeSubscription = {
    uid: 'uid_fac_1',
    tier: 'FREE',
    status: 'NONE',
    billingCurrency: 'JPY',
    dailyTurnQuota: 5,
    dailyRemainingTurns: 5,
    purchasedRemainingTurns: 20,
    remainingChatTurns: 25,
    earliestLotExpiresAt: null,
    lastDailyResetAt: '2026-11-24T00:00:00.000Z',
    lastQuotaResetTimezone: 'Asia/Tokyo',
    nextDailyResetAt: '2026-11-25T00:00:00.000Z',
    currentPeriodEnd: null,
    trialTicketUsed: false,
    cancelAtPeriodEnd: false,
    updatedAt: '2026-11-24T00:00:00.000Z',
  };

  const baseUser: LoungeUser = {
    uid: 'uid_fac_1',
    xUserId: '1000000010',
    xHandle: '@fac_user',
    displayName: 'Fac User',
    avatarUrl: 'assets/gemitec_icon.svg',
    status: 'ACTIVE',
    language: 'ja',
    timezone: 'Asia/Tokyo',
    onboardingCompleted: true,
    countryCode: 'JP',
    isEeaResident: false,
    preferredCurrency: 'JPY',
    disclaimerConsent: {
      disclaimerVersion: 1,
      agreedToGeminiTrainingUsage: true,
      agreedToZeroPiiProhibition: true,
      agreedToOneWayMemoryIsolation: true,
      agreedToNonEeaEligibility: true,
      scrolledToBottomAt: '2026-11-24T00:00:00.000Z',
      consentedAt: '2026-11-24T00:00:01.000Z',
    },
    createdAt: '2026-11-24T00:00:00.000Z',
    updatedAt: '2026-11-24T00:00:01.000Z',
    lastLoginAt: '2026-11-24T00:00:01.000Z',
  };

  const runtimeConfig: LoungeRuntimeConfigDto = {
    appVersion: 'v1.46.0',
    disclaimerVersion: 1,
    production: false,
    phase2EeaEnabled: false,
    legalUrls: {
      tosUrl: 'https://portal.example.com/tos',
      privacyUrl: 'https://portal.example.com/privacy',
      legalUrl: 'https://portal.example.com/legal',
    },
    persona: {
      displayName: 'レベッカ',
      englishName: 'Rebecca',
      brandName: 'Rebecca Private Lounge',
      avatarPath: 'assets/persona_cutout.webp',
      chatIconPath: 'assets/avatars/persona_icon.png',
      emotionAvatarPaths: {
        NEUTRAL: 'assets/avatars/persona_neutral.png',
        HAPPY: 'assets/avatars/persona_happy.png',
        TEASING: 'assets/avatars/persona_teasing.png',
        SHY: 'assets/avatars/persona_shy.png',
        EXCITED: 'assets/avatars/persona_excited.png',
        THOUGHTFUL: 'assets/avatars/persona_thoughtful.png',
        SURPRISED: 'assets/avatars/persona_surprised.png',
      },
    },
  };

  function setupTestBed(): LoungeFacadeService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: configMock },
        { provide: LoungeAuthPort, useValue: authMock },
        { provide: LoungeAccountPort, useValue: accountMock },
        { provide: LoungeBillingPort, useValue: billingMock },
        { provide: LoungeSessionPort, useValue: sessionMock },
        { provide: LoungeGalleryPort, useValue: galleryMock },
        {
          provide: LoungeAttachmentPort,
          useValue: { fetchAttachmentBlob: jest.fn(async () => new Blob(['webp'], { type: 'image/webp' })) },
        },
      ],
    });
    const facade = TestBed.inject(LoungeFacadeService);
    jest.spyOn(facade, 'navigateExternalUrl').mockImplementation(() => undefined);
    return facade;
  }

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    configMock = { getRuntimeConfig: jest.fn(async () => runtimeConfig) };
    authMock = {
      getCurrentSession: jest.fn(async () => null),
      startXOAuth2Authorize: jest.fn(async () => ({
        authorizeUrl: 'https://x.com/i/oauth2/authorize?state=pkce-state-123',
      })),
      exchangeXOAuth2Code: jest.fn(async () => ({ customToken: 'mock-custom-token' })),
      loginWithX: jest.fn(async () => ({ user: baseUser, appVersion: 'v1.46.0', issuedAt: '' })),
      signUpWithX: jest.fn(async () => ({
        user: { ...baseUser, onboardingCompleted: false },
        appVersion: 'v1.46.0',
        issuedAt: '',
      })),
      logout: jest.fn(async () => undefined),
    };
    accountMock = {
      getAccountSummary: jest.fn(async () => ({
        user: baseUser,
        subscription: baseSubscription,
        persona: runtimeConfig.persona,
        unlockedGalleryCount: 0,
        totalGalleryCount: 0,
        appVersion: 'v1.46.0',
      })),
      updatePreferences: jest.fn(async (req) => ({ ...baseUser, ...req })),
      updateDisclaimerConsent: jest.fn(async () => baseUser),
      deleteAccount: jest.fn(async () => undefined),
    };
    billingMock = {
      getCatalog: jest.fn(async () => ({}) as LoungeBillingCatalogDto),
      createCheckout: jest.fn(async () => ({
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
        sessionIdMasked: 'cs_...1',
      })),
      reconcileCheckoutSession: jest.fn(async () => ({ subscription: baseSubscription, verified: true })),
      createPortal: jest.fn(async () => ({ portalUrl: 'https://billing.stripe.com/p/1' })),
      getSubscriptionDetail: jest.fn(
        async () =>
          ({
            subscription: baseSubscription,
            quotaBreakdown: {
              dailyTurnQuota: 5,
              dailyRemainingTurns: 5,
              purchasedRemainingTurns: 20,
              remainingChatTurns: 25,
              activeLots: [],
              nextDailyResetAt: null,
              consumptionOrder: ['DAILY', 'LOT_FIFO'],
              phase2EuWithdrawalEligible: false,
            },
          }) satisfies LoungeSubscriptionDetailResponseDto,
      ),
      withdrawEu: jest.fn(async () => ({
        withdrawnAt: '2026-11-24T00:00:00.000Z',
        refundedAmountMinor: 500,
        currency: 'JPY',
        revokedTurns: 100,
        receiptEmailDispatched: true,
        subscription: baseSubscription,
      })),
      resumeSubscription: jest.fn(async () => ({
        subscription: baseSubscription,
        resumed: false,
      })),
      listOrders: jest.fn(async () => ({ orders: [], hasMore: false, nextCursor: null })),
      getOrderReceipt: jest.fn(async () => ({
        receiptUrl: 'https://pay.stripe.com/receipts/ch_1',
      })),
    };
    sessionMock = {
      getSession: jest.fn(async () => ({
        id: 'uid_fac_1',
        uid: 'uid_fac_1',
        title: 'Private Lounge',
        messageCount: 0,
        currentEmotion: 'NEUTRAL',
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
      })),
      listMessages: jest.fn(async () => ({
        data: [],
        meta: { currentPage: 1, limit: 20, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
      })),
      sendMessage: jest.fn(),
    };
    galleryMock = {
      listGallery: jest.fn(async () => ({
        data: [],
        meta: { currentPage: 1, limit: 12, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 0, totalCount: 0 },
      })),
    };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('surfaces explicit configLoadError on /config failure and recovers on retryInitializeLounge()', async () => {
    configMock.getRuntimeConfig.mockRejectedValueOnce(
      new LoungeClientApiError(503, 'Service unavailable https://internal.invalid', 'UPSTREAM_UNAVAILABLE'),
    );
    const facade = setupTestBed();
    await facade.ready;

    expect(facade.configLoadError()).toBe(facade.t('configLoadErrorBody'));
    expect(facade.configLoadError()).not.toContain('internal.invalid');
    expect(facade.activeView()).toBe('AUTH');

    await facade.retryInitializeLounge();
    expect(facade.configLoadError()).toBeNull();
    expect(facade.personaBranding().brandName).toBe('Rebecca Private Lounge');
    expect(facade.legalUrls()?.privacyUrl).toBe('https://portal.example.com/privacy');
  });

  it('enforces Phase 1 non-EEA confirmation and maps GEO_BLOCKED / GEO_UNAVAILABLE to localized messages', async () => {
    const facade = setupTestBed();
    await facade.ready;

    facade.setAuthMode('SIGNUP');
    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    expect(facade.canSubmitSignUp()).toBe(false);

    facade.setNonEeaEligibilityChecked(true);
    expect(facade.canSubmitSignUp()).toBe(true);

    authMock.signUpWithX.mockRejectedValueOnce(
      new LoungeClientApiError(403, 'Geo blocked', 'GEO_BLOCKED'),
    );
    await facade.submitSignUpWithX();
    expect(facade.errorMessage()).toBe(facade.t('geoBlockedError'));

    authMock.loginWithX.mockRejectedValueOnce(
      new LoungeClientApiError(503, 'Geo unknown', 'GEO_UNAVAILABLE'),
    );
    await facade.submitLoginWithX();
    expect(facade.errorMessage()).toBe(facade.t('geoUnavailableError'));
  });

  it('manages inline 2-step EU withdrawal confirmation and localized tier/status helpers', async () => {
    const facade = setupTestBed();
    await facade.ready;

    expect(facade.getTierLabel('FREE')).toBe(facade.t('tierFreeLabel'));
    expect(facade.getTierLabel('STANDARD')).toBe(facade.t('tierStandardLabel'));
    expect(facade.getSubscriptionStatusLabel('ACTIVE')).toBe(facade.t('subStatusActiveLabel'));
    expect(facade.getSubscriptionStatusLabel('CANCELING')).toBe(facade.t('subStatusCancelingLabel'));
    expect(facade.getSubscriptionStatusLabel('CANCELED')).toBe(facade.t('subStatusCanceledLabel'));
    expect(facade.getSubscriptionStatusLabel('PAST_DUE')).toBe(facade.t('subStatusPastDueLabel'));
    expect(facade.getSubscriptionStatusLabel('NONE')).toBe(facade.t('subStatusNoneLabel'));

    facade.requestEuWithdrawalConfirmation({
      targetType: 'CREDIT_LOT',
      targetId: 'lot_eu_1',
      confirmedWithdrawal: true,
    });
    expect(facade.pendingEuWithdrawal()?.targetId).toBe('lot_eu_1');
    facade.cancelEuWithdrawalConfirmation();
    expect(facade.pendingEuWithdrawal()).toBeNull();

    await facade.confirmPendingEuWithdrawal(); // no-op when null
    expect(billingMock.withdrawEu).not.toHaveBeenCalled();

    facade.requestEuWithdrawalConfirmation({
      targetType: 'SUBSCRIPTION',
      targetId: 'sub_eu_1',
      confirmedWithdrawal: true,
    });
    await facade.confirmPendingEuWithdrawal();
    expect(billingMock.withdrawEu).toHaveBeenCalledWith({
      targetType: 'SUBSCRIPTION',
      targetId: 'sub_eu_1',
      confirmedWithdrawal: true,
    });
    expect(facade.billingBannerNotice()?.tone).toBe('success');
  });

  it('rejects untrusted Stripe redirect URLs and handles checkout/portal/analytics rollbacks cleanly', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();

    billingMock.createCheckout.mockResolvedValueOnce({
      checkoutUrl: 'https://evil.example/pay',
      sessionIdMasked: 'cs_...bad',
    });
    facade.openPreCheckoutModal({
      productId: 'CHARGE_TICKET_100',
      mode: 'payment',
      currency: 'JPY',
      unitAmountMinor: 500,
      formattedPrice: '¥500',
      grantedTurns: 100,
      validityDays: 180,
      taxInclusive: true,
      promotionCodesAllowed: true,
      available: true,
      eligible: true,
    });
    await facade.submitCheckout({
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
    expect(facade.errorMessage()).toBe(facade.t('errorUntrustedRedirectUrl'));
    expect(facade.isLoadingBilling()).toBe(false);

    // Valid Stripe Checkout redirect keeps isLoadingBilling locked to prevent double-submit
    facade.openPreCheckoutModal({
      productId: 'CHARGE_TICKET_100',
      mode: 'payment',
      currency: 'JPY',
      unitAmountMinor: 500,
      formattedPrice: '¥500',
      grantedTurns: 100,
      validityDays: 180,
      taxInclusive: true,
      promotionCodesAllowed: true,
      available: true,
      eligible: true,
    });
    await facade.submitCheckout({
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
    expect(facade.isLoadingBilling()).toBe(true);
    expect(facade.selectedCheckoutProduct()).toBeNull();
    facade.isLoadingBilling.set(false);

    // Valid Customer Portal redirect keeps isLoadingBilling locked; failure unlocks cleanly
    await facade.openCustomerPortal('default');
    expect(facade.isLoadingBilling()).toBe(true);
    facade.isLoadingBilling.set(false);

    facade.openPreCheckoutModal({
      productId: 'CHARGE_TICKET_100',
      mode: 'payment',
      currency: 'JPY',
      unitAmountMinor: 500,
      formattedPrice: '¥500',
      grantedTurns: 100,
      validityDays: 180,
      taxInclusive: true,
      promotionCodesAllowed: true,
      available: true,
      eligible: true,
    });
    await expect(
      facade.submitCheckout({
        acceptedPurchaseDisclosure: false,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      }),
    ).rejects.toThrow(/All required pre-checkout disclosures/);
    facade.closePreCheckoutModal();
  });

  it('maps backend error codes/HTTP statuses cleanly without leaking raw internal messages', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();

    const codeExpectations: readonly [string, string][] = [
      ['DISPUTE_BLOCKED', facade.t('billingDisputeBlockedNotice')],
      ['QUOTA_EXHAUSTED', facade.t('quotaExhaustedBanner')],
      ['COMING_SOON', facade.t('errorBillingComingSoon')],
      ['TRIAL_ALREADY_USED', facade.t('errorTrialAlreadyUsed')],
      ['SUBSCRIPTION_ALREADY_ACTIVE', facade.t('errorSubscriptionAlreadyActive')],
      ['EU_WITHDRAWAL_UNAVAILABLE', facade.t('errorEuWithdrawalUnavailable')],
      ['STRIPE_CANCELLATION_FAILED', facade.t('deleteModalStripeErrorBanner')],
      ['UNTRUSTED_REDIRECT_URL', facade.t('errorUntrustedRedirectUrl')],
      ['ACCOUNT_NOT_FOUND', facade.t('errorAccountNotFound')],
    ];
    for (const [code, expected] of codeExpectations) {
      sessionMock.sendMessage.mockRejectedValueOnce(new LoungeClientApiError(400, 'raw secret trace', code));
      await facade.sendMessage('hello');
      expect(facade.errorMessage()).toBe(expected);
      expect(facade.errorMessage()).not.toContain('raw secret trace');
    }

    const statusExpectations: readonly [number, string][] = [
      [0, facade.t('errorNetwork')],
      [401, facade.t('errorUnauthorized')],
      [403, facade.t('errorForbidden')],
      [409, facade.t('errorAccountConflict')],
      [429, facade.t('errorRateLimited')],
      [500, facade.t('errorGeneric')],
    ];
    for (const [status, expected] of statusExpectations) {
      sessionMock.sendMessage.mockRejectedValueOnce(new LoungeClientApiError(status, 'https://internal.api/debug'));
      await facade.sendMessage('hello');
      expect(facade.errorMessage()).toBe(expected);
      expect(facade.errorMessage()).not.toContain('internal.api');
    }
  });

  it('prevents stale out-of-order rollbacks/writes across concurrent preference updates', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();

    let rejectLang1!: (err: Error) => void;
    let resolveLang2!: (user: LoungeUser) => void;
    accountMock.updatePreferences
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectLang1 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLang2 = resolve;
          }),
      );

    const pLang1 = facade.setLanguage('de');
    const pLang2 = facade.setLanguage('en');
    resolveLang2({ ...baseUser, language: 'en' });
    await pLang2;
    rejectLang1(new Error('late timeout'));
    await pLang1;
    expect(facade.lang()).toBe('en');
    expect(facade.accountSummary()?.user.language).toBe('en');
    expect(facade.errorMessage()).toBeNull();

    let rejectTz1!: (err: Error) => void;
    let resolveTz2!: (user: LoungeUser) => void;
    accountMock.updatePreferences
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectTz1 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveTz2 = resolve;
          }),
      );

    const pTz1 = facade.setTimezone('UTC');
    const pTz2 = facade.setTimezone('Europe/Paris');
    resolveTz2({ ...baseUser, language: 'en', timezone: 'Europe/Paris' });
    await pTz2;
    rejectTz1(new Error('late tz timeout'));
    await pTz1;
    expect(facade.timezone()).toBe('Europe/Paris');
    expect(facade.errorMessage()).toBeNull();
  });

  it('handles missing session_id redirects, strips emuXUser in production, resets disclaimer on tab switch, and protects translations', async () => {
    window.history.replaceState({}, '', '/?checkout=success&emuXUser=invalid!param');
    authMock.getCurrentSession.mockResolvedValueOnce({
      user: baseUser,
      appVersion: 'v1.46.0',
      issuedAt: '',
    });
    const facade = setupTestBed();
    await facade.ready;
    expect(facade.activeView()).toBe('BILLING');
    expect(facade.errorMessage()).toBe(facade.t('errorCheckoutVerificationMissing'));
    expect(facade.isLoadingBilling()).toBe(false);
    expect(window.location.search).toBe('');

    // Production runtime strips even syntactically valid emuXUser query params
    const injectedAuthService = TestBed.inject(LoungeAuthService);
    jest.spyOn(injectedAuthService, 'isConfigured').mockReturnValue(true);
    jest.spyOn(injectedAuthService, 'hasPersistedSessionHint').mockResolvedValue(true);
    jest.spyOn(injectedAuthService, 'waitForInit').mockResolvedValue(undefined);
    jest.spyOn(injectedAuthService, 'getToken').mockResolvedValue('fb-prod-token');
    configMock.getRuntimeConfig.mockResolvedValueOnce({
      ...runtimeConfig,
      production: true,
    });
    window.history.replaceState({}, '', '/?checkout=cancel&emuXUser=emu_user_1');
    authMock.loginWithX.mockResolvedValueOnce({
      user: baseUser,
      appVersion: 'v1.46.0',
      issuedAt: '',
    });
    await facade.initializeLounge();
    expect(window.location.search).toBe('');

    // Switching authMode resets disclaimer scroll and checkbox state
    facade.setAuthMode('SIGNUP');
    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    expect(facade.disclaimerChecked()).toBe(true);
    facade.setAuthMode('LOGIN');
    expect(facade.disclaimerScrolledToBottom()).toBe(false);
    expect(facade.disclaimerChecked()).toBe(false);

    // Safe regex replacement for '$' sequences in persona name + dynamic IANA timezone builder + 8-locale audit
    expect(formatLoungeCopy('Hi {name}!', 'Reb$&ecca$$1')).toBe('Hi Reb$&ecca$$1!');
    expect(buildLoungeTimezoneOptions('Europe/Berlin')[0]?.value).toBe('Europe/Berlin');
    expect(buildLoungeTimezoneOptions('Europe/Berlin')[0]?.label).toMatch(/^\(UTC[+-]\d{2}:\d{2}\) Europe\/Berlin$/);
    expect(buildLoungeTimezoneOptions('Invalid/Not_A_Zone')).toHaveLength(29);

    const locales: readonly LoungeLanguage[] = ['ja', 'en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th'];
    for (const locale of locales) {
      const dict = await loadLoungeDictionary(locale);
      for (const value of Object.values(dict)) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
      expect(dict.billingStandardDesc).toMatch(/50/);
      expect(dict.subExpiringSoonWarning).toContain('{name}');
      if (locale !== 'en') {
        expect(dict.newGalleryBadge).not.toBe('NEW GALLERY');
      }
    }
  });

  it('orchestrates Firebase auth lifecycle and enforces core business validators independently of HTTP adapters', async () => {
    const authServiceStub = {
      configured: true,
      isConfigured: jest.fn(() => authServiceStub.configured),
      configure: jest.fn(),
      waitForInit: jest.fn(async () => undefined),
      getToken: jest.fn<Promise<string | null>, [boolean?]>(async () => 'fb-token-1'),
      isXOAuth2Configured: jest.fn(() => false),
      buildXOAuth2AuthorizePayload: jest.fn(() => ({
        redirectUri: 'http://localhost/auth/x/callback',
      })),
      navigateToAuthorizeUrl: jest.fn(),
      signInWithCustomToken: jest.fn(async () => ({
        idToken: 'custom-token-id-jwt',
        uid: 'x_2068',
      })),
      signOutFirebase: jest.fn(async () => undefined),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: configMock },
        { provide: LoungeAuthPort, useValue: authMock },
        { provide: LoungeAccountPort, useValue: accountMock },
        { provide: LoungeBillingPort, useValue: billingMock },
        { provide: LoungeSessionPort, useValue: sessionMock },
        { provide: LoungeGalleryPort, useValue: galleryMock },
        {
          provide: LoungeAttachmentPort,
          useValue: { fetchAttachmentBlob: jest.fn(async () => new Blob(['webp'], { type: 'image/webp' })) },
        },
        { provide: LoungeAuthService, useValue: authServiceStub },
      ],
    });
    const facade = TestBed.inject(LoungeFacadeService);
    jest.spyOn(facade, 'navigateExternalUrl').mockImplementation(() => undefined);

    // 401 session restore clears stale Firebase session cleanly
    authMock.loginWithX.mockRejectedValueOnce(new LoungeClientApiError(401, 'Expired'));
    await facade.ready;
    expect(authServiceStub.configure).toHaveBeenCalledWith(runtimeConfig);
    expect(authServiceStub.waitForInit).toHaveBeenCalled();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
    expect(facade.activeView()).toBe('AUTH');

    // Null token skips /auth/login call cleanly
    authServiceStub.getToken.mockResolvedValueOnce(null);
    await facade.initializeLounge();
    expect(facade.activeView()).toBe('AUTH');

    // 403 GEO_BLOCKED on restore signs out Firebase and surfaces localized geo error
    authMock.loginWithX.mockRejectedValueOnce(new LoungeClientApiError(403, 'Geo blocked', 'GEO_BLOCKED'));
    await facade.initializeLounge();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(2);
    expect(facade.errorMessage()).toBe(facade.t('geoBlockedError'));

    // Missing xOAuth2ClientId fails fast regardless of production === false or true
    authServiceStub.isXOAuth2Configured.mockReturnValue(false);
    await facade.submitLoginWithX();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    facade.setAuthMode('SIGNUP');
    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    facade.setNonEeaEligibilityChecked(true);
    await facade.submitSignUpWithX();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    facade.dismissError();

    // Missing firebase Web config fails closed in production without calling /auth/login or BFF
    authServiceStub.configured = false;
    configMock.getRuntimeConfig.mockResolvedValueOnce({ ...runtimeConfig, production: true });
    authMock.getCurrentSession.mockClear();
    await facade.initializeLounge();
    expect(authMock.getCurrentSession).not.toHaveBeenCalled();
    await facade.submitLoginWithX();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    facade.dismissError();
    authServiceStub.configured = true;
    await facade.initializeLounge();

    // Explicit login/signup token paths verify 404->ACCOUNT_NOT_FOUND, 409 conflict cleanup, and logout/delete signOutFirebase
    authMock.loginWithX.mockRejectedValueOnce(new LoungeClientApiError(404, 'Unregistered'));
    await facade.submitLoginWithX('explicit-login-jwt');
    expect(facade.errorMessage()).toBe(facade.t('errorAccountNotFound'));
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(3);

    facade.setAuthMode('SIGNUP');
    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    facade.setNonEeaEligibilityChecked(true);
    authMock.signUpWithX.mockRejectedValueOnce(new LoungeClientApiError(409, 'Conflict'));
    await facade.submitSignUpWithX('explicit-signup-jwt', 'oauth-code-1');
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(4);

    await facade.submitLoginWithX('explicit-login-jwt');
    await facade.logout();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(5);

    await facade.submitLoginWithX('explicit-login-jwt');
    facade.openDeleteAccountModal();
    facade.proceedToDeleteAccountStep2();
    facade.setDeleteConfirmIrreversible(true);
    facade.setDeleteConfirmNoRefund(true);
    await facade.confirmDeleteAccount();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(6);

    // Unified OAuth 2.0 PKCE Login + Sign-Up round-trips (no PKCE secrets in sessionStorage), ACCOUNT_NOT_FOUND mapping, CSRF rejection, and access_denied cancellation
    authServiceStub.isXOAuth2Configured.mockReturnValue(true);
    await facade.submitLoginWithX();
    expect(authMock.startXOAuth2Authorize).toHaveBeenLastCalledWith({
      redirectUri: 'http://localhost/auth/x/callback',
    });
    expect(authServiceStub.navigateToAuthorizeUrl).toHaveBeenCalledWith(
      'https://x.com/i/oauth2/authorize?state=pkce-state-123',
    );
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).not.toContain('verifier');
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).not.toContain('pkce-state');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_code_login&state=pkce-state-123');
    await facade.initializeLounge();
    expect(authMock.exchangeXOAuth2Code).toHaveBeenLastCalledWith({
      code: 'x_code_login',
      state: 'pkce-state-123',
    });
    expect(authServiceStub.signInWithCustomToken).toHaveBeenCalledWith('mock-custom-token');
    expect(authMock.loginWithX).toHaveBeenLastCalledWith({ idToken: 'custom-token-id-jwt' });
    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toBe('');

    // Callback login returning 401 unregistered maps to errorAccountNotFound and cleans up Firebase session
    await facade.submitLoginWithX();
    window.history.replaceState({}, '', '/auth/x/callback?code=x_code_unreg&state=pkce-state-123');
    authMock.loginWithX.mockRejectedValueOnce(
      new LoungeClientApiError(401, 'Private Lounge user not registered'),
    );
    await facade.initializeLounge();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.errorMessage()).toBe(facade.t('errorAccountNotFound'));
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(7);

    // SignUp OAuth 2.0 PKCE preserves consent & creates account
    facade.setAuthMode('SIGNUP');
    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    facade.setNonEeaEligibilityChecked(true);
    await facade.submitSignUpWithX();
    window.history.replaceState({}, '', '/auth/x/callback?code=x_code_signup&state=pkce-state-123');
    await facade.initializeLounge();
    expect(authMock.signUpWithX).toHaveBeenLastCalledWith(
      expect.objectContaining({ idToken: 'custom-token-id-jwt' }),
    );

    // Server-rejected CSRF state mismatch fails cleanly with error toast
    await facade.submitLoginWithX();
    authMock.exchangeXOAuth2Code.mockRejectedValueOnce(
      new LoungeClientApiError(401, 'X OAuth 2.0 state verification failed'),
    );
    window.history.replaceState({}, '', '/auth/x/callback?code=x_code_evil&state=wrong-state');
    await facade.initializeLounge();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.errorMessage()).toBe(facade.t('errorUnauthorized'));

    // User cancellation (?error=access_denied) clears state silently without showing an error banner
    facade.dismissError();
    await facade.submitLoginWithX();
    window.history.replaceState({}, '', '/auth/x/callback?error=access_denied&state=pkce-state-123');
    await facade.initializeLounge();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.errorMessage()).toBeNull();

    // Non-callback routes with ?state=&code= are NOT hijacked as X OAuth 2.0 callbacks
    authMock.exchangeXOAuth2Code.mockClear();
    window.history.replaceState({}, '', '/?code=unrelated_code&state=unrelated_state');
    authServiceStub.getToken.mockResolvedValueOnce(null);
    await facade.initializeLounge();
    expect(authMock.exchangeXOAuth2Code).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?code=unrelated_code&state=unrelated_state');
    window.history.replaceState({}, '', '/');

    authServiceStub.isXOAuth2Configured.mockReturnValue(false);

    // Pure core business validators enforce mandatory contracts cleanly
    expect(() =>
      assertValidSignUpConsent(
        {
          ...baseUser.disclaimerConsent,
          agreedToGeminiTrainingUsage: false,
        },
        false,
      ),
    ).toThrow(/Mandatory disclaimer terms/);
    expect(() =>
      assertValidSignUpConsent(
        {
          ...baseUser.disclaimerConsent,
          agreedToNonEeaEligibility: false,
        },
        false,
      ),
    ).toThrow(/Non-EEA eligibility/);
    expect(() =>
      assertValidReconsentSubmission(
        {
          ...baseUser.disclaimerConsent,
          agreedToZeroPiiProhibition: false,
        },
        2,
        false,
      ),
    ).toThrow(/Mandatory disclaimer clauses/);
    expect(() =>
      assertValidReconsentSubmission(
        {
          ...baseUser.disclaimerConsent,
          agreedToNonEeaEligibility: false,
        },
        2,
        false,
      ),
    ).toThrow(/Non-EEA eligibility/);
    expect(() =>
      assertValidReconsentSubmission(
        {
          ...baseUser.disclaimerConsent,
          disclaimerVersion: 1,
        },
        2,
        true,
      ),
    ).toThrow(/must match active version 2/);
    expect(() =>
      assertValidDeleteAccountRequest({
        confirmedIrreversibleDeletion: true,
        confirmedNoRefundForRemainingTurns: false,
      }),
    ).toThrow(/Both irreversible deletion/);
    expect(() => assertNonEmptyChatMessage('   ')).toThrow(/cannot be empty/);
    expect(assertNonEmptyChatMessage('  hi  ')).toBe('hi');
    expect(() =>
      assertValidPreCheckoutConsent({
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: false,
        confirmedAdultOrParentalConsent: true,
      }),
    ).toThrow(/pre-checkout disclosures/);
  });

  it('tracks low-quota nudge boundaries (0, 1, 2, 3), keeps dismissal across turn decrements, and resets on replenishment or logout', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();
    const currentSub = facade.accountSummary()?.subscription;
    if (!currentSub) {
      throw new Error('Expected hydrated account subscription');
    }

    // Above threshold (remainingChatTurns = 3): nudge stays hidden
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 3, dailyRemainingTurns: 3 },
          }
        : prev,
    );
    expect(facade.isLowQuotaNudge()).toBe(false);

    // At threshold (remainingChatTurns = 2): nudge becomes visible
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 2, dailyRemainingTurns: 2 },
          }
        : prev,
    );
    expect(facade.isLowQuotaNudge()).toBe(true);

    // Dismissing hides the nudge immediately and stays dismissed when remaining turns drops from 2 -> 1
    facade.dismissLowQuotaNudge();
    expect(facade.isLowQuotaNudge()).toBe(false);

    sessionMock.sendMessage.mockResolvedValueOnce({
      session: {
        id: 'uid_fac_1',
        uid: 'uid_fac_1',
        title: 'Private Lounge',
        messageCount: 2,
        currentEmotion: 'HAPPY',
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:01:00.000Z',
      },
      userMessage: {
        id: 'u_low_1',
        sessionId: 'uid_fac_1',
        uid: 'uid_fac_1',
        role: 'USER',
        content: 'hello',
        emotion: 'NEUTRAL',
        createdAt: '2026-11-24T00:01:00.000Z',
      },
      assistantMessage: {
        id: 'a_low_1',
        sessionId: 'uid_fac_1',
        uid: 'uid_fac_1',
        role: 'ASSISTANT',
        content: 'hi',
        emotion: 'HAPPY',
        createdAt: '2026-11-24T00:01:01.000Z',
      },
      remainingChatTurns: 1,
    });
    await facade.sendMessage('hello');
    expect(facade.accountSummary()?.subscription.remainingChatTurns).toBe(1);
    expect(facade.isLowQuotaNudge()).toBe(false);

    // Replenishing above threshold resets dismissal so dropping back to <= 2 surfaces it again
    billingMock.getSubscriptionDetail.mockResolvedValueOnce({
      subscription: { ...currentSub, remainingChatTurns: 10, purchasedRemainingTurns: 10 },
      quotaBreakdown: {
        dailyTurnQuota: 5,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 10,
        remainingChatTurns: 10,
        activeLots: [],
        nextDailyResetAt: null,
        consumptionOrder: ['DAILY', 'LOT_FIFO'],
        phase2EuWithdrawalEligible: false,
      },
    });
    await facade.openBilling('SUBSCRIPTION');
    expect(facade.isLowQuotaNudge()).toBe(false);

    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 1, dailyRemainingTurns: 1 },
          }
        : prev,
    );
    expect(facade.isLowQuotaNudge()).toBe(true);

    // Quota exhausted (0): low-quota nudge hides cleanly in favor of quota-exhausted banner
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 0, dailyRemainingTurns: 0 },
          }
        : prev,
    );
    expect(facade.isLowQuotaNudge()).toBe(false);

    // Dismissing then logging out clears dismissal state cleanly for the next login
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 2, dailyRemainingTurns: 2 },
          }
        : prev,
    );
    facade.dismissLowQuotaNudge();
    expect(facade.isLowQuotaNudge()).toBe(false);

    await facade.logout();
    accountMock.getAccountSummary.mockResolvedValueOnce({
      user: baseUser,
      subscription: { ...currentSub, remainingChatTurns: 2, dailyRemainingTurns: 2 },
      persona: runtimeConfig.persona,
      unlockedGalleryCount: 0,
      totalGalleryCount: 0,
      appVersion: 'v1.46.0',
    });
    await facade.submitLoginWithX();
    expect(facade.isLowQuotaNudge()).toBe(true);
  });

  it('evaluates visibility cooldown and nextDailyResetAt boundaries and deduplicates silent quota refreshes', async () => {
    const facade = setupTestBed();
    await facade.ready;

    // Unauthenticated shell never schedules visibility sync
    expect(facade.shouldSyncSubscriptionOnVisibility(Date.now())).toBe(false);
    await facade.refreshSubscriptionSummarySilently();
    expect(accountMock.getAccountSummary).not.toHaveBeenCalled();

    const baseNow = Date.parse('2026-12-06T23:55:00.000Z');
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
    const futureResetIso = '2026-12-07T00:00:00.000Z';
    try {
      accountMock.getAccountSummary.mockResolvedValueOnce({
        user: baseUser,
        subscription: {
          ...baseSubscription,
          remainingChatTurns: 0,
          dailyRemainingTurns: 0,
          purchasedRemainingTurns: 0,
          nextDailyResetAt: futureResetIso,
        },
        persona: runtimeConfig.persona,
        unlockedGalleryCount: 0,
        totalGalleryCount: 0,
        appVersion: 'v1.46.0',
      });
      await facade.submitLoginWithX();
      accountMock.getAccountSummary.mockClear();

      // Within cooldown before nextDailyResetAt: false at N-1, true at exact N
      expect(facade.shouldSyncSubscriptionOnVisibility(baseNow + LOUNGE_SILENT_REFRESH_COOLDOWN_MS - 1)).toBe(
        false,
      );
      expect(facade.shouldSyncSubscriptionOnVisibility(baseNow + LOUNGE_SILENT_REFRESH_COOLDOWN_MS)).toBe(
        true,
      );
      // Even 1ms after nextDailyResetAt: true immediately regardless of cooldown
      expect(facade.shouldSyncSubscriptionOnVisibility(Date.parse(futureResetIso))).toBe(true);

      // Concurrent silent refreshes collapse into one network call and update quota without loading/error chrome
      let resolveRefresh!: (summary: LoungeAccountSummaryDto) => void;
      accountMock.getAccountSummary.mockImplementationOnce(
        () =>
          new Promise<LoungeAccountSummaryDto>((resolve) => {
            resolveRefresh = resolve;
          }),
      );
      const p1 = facade.refreshSubscriptionSummarySilently();
      const p2 = facade.refreshSubscriptionSummarySilently();
      expect(accountMock.getAccountSummary).toHaveBeenCalledTimes(1);
      expect(facade.isLoading()).toBe(false);

      resolveRefresh({
        user: baseUser,
        subscription: {
          ...baseSubscription,
          remainingChatTurns: 5,
          dailyRemainingTurns: 5,
          purchasedRemainingTurns: 0,
          nextDailyResetAt: '2026-12-08T00:00:00.000Z',
        },
        persona: runtimeConfig.persona,
        unlockedGalleryCount: 2,
        totalGalleryCount: 5,
        appVersion: 'v1.46.0',
      });
      await Promise.all([p1, p2]);
      expect(facade.accountSummary()?.subscription.remainingChatTurns).toBe(5);
      expect(facade.isQuotaExhausted()).toBe(false);
      expect(facade.errorMessage()).toBeNull();

      // Transient network failures stay silent without triggering error toast
      accountMock.getAccountSummary.mockRejectedValueOnce(new Error('Offline'));
      await facade.refreshSubscriptionSummarySilently();
      expect(facade.errorMessage()).toBeNull();
      expect(facade.accountSummary()?.subscription.remainingChatTurns).toBe(5);

      // In-flight silent refresh resolving after logout never resurrects accountSummary
      let resolvePostLogout!: (summary: LoungeAccountSummaryDto) => void;
      accountMock.getAccountSummary.mockImplementationOnce(
        () =>
          new Promise<LoungeAccountSummaryDto>((resolve) => {
            resolvePostLogout = resolve;
          }),
      );
      const inflight = facade.refreshSubscriptionSummarySilently();
      await facade.logout();
      expect(facade.accountSummary()).toBeNull();
      resolvePostLogout({
        user: baseUser,
        subscription: baseSubscription,
        persona: runtimeConfig.persona,
        unlockedGalleryCount: 0,
        totalGalleryCount: 0,
        appVersion: 'v1.46.0',
      });
      await inflight;
      expect(facade.accountSummary()).toBeNull();
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('stages validated image attachments, submits image-only turns, rolls back on error, and maps all attachment errors cleanly', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();

    // Reject SVG payload and surface localized error message
    const badSvg = new File(['<svg></svg>'], 'bad.svg', { type: 'image/svg+xml' });
    await facade.selectAttachmentFiles([badSvg]);
    expect(facade.pendingAttachment()).toBeNull();
    expect(facade.errorMessage()).toBe(facade.t('errorAttachmentUnsupportedType'));

    // Valid PNG clears previous error and stages preview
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

      // Failure during image-only send restores BOTH draft and pending attachment
      sessionMock.sendMessage.mockRejectedValueOnce(
        new LoungeClientApiError(413, 'Too big', 'ATTACHMENT_TOO_LARGE'),
      );
      await facade.sendMessage('');
      expect(facade.pendingAttachment()?.name).toBe('sketch.png');
      expect(facade.errorMessage()).toBe(facade.t('errorAttachmentTooLarge'));

      // Success clears staged attachment and passes File as second argument to SessionPort
      sessionMock.sendMessage.mockResolvedValueOnce({
        session: {
          id: 'uid_fac_1',
          uid: 'uid_fac_1',
          title: 'Private Lounge',
          messageCount: 2,
          currentEmotion: 'HAPPY',
          publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
          lastMessagePreview: 'Nice art!',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:05.000Z',
        },
        userMessage: {
          id: 'u_msg_att_1',
          sessionId: 'uid_fac_1',
          uid: 'uid_fac_1',
          role: 'USER',
          content: '',
          emotion: 'NEUTRAL',
          attachmentId: 'att_server_1',
          attachmentMimeType: 'image/webp',
          createdAt: '2026-12-01T00:00:04.000Z',
        },
        assistantMessage: {
          id: 'a_msg_att_1',
          sessionId: 'uid_fac_1',
          uid: 'uid_fac_1',
          role: 'ASSISTANT',
          content: 'Nice art!',
          emotion: 'HAPPY',
          createdAt: '2026-12-01T00:00:05.000Z',
        },
        remainingChatTurns: 24,
        subscription: { ...baseSubscription, remainingChatTurns: 24 },
      });
      await facade.sendMessage('');
      expect(facade.pendingAttachment()).toBeNull();
      expect(sessionMock.sendMessage).toHaveBeenLastCalledWith({ content: '' }, validPng);

      // Cover remaining error code mappings on LoungeShellStore
      const shellStore = TestBed.inject(LoungeShellStore);
      expect(
        shellStore.mapUiError(new LoungeClientApiError(400, 'many', 'ATTACHMENT_TOO_MANY_FILES'), 'errorGeneric'),
      ).toBe(facade.t('errorAttachmentTooManyFiles'));
      expect(
        shellStore.mapUiError(new LoungeClientApiError(400, 'corrupt', 'ATTACHMENT_CORRUPT'), 'errorGeneric'),
      ).toBe(facade.t('errorAttachmentCorrupt'));
      expect(
        shellStore.mapUiError(
          new LoungeClientApiError(400, 'dims', 'ATTACHMENT_DIMENSIONS_EXCEEDED'),
          'errorGeneric',
        ),
      ).toBe(facade.t('errorAttachmentDimensionsExceeded'));
      expect(
        shellStore.mapUiError(new LoungeClientApiError(404, 'not found', 'ATTACHMENT_NOT_FOUND'), 'errorGeneric'),
      ).toBe(facade.t('errorAttachmentNotFound'));
      expect(
        shellStore.mapUiError(new LoungeClientApiError(413, 'payload too large'), 'errorGeneric'),
      ).toBe(facade.t('errorAttachmentTooLarge'));

      facade.clearPendingAttachment();
      expect(facade.pendingAttachment()).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('reconciles server-persisted turns on status-0 mobile sleep disconnect and acquires/releases Screen Wake Lock', async () => {
    const facade = setupTestBed();
    await facade.ready;
    await facade.submitLoginWithX();

    const releaseSpy = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const requestWakeLockSpy = jest
      .fn<Promise<{ release: () => Promise<void> }>, [string]>()
      .mockResolvedValue({ release: releaseSpy });
    const origWakeLock = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestWakeLockSpy },
      configurable: true,
    });

    try {
      sessionMock.sendMessage.mockRejectedValueOnce(
        new LoungeClientApiError(0, 'Network request failed'),
      );
      sessionMock.getSession.mockResolvedValueOnce({
        id: 'uid_fac_1',
        uid: 'uid_fac_1',
        title: 'Private Lounge',
        messageCount: 2,
        currentEmotion: 'HAPPY',
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-12-08T10:00:05.000Z',
      });
      sessionMock.listMessages.mockResolvedValueOnce({
        data: [
          {
            id: 'u_reconciled_1',
            sessionId: 'uid_fac_1',
            uid: 'uid_fac_1',
            role: 'USER',
            content: 'Lunch calories?',
            emotion: 'NEUTRAL',
            createdAt: '2026-12-08T10:00:00.000Z',
          },
          {
            id: 'a_reconciled_1',
            sessionId: 'uid_fac_1',
            uid: 'uid_fac_1',
            role: 'ASSISTANT',
            content: 'Looks like around 650 kcal!',
            emotion: 'HAPPY',
            createdAt: '2026-12-08T10:00:05.000Z',
          },
        ],
        meta: { page: 1, limit: 20, totalItems: 2, hasMore: false, nextCursor: null },
      });

      await facade.sendMessage('Lunch calories?');

      expect(requestWakeLockSpy).toHaveBeenCalledWith('screen');
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(facade.errorMessage()).toBeNull();
      expect(facade.composerDraft()).toBe('');
      expect(facade.messages().map((m) => m.id)).toEqual(['u_reconciled_1', 'a_reconciled_1']);
      expect(facade.messagesTotalItems()).toBe(2);
    } finally {
      if (origWakeLock) {
        Object.defineProperty(navigator, 'wakeLock', origWakeLock);
      } else {
        delete (navigator as unknown as Record<string, unknown>)['wakeLock'];
      }
    }
  });

  it('rolls back draft on status-0 disconnect only when bounded reconcile finds no persisted turn, and syncs on resume after cooldown', async () => {
    jest.useFakeTimers();
    try {
      const facade = setupTestBed();
      await facade.ready;
      await facade.submitLoginWithX();

      sessionMock.sendMessage.mockRejectedValueOnce(
        new LoungeClientApiError(0, 'Network request failed'),
      );
      sessionMock.listMessages.mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 20, totalItems: 0, hasMore: false, nextCursor: null },
      });

      const sendPromise = facade.sendMessage('Lost before reaching server');
      await jest.advanceTimersByTimeAsync(10_000);
      await sendPromise;

      expect(facade.composerDraft()).toBe('Lost before reaching server');
      expect(facade.messages()).toEqual([]);
      expect(facade.errorMessage()).toBeTruthy();

      // Resume sync after cooldown picks up newly persisted server turns silently
      sessionMock.listMessages.mockResolvedValueOnce({
        data: [
          {
            id: 'u_resume_1',
            sessionId: 'uid_fac_1',
            uid: 'uid_fac_1',
            role: 'USER',
            content: 'From another wake',
            emotion: 'NEUTRAL',
            createdAt: '2026-12-08T10:10:00.000Z',
          },
        ],
        meta: { page: 1, limit: 20, totalItems: 1, hasMore: false, nextCursor: null },
      });
      await facade.syncLatestChatOnResume(Date.now() + 5_000);
      expect(facade.messages().map((m) => m.id)).toEqual(['u_resume_1']);
      expect(facade.messagesTotalItems()).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
