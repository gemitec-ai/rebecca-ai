import type { ComponentFixture } from '@angular/core/testing';
import type {
  LoungeAccountSummaryDto,
  LoungeBillingCatalogDto,
  LoungeBillingOrderItemDto,
  LoungeGalleryItem,
  LoungeMessage,
  LoungePersonaBranding,
  LoungeRuntimeConfigDto,
  LoungeSession,
  LoungeSubscription,
  LoungeUser,
} from '@rebecca/types';

/** Synthetic persona branding fixture decoupled from real assets and runtime lore. */
export const SYNTHETIC_BRANDING: LoungePersonaBranding = {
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
};

/** Default synthetic ISO-8601 timestamp shared across deterministic unit fixtures. */
export const SYNTHETIC_NOW_ISO = '2026-11-24T00:00:00.000Z';

/** Builds a valid synthetic `LoungeUser` with optional field overrides. */
export function createSyntheticUser(overrides: Partial<LoungeUser> = {}): LoungeUser {
  return {
    uid: 'uid_test_001',
    xUserId: '1000000001',
    xHandle: '@example_user',
    displayName: 'Example Member',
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
      scrolledToBottomAt: SYNTHETIC_NOW_ISO,
      consentedAt: SYNTHETIC_NOW_ISO,
    },
    createdAt: SYNTHETIC_NOW_ISO,
    updatedAt: SYNTHETIC_NOW_ISO,
    lastLoginAt: SYNTHETIC_NOW_ISO,
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeSubscription` with optional field overrides. */
export function createSyntheticSubscription(
  overrides: Partial<LoungeSubscription> = {},
): LoungeSubscription {
  return {
    uid: 'uid_test_001',
    tier: 'STANDARD',
    status: 'ACTIVE',
    billingCurrency: 'JPY',
    dailyTurnQuota: 50,
    dailyRemainingTurns: 40,
    purchasedRemainingTurns: 0,
    remainingChatTurns: 40,
    earliestLotExpiresAt: null,
    lastDailyResetAt: SYNTHETIC_NOW_ISO,
    lastQuotaResetTimezone: 'Asia/Tokyo',
    nextDailyResetAt: '2026-11-25T00:00:00.000Z',
    currentPeriodEnd: '2026-12-24T00:00:00.000Z',
    trialTicketUsed: false,
    cancelAtPeriodEnd: false,
    updatedAt: SYNTHETIC_NOW_ISO,
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeSession` with optional field overrides. */
export function createSyntheticSession(overrides: Partial<LoungeSession> = {}): LoungeSession {
  return {
    id: 'uid_test_001',
    uid: 'uid_test_001',
    title: 'Private Lounge',
    messageCount: 2,
    currentEmotion: 'HAPPY',
    publicXMemorySyncedAt: SYNTHETIC_NOW_ISO,
    lastMessagePreview: 'おはよう',
    createdAt: SYNTHETIC_NOW_ISO,
    updatedAt: '2026-11-24T00:05:00.000Z',
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeRuntimeConfigDto` with optional field overrides. */
export function createSyntheticRuntimeConfig(
  overrides: Partial<LoungeRuntimeConfigDto> = {},
): LoungeRuntimeConfigDto {
  return {
    appVersion: '1.46.0',
    disclaimerVersion: 1,
    production: false,
    useEmulators: true,
    phase2EeaEnabled: false,
    billingEnabled: true,
    newPurchasesPaused: false,
    contactEmail: 'support [at mark] example.com',
    legalUrls: {
      tosUrl: 'https://portal.example.com/tos',
      privacyUrl: 'https://portal.example.com/privacy',
      legalUrl: 'https://portal.example.com/legal',
    },
    firebase: {
      apiKey: 'demo-key',
      authDomain: 'localhost',
      projectId: 'demo-project',
      appId: '1:1:web:demo',
    },
    xOAuth2ClientId: 'x_oauth2_client_id_demo',
    xOAuth2AuthorizeEndpoint: 'http://localhost:4300/api/v1/lounge/auth/x/emulator-authorize',
    persona: SYNTHETIC_BRANDING,
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeAccountSummaryDto` with optional field overrides. */
export function createSyntheticAccountSummary(
  overrides: Partial<LoungeAccountSummaryDto> = {},
): LoungeAccountSummaryDto {
  return {
    user: createSyntheticUser(),
    subscription: createSyntheticSubscription(),
    persona: SYNTHETIC_BRANDING,
    unlockedGalleryCount: 1,
    totalGalleryCount: 2,
    appVersion: 'v1.46.0',
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeBillingCatalogDto` with standard catalog products. */
export function createSyntheticCatalog(
  overrides: Partial<LoungeBillingCatalogDto> = {},
): LoungeBillingCatalogDto {
  return {
    currency: 'JPY',
    currencyLocked: true,
    countryCode: 'JP',
    isEeaResident: false,
    phase2EeaEnabled: false,
    newPurchasesPaused: false,
    trialEligible: true,
    subscriptionStatus: 'ACTIVE',
    products: [
      {
        productId: 'TRIAL_TICKET_50',
        mode: 'payment',
        currency: 'JPY',
        unitAmountMinor: 200,
        formattedPrice: '¥200',
        grantedTurns: 100,
        validityDays: 60,
        taxInclusive: true,
        promotionCodesAllowed: false,
        available: true,
        eligible: true,
      },
      {
        productId: 'CHARGE_TICKET_100',
        mode: 'payment',
        currency: 'JPY',
        unitAmountMinor: 500,
        formattedPrice: '¥500',
        grantedTurns: 100,
        validityDays: 60,
        taxInclusive: true,
        promotionCodesAllowed: true,
        available: true,
        eligible: true,
      },
      {
        productId: 'STANDARD_MONTHLY',
        mode: 'subscription',
        currency: 'JPY',
        unitAmountMinor: 1500,
        formattedPrice: '¥1,500',
        grantedTurns: 50,
        validityDays: null,
        taxInclusive: true,
        promotionCodesAllowed: false,
        available: true,
        eligible: false,
        ineligibleReason: 'SUBSCRIPTION_ALREADY_ACTIVE',
      },
    ],
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeMessage` with optional field overrides. */
export function createSyntheticMessage(overrides: Partial<LoungeMessage> = {}): LoungeMessage {
  return {
    id: 'msg_001',
    sessionId: 'uid_test_001',
    uid: 'uid_test_001',
    role: 'ASSISTANT',
    content: 'こんにちは！',
    emotion: 'HAPPY',
    createdAt: SYNTHETIC_NOW_ISO,
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeGalleryItem` with optional field overrides. */
export function createSyntheticGalleryItem(
  overrides: Partial<LoungeGalleryItem> = {},
): LoungeGalleryItem {
  return {
    id: 'uid_test_001_bot_img_01',
    uid: 'uid_test_001',
    assetId: 'bot_img_01',
    imageUrl: 'assets/gallery_morning.webp',
    unlocked: true,
    unlockedAt: SYNTHETIC_NOW_ISO,
    sourceSessionId: 'uid_test_001',
    ...overrides,
  };
}

/** Builds a valid synthetic `LoungeBillingOrderItemDto` with optional field overrides. */
export function createSyntheticOrder(
  overrides: Partial<LoungeBillingOrderItemDto> = {},
): LoungeBillingOrderItemDto {
  return {
    chargeId: 'ch_ord_001',
    productId: 'STANDARD_MONTHLY',
    status: 'COMPLETED',
    amountMinor: 1500,
    refundedAmountMinor: 0,
    currency: 'JPY',
    createdAt: '2026-11-24T01:00:00.000Z',
    receiptAvailable: true,
    ...overrides,
  };
}

/** Queries a required DOM element inside a test fixture, failing fast if absent. */
export function queryRequired<T extends HTMLElement>(
  fixture: ComponentFixture<unknown>,
  selector: string,
): T {
  const el = (fixture.nativeElement as HTMLElement).querySelector(selector) as T | null;
  if (!el) {
    throw new Error(`Expected DOM element matching selector: ${selector}`);
  }
  return el;
}

/** Flushes two microtask ticks for resolved promise chains under Zoneless change detection. */
export function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}
