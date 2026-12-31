import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  InMemoryLoungeBffFake,
  SYNTHETIC_BRANDING,
  createSyntheticRuntimeConfig,
} from '../../testing/lounge-test-fixtures.helpers';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeShellStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeShellStore;
  let authServiceMock: { configure: jest.Mock };

  beforeEach(() => {
    fakeBff = new InMemoryLoungeBffFake();
    authServiceMock = { configure: jest.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAuthService, useValue: authServiceMock },
      ],
    });
    store = TestBed.inject(LoungeShellStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('loads runtime config, applies branding and title, and configures auth service', async () => {
    fakeBff.runtimeConfig = createSyntheticRuntimeConfig({
      appVersion: 'v2.0.0',
      disclaimerVersion: 3,
      phase2EeaEnabled: true,
      billingEnabled: false,
      newPurchasesPaused: true,
      dailySignupCapReached: true,
      signupsPaused: true,
      contactEmail: 'help@example.com',
    });

    await store.loadRuntimeConfig();

    expect(store.appVersion()).toBe('v2.0.0');
    expect(store.disclaimerVersion()).toBe(3);
    expect(store.phase2EeaEnabled()).toBe(true);
    expect(store.billingEnabled()).toBe(false);
    expect(store.newPurchasesPaused()).toBe(true);
    expect(store.dailySignupCapReached()).toBe(true);
    expect(store.signupsPaused()).toBe(true);
    expect(store.contactEmail()).toBe('help@example.com');
    expect(store.personaBranding().brandName).toBe(SYNTHETIC_BRANDING.brandName);
    expect(document.title).toBe(SYNTHETIC_BRANDING.brandName);
    expect(authServiceMock.configure).toHaveBeenCalledWith(fakeBff.runtimeConfig);
  });

  it('deduplicates concurrent dictionary loads and caches loaded locales', async () => {
    const [d1, d2] = await Promise.all([
      store.ensureLanguageLoaded('de'),
      store.ensureLanguageLoaded('de'),
    ]);
    expect(d1).toBe(d2);
    expect(await store.ensureLanguageLoaded('de')).toBe(d1);
  });

  it('switches persona displayName by locale and toggles sidebar state cleanly', () => {
    store.applyPersonaBranding(SYNTHETIC_BRANDING);
    store.lang.set('ja');
    expect(store.personaDisplayName()).toBe(SYNTHETIC_BRANDING.displayName);
    store.lang.set('en');
    expect(store.personaDisplayName()).toBe(SYNTHETIC_BRANDING.englishName);

    expect(store.isSidebarOpen()).toBe(false);
    store.toggleSidebar();
    expect(store.isSidebarOpen()).toBe(true);
    store.toggleSidebar(false);
    expect(store.isSidebarOpen()).toBe(false);
  });

  it.each([
    ['TRIAL_TICKET_50', 'billingTrialTitle'],
    ['CHARGE_TICKET_100', 'billingChargeTitle'],
    ['STANDARD_MONTHLY', 'billingStandardTitle'],
    ['WELCOME_BONUS_20', 'productWelcomeBonusTitle'],
    ['UNKNOWN', 'productUnknownTitle'],
  ] as const)('resolves product title for %s via key %s', (productId, key) => {
    expect(store.getProductTitle(productId)).toBe(store.t(key));
  });

  it('formats subscription and one-time product prices distinctly', () => {
    expect(store.formatProductPrice({ mode: 'payment', formattedPrice: '¥500' })).toBe('¥500');
    expect(store.formatProductPrice({ mode: 'subscription', formattedPrice: '¥1,500' })).toBe(
      `¥1,500${store.t('billingStandardUnitSuffix')}`,
    );
  });

  it.each([
    ['FREE', 'tierFreeLabel'],
    ['STANDARD', 'tierStandardLabel'],
  ] as const)('maps tier %s to localized label', (tier, key) => {
    expect(store.getTierLabel(tier)).toBe(store.t(key));
  });

  it.each([
    ['ACTIVE', 'subStatusActiveLabel'],
    ['CANCELING', 'subStatusCancelingLabel'],
    ['CANCELED', 'subStatusCanceledLabel'],
    ['PAST_DUE', 'subStatusPastDueLabel'],
    ['NONE', 'subStatusNoneLabel'],
  ] as const)('maps subscription status %s to localized label', (status, key) => {
    expect(store.getSubscriptionStatusLabel(status)).toBe(store.t(key));
  });

  it.each([
    ['GEO_BLOCKED', 'geoBlockedError'],
    ['GEO_UNAVAILABLE', 'geoUnavailableError'],
    ['DISPUTE_BLOCKED', 'billingDisputeBlockedNotice'],
    ['QUOTA_EXHAUSTED', 'quotaExhaustedBanner'],
    ['COMING_SOON', 'errorBillingComingSoon'],
    ['NEW_PURCHASES_PAUSED', 'errorNewPurchasesPaused'],
    ['DAILY_SIGNUP_CAP_REACHED', 'errorDailySignupCapReached'],
    ['TRIAL_ALREADY_USED', 'errorTrialAlreadyUsed'],
    ['SUBSCRIPTION_ALREADY_ACTIVE', 'errorSubscriptionAlreadyActive'],
    ['SUBSCRIPTION_ALREADY_CANCELING', 'errorSubscriptionAlreadyCanceling'],
    ['SUBSCRIPTION_ALREADY_CANCELED', 'errorSubscriptionAlreadyCanceled'],
    ['EU_WITHDRAWAL_UNAVAILABLE', 'errorEuWithdrawalUnavailable'],
    ['STRIPE_CANCELLATION_FAILED', 'deleteModalStripeErrorBanner'],
    ['UNTRUSTED_REDIRECT_URL', 'errorUntrustedRedirectUrl'],
    ['ACCOUNT_NOT_FOUND', 'errorAccountNotFound'],
    ['ATTACHMENT_TOO_LARGE', 'errorAttachmentTooLarge'],
    ['ATTACHMENT_UNSUPPORTED_TYPE', 'errorAttachmentUnsupportedType'],
    ['ATTACHMENT_TOO_MANY_FILES', 'errorAttachmentTooManyFiles'],
    ['ATTACHMENT_CORRUPT', 'errorAttachmentCorrupt'],
    ['ATTACHMENT_DIMENSIONS_EXCEEDED', 'errorAttachmentDimensionsExceeded'],
    ['ATTACHMENT_NOT_FOUND', 'errorAttachmentNotFound'],
    ['TURN_IN_PROGRESS', 'errorTurnInProgress'],
    ['AI_TEMPORARILY_UNAVAILABLE', 'errorAiTemporarilyUnavailable'],
  ] as const)('maps API error code %s without leaking internal message', (code, expectedKey) => {
    const mapped = store.mapUiError(new LoungeClientApiError(400, 'raw secret trace', code));
    expect(mapped).toBe(store.t(expectedKey));
    expect(mapped).not.toContain('raw secret trace');
  });

  it.each([
    [0, 'errorNetwork'],
    [401, 'errorUnauthorized'],
    [403, 'errorForbidden'],
    [409, 'errorAccountConflict'],
    [413, 'errorAttachmentTooLarge'],
    [429, 'errorRateLimited'],
    [503, 'errorAiTemporarilyUnavailable'],
    [500, 'errorGeneric'],
  ] as const)('maps HTTP status %i cleanly without leaking URLs', (status, expectedKey) => {
    const mapped = store.mapUiError(
      new LoungeClientApiError(status, 'https://internal.api/debug'),
      'errorGeneric',
    );
    expect(mapped).toBe(store.t(expectedKey));
    expect(mapped).not.toContain('internal.api');
  });

  it('supports plain code-bearing objects and clears error message via dismissError()', () => {
    expect(store.mapUiError({ code: 'ATTACHMENT_CORRUPT' })).toBe(
      store.t('errorAttachmentCorrupt'),
    );
    store.errorMessage.set('Temporary error');
    store.dismissError();
    expect(store.errorMessage()).toBeNull();
  });
});
