import type { Provider } from '@angular/core';
import type {
  LoungeAccountSummaryDto,
  LoungeAuthSessionDto,
  LoungeBillingCatalogDto,
  LoungeBillingOrderItemDto,
  LoungeBillingOrdersResponseDto,
  LoungeBillingReceiptResponseDto,
  LoungeCreateCheckoutRequestDto,
  LoungeCreateCheckoutResponseDto,
  LoungeCreatePortalRequestDto,
  LoungeCreatePortalResponseDto,
  LoungeDeleteAccountRequestDto,
  LoungeEuWithdrawalRequestDto,
  LoungeEuWithdrawalResponseDto,
  LoungeGalleryItem,
  LoungeGalleryListResponseDto,
  LoungeLanguage,
  LoungeLoginRequestDto,
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungePaginationQueryDto,
  LoungeResumeSubscriptionResponseDto,
  LoungeRuntimeConfigDto,
  LoungeSendMessageRequestDto,
  LoungeSendMessageResponseDto,
  LoungeSession,
  LoungeSignUpRequestDto,
  LoungeSubscription,
  LoungeSubscriptionDetailResponseDto,
  LoungeUpdateDisclaimerConsentRequestDto,
  LoungeUpdatePreferencesRequestDto,
  LoungeUser,
  LoungeVerifyCheckoutRequestDto,
  LoungeVerifyCheckoutResponseDto,
} from '@rebecca/types';
import { LoungeClientApiError } from '../core/errors/lounge-client.errors';
import { LoungeAccountPort } from '../core/ports/lounge-account.port';
import { LoungeAttachmentPort } from '../core/ports/lounge-attachment.port';
import { LoungeAuthPort } from '../core/ports/lounge-auth.port';
import { LoungeBillingPort } from '../core/ports/lounge-billing.port';
import { LoungeConfigPort } from '../core/ports/lounge-config.port';
import { LoungeGalleryPort } from '../core/ports/lounge-gallery.port';
import { LoungeSessionPort } from '../core/ports/lounge-session.port';
import {
  SYNTHETIC_NOW_ISO,
  createSyntheticCatalog,
  createSyntheticGalleryItem,
  createSyntheticMessage,
  createSyntheticOrder,
  createSyntheticRuntimeConfig,
  createSyntheticSession,
  createSyntheticSubscription,
  createSyntheticUser,
} from './lounge-test-builders.helpers';

/**
 * In-memory fake implementing all Private Lounge BFF ports for component and integration specs
 * without hitting HTTP or Firebase SDK boundaries.
 */
export class InMemoryLoungeBffFake
  implements
    LoungeConfigPort,
    LoungeAuthPort,
    LoungeAccountPort,
    LoungeBillingPort,
    LoungeSessionPort,
    LoungeGalleryPort,
    LoungeAttachmentPort
{
  public runtimeConfig: LoungeRuntimeConfigDto = createSyntheticRuntimeConfig({
    firebase: undefined,
    xOAuth2ClientId: undefined,
    xOAuth2AuthorizeEndpoint: undefined,
  });
  public user: LoungeUser = createSyntheticUser();
  public currentSessionUser: LoungeUser | null = null;
  public subscription: LoungeSubscription = createSyntheticSubscription({
    dailyTurnQuota: 10,
    dailyRemainingTurns: 5,
    remainingChatTurns: 5,
  });
  public session: LoungeSession = createSyntheticSession({ currentEmotion: 'SURPRISED' });
  public messages: LoungeMessage[] = [
    createSyntheticMessage({
      id: 'msg_init_u',
      role: 'USER',
      content: 'こんにちは',
      emotion: 'NEUTRAL',
      createdAt: '2026-11-22T12:01:00.000Z',
    }),
    createSyntheticMessage({
      id: 'msg_init_a',
      role: 'ASSISTANT',
      content: 'おっ、来たじゃん！',
      emotion: 'SURPRISED',
      imageAssetId: 'bot_img_01',
      imageUrl: 'assets/gallery_morning.webp',
      createdAt: '2026-11-22T12:02:00.000Z',
    }),
  ];
  public galleryItems: LoungeGalleryItem[] = [
    createSyntheticGalleryItem(),
    createSyntheticGalleryItem({
      id: 'uid_test_001_bot_img_02',
      assetId: 'bot_img_02',
      imageUrl: '',
      unlocked: false,
      unlockedAt: undefined,
      sourceSessionId: undefined,
    }),
  ];
  public catalog: LoungeBillingCatalogDto = createSyntheticCatalog();
  public allOrders: LoungeBillingOrderItemDto[] = [
    createSyntheticOrder(),
    createSyntheticOrder({
      chargeId: 'ch_ord_002',
      productId: 'CHARGE_TICKET_100',
      status: 'PARTIAL_REFUNDED',
      amountMinor: 350,
      refundedAmountMinor: 100,
      currency: 'USD',
      createdAt: '2026-11-23T01:00:00.000Z',
      remainingTurns: 80,
      initialTurns: 100,
      expiresAt: '2027-05-22T01:00:00.000Z',
    }),
  ];

  public phase2EuWithdrawalEligible = false;
  public autoRefundOnVerify = false;
  public nextCheckoutUrl = 'https://checkout.stripe.com/c/pay/cs_test_ok';
  public nextPortalUrl = 'https://billing.stripe.com/p/session/bps_ok';
  public nextReceiptUrl = 'https://pay.stripe.com/receipts/ch_ord_001';
  public shouldFailConfig = false;
  public shouldFailGetCurrentSession = false;
  public shouldFailLogin = false;
  public shouldFailSignUp = false;
  public shouldFailPreferences = false;
  public shouldFailReconsent = false;
  public shouldFailDelete = false;
  public shouldFailDeleteWith502 = false;
  public shouldFailSend = false;
  public shouldFailDeleteMessage = false;
  public shouldFailLogout = false;
  public shouldFailListMessages = false;
  public shouldFailListGallery = false;
  public shouldFailReceipt = false;
  public shouldFailResumeAlreadyCanceled = false;
  public simulatedMidSessionRequiredVersion?: number;

  public deleteRequests: LoungeDeleteAccountRequestDto[] = [];
  public recordedCheckoutRequests: LoungeCreateCheckoutRequestDto[] = [];
  public recordedPortalFlows: string[] = [];
  public resumeSubscriptionCalls = 0;
  public lastRequestedLanguage?: LoungeLanguage;
  public lastRequestedTimezone?: string;

  /** @inheritdoc */
  public async getRuntimeConfig(): Promise<LoungeRuntimeConfigDto> {
    if (this.shouldFailConfig) {
      throw new Error('Config unreachable');
    }
    return this.runtimeConfig;
  }

  /** @inheritdoc */
  public async getCurrentSession(): Promise<LoungeAuthSessionDto | null> {
    if (this.shouldFailGetCurrentSession) {
      throw new Error('Session endpoint unavailable');
    }
    if (!this.currentSessionUser) {
      return null;
    }
    return {
      user: this.currentSessionUser,
      appVersion: this.runtimeConfig.appVersion,
      issuedAt: this.currentSessionUser.lastLoginAt,
    };
  }

  /** @inheritdoc */
  public async startXOAuth2Authorize(): Promise<{ authorizeUrl: string }> {
    return { authorizeUrl: 'https://x.com/i/oauth2/authorize?state=synthetic' };
  }

  /** @inheritdoc */
  public async exchangeXOAuth2Code(): Promise<{ customToken: string }> {
    return { customToken: 'synthetic-custom-token' };
  }

  /** @inheritdoc */
  public async loginWithX(_req: LoungeLoginRequestDto): Promise<LoungeAuthSessionDto> {
    if (this.shouldFailLogin) {
      throw new Error('X login rejected');
    }
    this.currentSessionUser = this.user;
    return {
      user: this.user,
      appVersion: this.runtimeConfig.appVersion,
      issuedAt: SYNTHETIC_NOW_ISO,
    };
  }

  /** @inheritdoc */
  public async signUpWithX(req: LoungeSignUpRequestDto): Promise<LoungeAuthSessionDto> {
    if (this.shouldFailSignUp) {
      throw new Error('Sign-up rejected by server');
    }
    this.user = createSyntheticUser({
      language: req.language ?? this.user.language,
      timezone: req.timezone ?? this.user.timezone,
      onboardingCompleted: false,
      disclaimerConsent: { ...this.user.disclaimerConsent, disclaimerVersion: 1 },
    });
    this.currentSessionUser = this.user;
    return {
      user: this.user,
      appVersion: this.runtimeConfig.appVersion,
      issuedAt: SYNTHETIC_NOW_ISO,
    };
  }

  /** @inheritdoc */
  public async logout(): Promise<void> {
    if (this.shouldFailLogout) {
      throw new Error('Logout endpoint unavailable');
    }
    this.currentSessionUser = null;
  }

  /** @inheritdoc */
  public async getAccountSummary(): Promise<LoungeAccountSummaryDto> {
    return {
      user: this.currentSessionUser ?? this.user,
      subscription: this.subscription,
      persona: this.runtimeConfig.persona,
      unlockedGalleryCount: this.galleryItems.filter((item) => item.unlocked).length,
      totalGalleryCount: this.galleryItems.length,
      appVersion: this.runtimeConfig.appVersion,
    };
  }

  /** @inheritdoc */
  public async updatePreferences(req: LoungeUpdatePreferencesRequestDto): Promise<LoungeUser> {
    if (this.shouldFailPreferences) {
      throw new Error('Failed to persist preferences');
    }
    if (req.language !== undefined) {
      this.lastRequestedLanguage = req.language;
    }
    if (req.timezone !== undefined) {
      this.lastRequestedTimezone = req.timezone;
    }
    this.user = {
      ...this.user,
      ...(req.language !== undefined ? { language: req.language } : {}),
      ...(req.timezone !== undefined ? { timezone: req.timezone } : {}),
      ...(req.completeOnboarding !== undefined
        ? { onboardingCompleted: req.completeOnboarding }
        : {}),
    };
    this.currentSessionUser = this.user;
    return this.user;
  }

  /** @inheritdoc */
  public async updateDisclaimerConsent(
    req: LoungeUpdateDisclaimerConsentRequestDto,
  ): Promise<LoungeUser> {
    if (this.shouldFailReconsent) {
      throw new Error('Consent update temporarily unavailable');
    }
    this.user = { ...this.user, disclaimerConsent: req.disclaimerConsent };
    this.currentSessionUser = this.user;
    return this.user;
  }

  /** @inheritdoc */
  public async deleteAccount(req: LoungeDeleteAccountRequestDto): Promise<void> {
    if (this.shouldFailDeleteWith502) {
      throw new LoungeClientApiError(502, 'Internal server error', 'STRIPE_CANCELLATION_FAILED');
    }
    if (this.shouldFailDelete) {
      throw new Error('Account deletion temporarily unavailable');
    }
    this.deleteRequests.push(req);
  }

  /** @inheritdoc */
  public async getSession(): Promise<LoungeSession> {
    return this.session;
  }

  /** @inheritdoc */
  public async listMessages(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeMessageListResponseDto> {
    if (this.shouldFailListMessages) {
      throw new Error('Failed to load conversation history');
    }
    const rawLimit = query?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
        : 20;
    const totalItems = this.messages.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    if (query?.cursor) {
      const cursorIndex = this.messages.findIndex((msg) => msg.id === query.cursor);
      if (cursorIndex <= 0) {
        return {
          data: [],
          meta: {
            currentPage: totalPages,
            limit,
            totalItems,
            totalPages,
            nextCursor: null,
            hasMore: false,
          },
        };
      }
      const startIdx = Math.max(0, cursorIndex - limit);
      const data = this.messages.slice(startIdx, cursorIndex);
      const hasMore = startIdx > 0;
      const nextCursor = hasMore && data.length > 0 ? data[0].id : null;
      const page =
        totalItems === 0 ? 1 : Math.min(totalPages, Math.ceil((totalItems - startIdx) / limit));
      return {
        data,
        meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
      };
    }

    const rawPage = query?.page;
    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.trunc(rawPage))
        : 1;
    const endIdx = Math.max(0, totalItems - (page - 1) * limit);
    const startIdx = Math.max(0, endIdx - limit);
    const data = this.messages.slice(startIdx, endIdx);
    const hasMore = startIdx > 0;
    const nextCursor = hasMore && data.length > 0 ? data[0].id : null;
    return {
      data,
      meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
    };
  }

  /** @inheritdoc */
  public async sendMessage(req: LoungeSendMessageRequestDto): Promise<LoungeSendMessageResponseDto> {
    if (
      this.simulatedMidSessionRequiredVersion !== undefined &&
      this.user.disclaimerConsent.disclaimerVersion < this.simulatedMidSessionRequiredVersion
    ) {
      throw {
        code: 'DISCLAIMER_RECONSENT_REQUIRED',
        requiredDisclaimerVersion: this.simulatedMidSessionRequiredVersion,
        acceptedDisclaimerVersion: this.user.disclaimerConsent.disclaimerVersion,
      };
    }
    if (this.shouldFailSend) {
      throw new Error('Upstream AI service temporary error');
    }
    const unlockedGalleryItem = createSyntheticGalleryItem({
      id: 'uid_test_001_bot_img_02',
      assetId: 'bot_img_02',
      imageUrl: 'assets/IMG_8649.JPG',
      unlocked: true,
      unlockedAt: '2026-11-22T12:10:00.000Z',
      sourceSessionId: this.session.id,
    });
    const alreadyUnlocked = this.galleryItems.some(
      (item) => item.id === unlockedGalleryItem.id && item.unlocked,
    );
    if (!alreadyUnlocked) {
      this.galleryItems = this.galleryItems.some((item) => item.id === unlockedGalleryItem.id)
        ? this.galleryItems.map((item) =>
            item.id === unlockedGalleryItem.id ? unlockedGalleryItem : item,
          )
        : [...this.galleryItems, unlockedGalleryItem];
    }
    const unlockedCount = this.galleryItems.filter((item) => item.unlocked).length;
    const nextTurns = Math.max(0, this.subscription.remainingChatTurns - 1);
    this.subscription = {
      ...this.subscription,
      dailyRemainingTurns: Math.max(0, this.subscription.dailyRemainingTurns - 1),
      remainingChatTurns: nextTurns,
    };
    return {
      session: {
        ...this.session,
        currentEmotion: 'EXCITED',
        messageCount: this.messages.length + 2,
      },
      userMessage: createSyntheticMessage({
        id: 'msg_new_u',
        sessionId: this.session.id,
        role: 'USER',
        content: req.content,
        emotion: 'NEUTRAL',
        createdAt: '2026-11-22T12:10:00.000Z',
      }),
      assistantMessage: createSyntheticMessage({
        id: 'msg_new_a',
        sessionId: this.session.id,
        role: 'ASSISTANT',
        content: '新しいイラスト見つけたよ！',
        emotion: 'EXCITED',
        imageAssetId: 'bot_img_02',
        imageUrl: 'assets/IMG_8649.JPG',
        createdAt: '2026-11-22T12:10:01.000Z',
      }),
      remainingChatTurns: nextTurns,
      ...(!alreadyUnlocked
        ? { unlockedGalleryItem, galleryUnlockedCount: unlockedCount }
        : {}),
    };
  }

  /** @inheritdoc */
  public async deleteMessage(messageId: string): Promise<LoungeMessage> {
    if (this.shouldFailDeleteMessage) {
      throw new LoungeClientApiError(500, 'Delete failed', 'INTERNAL_ERROR');
    }
    const existing = this.messages.find((msg) => msg.id === messageId);
    if (!existing) {
      throw new LoungeClientApiError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
    }
    if (existing.role !== 'USER') {
      throw new LoungeClientApiError(
        403,
        'Only user messages can be deleted',
        'MESSAGE_DELETE_FORBIDDEN',
      );
    }
    const tombstone: LoungeMessage = {
      id: existing.id,
      sessionId: existing.sessionId,
      uid: existing.uid,
      role: 'USER',
      content: '',
      emotion: 'NEUTRAL',
      deletedAt: existing.deletedAt ?? SYNTHETIC_NOW_ISO,
      createdAt: existing.createdAt,
    };
    this.messages = this.messages.map((msg) => (msg.id === messageId ? tombstone : msg));
    return tombstone;
  }

  /** @inheritdoc */
  public async listGallery(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeGalleryListResponseDto> {
    if (this.shouldFailListGallery) {
      throw new Error('Failed to load gallery collection');
    }
    const rawLimit = query?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
        : 12;
    const totalItems = this.galleryItems.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const unlockedCount = this.galleryItems.filter((item) => item.unlocked).length;
    const rawPage = query?.page;
    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.trunc(rawPage))
        : 1;
    const startIdx = (page - 1) * limit;
    const endIdx = Math.min(totalItems, startIdx + limit);
    const data = startIdx < totalItems ? this.galleryItems.slice(startIdx, endIdx) : [];
    const hasMore = endIdx < totalItems;
    const nextCursor = hasMore && data.length > 0 ? data[data.length - 1].id : null;
    return {
      data,
      meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
      summary: { unlockedCount, totalCount: totalItems },
    };
  }

  /** @inheritdoc */
  public async fetchGalleryImageBlob(): Promise<Blob> {
    return new Blob(['webp'], { type: 'image/webp' });
  }

  /** @inheritdoc */
  public async fetchAttachmentBlob(): Promise<Blob> {
    return new Blob(['webp'], { type: 'image/webp' });
  }

  /** @inheritdoc */
  public async getCatalog(): Promise<LoungeBillingCatalogDto> {
    return this.catalog;
  }

  /** @inheritdoc */
  public async createCheckout(
    request: LoungeCreateCheckoutRequestDto,
  ): Promise<LoungeCreateCheckoutResponseDto> {
    this.recordedCheckoutRequests.push(request);
    return {
      checkoutUrl: this.nextCheckoutUrl,
      sessionIdMasked: 'cs_tes...t_ok',
    };
  }

  /** @inheritdoc */
  public async reconcileCheckoutSession(
    _request: LoungeVerifyCheckoutRequestDto,
  ): Promise<LoungeVerifyCheckoutResponseDto> {
    this.subscription = {
      ...this.subscription,
      purchasedRemainingTurns: 200,
      remainingChatTurns: 280,
      trialTicketUsed: true,
    };
    return {
      subscription: this.subscription,
      verified: true,
      ...(this.autoRefundOnVerify ? { autoRefundedConflict: true } : {}),
    };
  }

  /** @inheritdoc */
  public async createPortal(
    request: LoungeCreatePortalRequestDto,
  ): Promise<LoungeCreatePortalResponseDto> {
    this.recordedPortalFlows.push(request.flow);
    return { portalUrl: this.nextPortalUrl };
  }

  /** @inheritdoc */
  public async getSubscriptionDetail(options?: {
    readonly portalReturn?: boolean;
  }): Promise<LoungeSubscriptionDetailResponseDto> {
    if (options?.portalReturn) {
      this.subscription = {
        ...this.subscription,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      };
    }
    return {
      subscription: this.subscription,
      quotaBreakdown: {
        dailyTurnQuota: this.subscription.dailyTurnQuota,
        dailyRemainingTurns: this.subscription.dailyRemainingTurns,
        purchasedRemainingTurns: this.subscription.purchasedRemainingTurns,
        remainingChatTurns: this.subscription.remainingChatTurns,
        activeLots: [
          {
            id: 'cs_lot_001',
            uid: this.user.uid,
            productId: 'CHARGE_TICKET_100',
            isPaid: true,
            initialTurns: 100,
            remainingTurns: 80,
            currency: 'JPY',
            unitAmount: 500,
            status: 'ACTIVE',
            purchasedAt: '2026-11-20T00:00:00.000Z',
            expiresAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        nextDailyResetAt: this.subscription.nextDailyResetAt,
        consumptionOrder: ['DAILY', 'LOT_FIFO'],
        phase2EuWithdrawalEligible: this.phase2EuWithdrawalEligible,
      },
      expiringSoonWarning: {
        hoursRemaining: 168,
        expiringTurns: 80,
        expiresAt: '2026-12-01T00:00:00.000Z',
      },
    };
  }

  /** @inheritdoc */
  public async resumeSubscription(): Promise<LoungeResumeSubscriptionResponseDto> {
    this.resumeSubscriptionCalls += 1;
    if (this.shouldFailResumeAlreadyCanceled) {
      this.subscription = {
        ...this.subscription,
        tier: 'FREE',
        status: 'CANCELED',
        cancelAtPeriodEnd: false,
      };
      this.catalog = {
        ...this.catalog,
        subscriptionStatus: 'CANCELED',
        products: this.catalog.products.map((p) =>
          p.productId === 'STANDARD_MONTHLY'
            ? { ...p, eligible: true, ineligibleReason: undefined }
            : p,
        ),
      };
      throw new LoungeClientApiError(
        409,
        'Subscription has already ended',
        'SUBSCRIPTION_ALREADY_CANCELED',
      );
    }
    const wasCanceling =
      this.subscription.status === 'CANCELING' || this.subscription.cancelAtPeriodEnd;
    this.subscription = {
      ...this.subscription,
      tier: 'STANDARD',
      status: 'ACTIVE',
      cancelAtPeriodEnd: false,
    };
    this.catalog = {
      ...this.catalog,
      subscriptionStatus: 'ACTIVE',
    };
    return {
      subscription: this.subscription,
      resumed: wasCanceling,
    };
  }

  /** @inheritdoc */
  public async withdrawEu(
    _request: LoungeEuWithdrawalRequestDto,
  ): Promise<LoungeEuWithdrawalResponseDto> {
    this.subscription = {
      ...this.subscription,
      tier: 'FREE',
      status: 'CANCELED',
      dailyTurnQuota: 5,
      dailyRemainingTurns: 5,
      remainingChatTurns: 105,
    };
    return {
      withdrawnAt: '2026-11-24T02:00:00.000Z',
      refundId: 're_mock_1',
      refundedAmountMinor: 1500,
      currency: 'JPY',
      revokedTurns: 20,
      confirmationChannel: 'STRIPE_RECEIPT_AND_IN_APP',
      subscription: this.subscription,
    };
  }

  /** @inheritdoc */
  public async listOrders(query?: {
    readonly limit?: number;
    readonly startingAfter?: string;
  }): Promise<LoungeBillingOrdersResponseDto> {
    if (!query?.startingAfter) {
      return {
        orders: this.allOrders.slice(0, 2),
        nextCursor: this.allOrders.length > 2 ? this.allOrders[1].chargeId : null,
        hasMore: this.allOrders.length > 2,
      };
    }
    const idx = this.allOrders.findIndex((order) => order.chargeId === query.startingAfter);
    const rest = idx >= 0 ? this.allOrders.slice(idx + 1) : [];
    return {
      orders: rest,
      nextCursor: null,
      hasMore: false,
    };
  }

  /** @inheritdoc */
  public async getOrderReceipt(_chargeId: string): Promise<LoungeBillingReceiptResponseDto> {
    if (this.shouldFailReceipt) {
      throw new Error('Receipt retrieval failed');
    }
    return { receiptUrl: this.nextReceiptUrl };
  }
}

/** Returns Angular DI providers wiring all seven Private Lounge ports to the given fake. */
export function provideInMemoryLoungeBff(fake: InMemoryLoungeBffFake): Provider[] {
  return [
    { provide: LoungeConfigPort, useValue: fake },
    { provide: LoungeAuthPort, useValue: fake },
    { provide: LoungeAccountPort, useValue: fake },
    { provide: LoungeBillingPort, useValue: fake },
    { provide: LoungeSessionPort, useValue: fake },
    { provide: LoungeGalleryPort, useValue: fake },
    { provide: LoungeAttachmentPort, useValue: fake },
  ];
}
