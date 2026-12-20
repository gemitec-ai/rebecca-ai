import fs from 'node:fs';
import path from 'node:path';
import { Firestore } from '@google-cloud/firestore';
import type { Response } from 'express';
import request from 'supertest';
import { getCollections } from '@rebecca/db';
import { getActivePersona } from '@rebecca/persona';
import type {
  LoungeGalleryItem,
  LoungeGalleryListResponseDto,
  LoungeLanguage,
  LoungeMessage,
  LoungePaginationQueryDto,
  LoungePersonaBranding,
  LoungeRagMemory,
  LoungeSession,
  LoungeSubscription,
  LoungeUserDoc,
} from '@rebecca/types';
import {
  createLoungeApp,
  createProductionLoungeDependencies,
  type LoungeAppDependencies,
} from '../../src/app';
import {
  assertSafeStripeKeyConfiguration,
  loadLoungeRuntimeConfig,
  loadTrialHmacKeyring,
  resolveDisclaimerVersion,
  resolveLoungeAppVersion,
} from '../../src/config/loungeConfig';
import { resolveClientGeo } from '../../src/utils/clientGeo';
import {
  LoungeAuthRepository,
  type CreateLoungeUserWithConsentInput,
  type ILoungeAuthRepository,
} from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthController } from '../../src/features/auth/controllers/loungeAuth.controller';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import {
  LoungeAccountRepository,
  type ILoungeAccountRepository,
} from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAccountUseCase } from '../../src/features/account/usecases/loungeAccount.usecase';
import {
  LoungeGalleryRepository,
  type ILoungeGalleryRepository,
} from '../../src/features/gallery/repositories/loungeGallery.repository';
import {
  BotImageThumbnailMemoryCache,
  InMemoryBotImageBinaryStorageAdapter,
} from '../../src/features/gallery/adapters/gcsBotImageBinaryStorage.adapter';
import { LoungeGalleryUseCase } from '../../src/features/gallery/usecases/loungeGallery.usecase';
import type {
  IBotImageAssetSearchPort,
  ILoungeChatPipelinePort,
  ILoungeEmbeddingPort,
  IPublicXMemoryReadPort,
  LoungeChatPipelineInput,
  MatchedBotImageAsset,
} from '../../src/features/sessions/ports/loungeAi.port';
import {
  LoungeSessionRepository,
  type AppendLoungeMessagePairInput,
  type ILoungeSessionRepository,
} from '../../src/features/sessions/repositories/loungeSession.repository';
import {
  LoungeSessionUseCase,
  sliceRecentMessagesByCharBudget,
} from '../../src/features/sessions/usecases/loungeSession.usecase';
import {
  MAX_LOUNGE_MESSAGE_LENGTH,
  parseAndValidateSendMessageRequest,
} from '../../src/features/sessions/validators/loungeSession.validator';
import type {
  ILoungeAuthVerifierPort,
  LoungeVerifiedIdentity,
} from '../../src/features/auth/ports/loungeAuthVerifier.port';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../src/middleware/loungeAuth';
import {
  assertActiveLoungeUserStatus,
  requireActiveGeoEligibleUser,
  requireActiveLoungeUser,
} from '../../src/domain/loungeAccessPolicy';
import {
  handleLoungeControllerError,
  LoungeAuthError,
  LoungeConflictError,
  LoungeForbiddenError,
  LoungeHttpError,
  LoungeNotFoundError,
  LoungeQuotaExhaustedError,
  LoungeUpstreamUnavailableError,
  extractTraceHeader,
  normalizePaginationLimit,
  normalizePaginationPage,
  normalizePaginationQuery,
  parsePaginationCursor,
} from '../../src/utils/errors';
import { normalizeIanaTimezoneOrDefault } from '../../src/utils/locale';
import { loungeLogger, toSingleLineLog } from '../../src/utils/logger';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-bff-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
      }),
    }),
  }),
}));

function createValidConsent(version = 1) {
  return {
    disclaimerVersion: version,
    agreedToGeminiTrainingUsage: true,
    agreedToZeroPiiProhibition: true,
    agreedToOneWayMemoryIsolation: true,
    agreedToNonEeaEligibility: true,
    scrolledToBottomAt: '2026-11-22T12:00:00.000Z',
    consentedAt: '2026-11-22T12:00:05.000Z',
  };
}

function buildFakeDeps(
  overrides: {
    user?: LoungeUserDoc | null;
    subscription?: LoungeSubscription | null;
    session?: LoungeSession | null;
    matchedImage?: MatchedBotImageAsset | null;
    tokenUid?: string;
    tokenXUserId?: string;
    failImageSearch?: boolean;
    failImageSearchUpstream?: boolean;
    failAppendMessage?: boolean;
    failUnlockGallery?: boolean;
    failIncrementSearch?: boolean;
    usedWebSearch?: boolean;
    globalDailySignupCap?: number;
    globalDailyTurnCap?: number;
    requiredDisclaimerVersion?: number;
    phase2EeaEnabled?: boolean;
    allowDefaultGeoFallback?: boolean;
  } = {},
) {
  let currentUser: LoungeUserDoc | null =
    overrides.user === undefined
      ? {
          uid: 'uid_test_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Test User 001',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'ACTIVE',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          coreProfile: { interests: ['Midnight Coffee', 'Retro Games'] },
          disclaimerConsent: createValidConsent(1),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        }
      : overrides.user;

  let currentSub: LoungeSubscription | null =
    overrides.subscription === undefined
      ? {
          uid: 'uid_test_001',
          tier: 'STANDARD',
          status: 'ACTIVE',
          billingCurrency: 'JPY',
          dailyTurnQuota: 50,
          dailyRemainingTurns: 24,
          purchasedRemainingTurns: 0,
          remainingChatTurns: 24,
          earliestLotExpiresAt: null,
          lastDailyResetAt: '2026-11-22T00:00:00.000Z',
          lastQuotaResetTimezone: 'Asia/Tokyo',
          nextDailyResetAt: '2026-11-23T00:00:00.000Z',
          currentPeriodEnd: '2026-12-22T00:00:00.000Z',
          trialTicketUsed: false,
          cancelAtPeriodEnd: false,
          updatedAt: '2026-11-22T12:00:05.000Z',
        }
      : overrides.subscription;

  let activeSession: LoungeSession | null =
    overrides.session === undefined
      ? {
          id: 'uid_test_001',
          uid: 'uid_test_001',
          title: 'Private Lounge',
          messageCount: 2,
          currentEmotion: 'TEASING',
          publicXMemorySyncedAt: '2026-11-22T12:00:00.000Z',
          lastMessagePreview: 'ようこそラウンジへ',
          createdAt: '2026-11-22T12:00:00.000Z',
          updatedAt: '2026-11-22T12:05:00.000Z',
        }
      : overrides.session;

  let galleryItems: LoungeGalleryItem[] = [
    {
      id: 'uid_test_001_img_01',
      uid: 'uid_test_001',
      assetId: 'img_01',
      imageUrl: 'assets/gallery_morning.webp',
      unlocked: false,
    },
  ];

  let ragMemories: LoungeRagMemory[] = [
    {
      id: 'lmem_001',
      uid: 'uid_test_001',
      sessionId: 'uid_test_001',
      category: 'EPISODE',
      summary: 'Prefers hand-drip dark roast coffee late at night',
      embedding: [0.1, 0.2, 0.3],
      createdAt: '2026-11-22T12:00:00.000Z',
      updatedAt: '2026-11-22T12:02:00.000Z',
    },
  ];

  let lastRequestedLimit: number | undefined;
  let lastPipelineInput: LoungeChatPipelineInput | undefined;
  let cascadeDeletedCount = 0;
  let subscriptionLookupCount = 0;
  let embedCallCount = 0;
  let pipelineCallCount = 0;
  let decrementCallCount = 0;
  let compensateCallCount = 0;
  let publicXReadCount = 0;

  const activePersona = getActivePersona('rebecca');
  const personaBranding: LoungePersonaBranding = {
    displayName: activePersona.metadata.displayName,
    englishName: activePersona.metadata.englishName,
    brandName: activePersona.metadata.lounge.brandName,
    avatarPath: activePersona.metadata.lounge.avatarPath,
    chatIconPath: activePersona.metadata.lounge.chatIconPath,
    emotionAvatarPaths: activePersona.metadata.lounge.emotionAvatarPaths,
  };

  const authVerifier: ILoungeAuthVerifierPort = {
    async verifyBearerToken(idToken: string): Promise<LoungeVerifiedIdentity> {
      if (idToken === 'bad-token') {
        throw new LoungeAuthError(401, 'Signature verification failed');
      }
      return {
        uid: overrides.tokenUid ?? 'uid_test_001',
        xUserId: overrides.tokenXUserId ?? '100001',
        xHandle: '@user_001',
        displayName: 'Test User 001',
        avatarUrl: 'assets/gemitec_icon.svg',
      };
    },
  };

  const authRepository: ILoungeAuthRepository = {
    async findUserByUid(uid: string) {
      return currentUser && currentUser.uid === uid ? currentUser : null;
    },
    async findUserByXUserId(xUserId: string) {
      return currentUser && currentUser.xUserId === xUserId ? currentUser : null;
    },
    async createUserWithConsent(input: CreateLoungeUserWithConsentInput) {
      if (currentUser && (currentUser.uid === input.uid || currentUser.xUserId === input.xUserId)) {
        throw new LoungeConflictError('An account linked to this X account is already registered');
      }
      currentUser = {
        uid: input.uid,
        xUserId: input.xUserId,
        xHandle: input.xHandle,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl,
        status: 'ACTIVE',
        language: input.language ?? 'ja',
        timezone: input.timezone ?? 'Asia/Tokyo',
        onboardingCompleted: input.onboardingCompleted,
        disclaimerConsent: input.disclaimerConsent,
        createdAt: '2026-11-22T12:00:05.000Z',
        updatedAt: '2026-11-22T12:00:05.000Z',
        lastLoginAt: '2026-11-22T12:00:05.000Z',
      };
      return currentUser;
    },
    async recordLoginTimestamp(uid: string, timestampIso: string) {
      if (currentUser && currentUser.uid === uid) {
        currentUser = { ...currentUser, lastLoginAt: timestampIso };
      }
    },
    async updateUserPreferences(
      uid: string,
      language?: LoungeLanguage,
      timezone?: string,
      onboardingCompleted?: boolean,
    ) {
      if (!currentUser || currentUser.uid !== uid) {
        throw new Error('User not found');
      }
      currentUser = {
        ...currentUser,
        language: language ?? currentUser.language,
        timezone: timezone ?? currentUser.timezone,
        onboardingCompleted:
          onboardingCompleted !== undefined
            ? onboardingCompleted
            : currentUser.onboardingCompleted,
        updatedAt: '2026-11-22T12:15:00.000Z',
      };
      currentUser = {
        ...currentUser,
        ...((language !== undefined) ? { language } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        onboardingCompleted:
          onboardingCompleted !== undefined
            ? onboardingCompleted
            : currentUser.onboardingCompleted,
        updatedAt: '2026-11-22T12:15:00.000Z',
      };
      return currentUser;
    },
    async updateUserDisclaimerConsent(uid: string, disclaimerConsent) {
      if (!currentUser || currentUser.uid !== uid) {
        throw new Error('User not found');
      }
      currentUser = {
        ...currentUser,
        disclaimerConsent,
        updatedAt: '2026-11-22T12:20:00.000Z',
      };
      return currentUser;
    },
    async updateUserStatus(uid: string, status) {
      if (currentUser && currentUser.uid === uid) {
        currentUser = { ...currentUser, status };
      }
    },
    async revokeSession() {
      cascadeDeletedCount += 1;
    },
    async deleteUser(uid: string) {
      if (currentUser?.uid === uid) {
        currentUser = null;
        cascadeDeletedCount += 1;
      }
    },
  };

  const accountRepository: ILoungeAccountRepository = {
    async getSubscriptionByUid(uid: string) {
      subscriptionLookupCount += 1;
      return currentSub && currentSub.uid === uid ? currentSub : null;
    },
    async getSubscriptionDocByUid() {
      return null;
    },
    async listActiveCreditLotsByUid() {
      return [];
    },
    async reserveTurnForSession(uid: string, referenceId: string) {
      decrementCallCount += 1;
      if (!currentSub || currentSub.uid !== uid) {
        throw new LoungeNotFoundError(`Lounge subscription for user "${uid}" was not found`);
      }
      if (currentSub.remainingChatTurns <= 0) {
        throw new LoungeQuotaExhaustedError('Chat turn quota has been exhausted', {
          code: 'QUOTA_EXHAUSTED',
          meta: { nextDailyResetAt: currentSub.nextDailyResetAt },
        });
      }
      currentSub = {
        ...currentSub,
        dailyRemainingTurns: Math.max(0, currentSub.dailyRemainingTurns - 1),
        remainingChatTurns: currentSub.remainingChatTurns - 1,
      };
      return {
        uid,
        source: 'DAILY',
        nextDailyResetAt: currentSub.nextDailyResetAt,
        todaysSearchCount: 0,
        referenceId,
        subscription: currentSub,
      };
    },
    async compensateTurnForSession(receipt) {
      compensateCallCount += 1;
      if (!currentSub || currentSub.uid !== receipt.uid) {
        return;
      }
      currentSub = {
        ...currentSub,
        dailyRemainingTurns: currentSub.dailyRemainingTurns + 1,
        remainingChatTurns: currentSub.remainingChatTurns + 1,
      };
    },
    async incrementDailySearchCount() {
      if (overrides.failIncrementSearch) {
        throw new Error('Daily search counter timeout');
      }
      return currentSub;
    },
    async deleteSubscription(uid: string) {
      if (currentSub?.uid === uid) {
        currentSub = null;
        cascadeDeletedCount += 1;
      }
    },
  };

  const galleryRepository: ILoungeGalleryRepository = {
    async listGalleryByUid(
      _uid: string,
      query?: LoungePaginationQueryDto,
    ): Promise<LoungeGalleryListResponseDto> {
      const limit = query?.limit ?? 20;
      const page = query?.page ?? 1;
      lastRequestedLimit = limit;
      const totalItems = galleryItems.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / limit));
      const startIndex = (page - 1) * limit;
      const data = galleryItems.slice(startIndex, startIndex + limit);
      const hasMore = page < totalPages;
      return {
        data,
        meta: {
          totalItems,
          totalPages,
          currentPage: page,
          limit,
          nextCursor: hasMore && data.length > 0 ? data[data.length - 1].id : null,
          hasMore,
        },
        summary: {
          unlockedCount: galleryItems.filter((item) => item.unlocked).length,
          totalCount: totalItems,
        },
      };
    },
    async unlockGalleryItem(uid: string, assetId: string, imageUrl: string, sessionId: string) {
      if (overrides.failUnlockGallery) {
        throw new Error('Gallery unlock transient error');
      }
      const updatedItem: LoungeGalleryItem = {
        id: `${uid}_${assetId}`,
        uid,
        assetId,
        imageUrl,
        unlocked: true,
        unlockedAt: '2026-11-22T12:15:00.000Z',
        sourceSessionId: sessionId,
      };
      galleryItems = [updatedItem];
      return updatedItem;
    },
    async deleteAllUserGalleryItems() {
      galleryItems = [];
      cascadeDeletedCount += 1;
    },
    async findUnlockedGalleryItem(uid: string, assetId: string) {
      return galleryItems.find((item) => item.uid === uid && item.assetId === assetId && item.unlocked) ?? null;
    },
    async findReadyBotImageUrl() {
      return null;
    },
  };

  const sessionRepository: ILoungeSessionRepository = {
    async findSessionByUid(uid: string) {
      return activeSession && activeSession.uid === uid ? activeSession : null;
    },
    async getOrCreateSingletonSession(uid: string, publicXMemorySyncedAt: string) {
      if (!activeSession || activeSession.uid !== uid) {
        activeSession = {
          id: uid,
          uid,
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt,
          lastMessagePreview: '',
          createdAt: publicXMemorySyncedAt,
          updatedAt: publicXMemorySyncedAt,
        };
      }
      return activeSession;
    },
    async listMessages(uid: string, query?: LoungePaginationQueryDto) {
      const limit = query?.limit ?? 20;
      const page = query?.page ?? 1;
      lastRequestedLimit = limit;
      const allItems: LoungeMessage[] = activeSession
        ? [
            {
              id: 'msg_001',
              sessionId: uid,
              uid,
              role: 'ASSISTANT',
              content: '今日もゆっくり話そうね。',
              emotion: 'HAPPY',
              createdAt: '2026-11-22T12:01:00.000Z',
            },
          ]
        : [];
      const totalItems = allItems.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / limit));
      const endIndex = Math.max(0, totalItems - (page - 1) * limit);
      const startIndex = Math.max(0, endIndex - limit);
      const data = allItems.slice(startIndex, endIndex);
      const hasMore = startIndex > 0;
      return {
        data,
        meta: {
          totalItems,
          totalPages,
          currentPage: page,
          limit,
          nextCursor: hasMore && data.length > 0 ? data[0].id : null,
          hasMore,
        },
      };
    },
    async listRecentMessages(uid: string, limit?: number) {
      lastRequestedLimit = limit;
      const max = limit ?? 20;
      const items: LoungeMessage[] = Array.from({ length: 22 }, (_, i) => ({
        id: `msg_${i + 1}`,
        sessionId: uid,
        uid,
        role: (i % 2 === 0 ? 'USER' : 'ASSISTANT') as 'USER' | 'ASSISTANT',
        content: `Turn ${i + 1}`,
        emotion: 'NEUTRAL' as const,
        createdAt: `2026-11-22T12:${String(i).padStart(2, '0')}:00.000Z`,
      }));
      return activeSession ? items.slice(-max) : [];
    },
    async searchPrivateRagMemoriesByVector(): Promise<LoungeRagMemory[]> {
      return ragMemories;
    },
    async appendMessagePair(input: AppendLoungeMessagePairInput) {
      if (overrides.failAppendMessage) {
        throw new Error('Firestore transaction aborted');
      }
      const base = activeSession ?? {
        id: input.uid,
        uid: input.uid,
        title: 'Private Lounge',
        messageCount: 0,
        currentEmotion: 'NEUTRAL' as const,
        publicXMemorySyncedAt: '2026-11-22T12:00:00.000Z',
        lastMessagePreview: '',
        createdAt: '2026-11-22T12:00:00.000Z',
        updatedAt: '2026-11-22T12:00:00.000Z',
      };
      return {
        session: {
          ...base,
          messageCount: base.messageCount + 2,
          currentEmotion: input.assistantEmotion,
          ...(input.publicXMemorySyncedAt
            ? { publicXMemorySyncedAt: input.publicXMemorySyncedAt }
            : {}),
          lastMessagePreview: input.assistantContent,
        },
        userMessage: {
          id: 'msg_user_new',
          sessionId: input.sessionId,
          uid: input.uid,
          role: 'USER',
          content: input.userContent,
          emotion: input.userEmotion,
          createdAt: '2026-11-22T12:10:00.000Z',
        },
        assistantMessage: {
          id: 'msg_assistant_new',
          sessionId: input.sessionId,
          uid: input.uid,
          role: 'ASSISTANT',
          content: input.assistantContent,
          emotion: input.assistantEmotion,
          imageAssetId: input.imageAssetId,
          imageUrl: input.imageUrl,
          tokenUsage: input.assistantTokenUsage,
          createdAt: '2026-11-22T12:10:01.000Z',
        },
      };
    },
    async indexPrivateTurnMemory() {
      // No-op in unit fake
    },
    async deleteAllUserSessionData() {
      activeSession = null;
      ragMemories = [];
      cascadeDeletedCount += 1;
    },
  };

  const embeddingPort: ILoungeEmbeddingPort = {
    async embedQuery() {
      embedCallCount += 1;
      return [0.25, 0.5, 0.75];
    },
  };

  const publicXMemoryPort: IPublicXMemoryReadPort = {
    async readPublicXMemorySnapshot(xUserId: string) {
      publicXReadCount += 1;
      return {
        xUserId,
        userStructuredProfile: { tone: 'friendly regular' },
        userRecentTurns: [
          {
            role: 'user',
            content: 'おはようレベッカ！',
            timestamp: '2026-11-22T08:00:00.000Z',
          },
        ],
        userVectorMemories: ['Discussed neon synth playlists on X'],
        personaLayer1ExtendedPrompt: 'Speaks warmly to longtime supporters',
        personaLayer2TimelineSummary: 'Posted about late-night arcade runs on X',
        personaLayer3RecentPosts: ['今夜のゲームセンター最高だった！'],
        syncedAt: '2026-11-22T12:00:00.000Z',
      };
    },
  };

  const chatPipeline: ILoungeChatPipelinePort = {
    async generateReply(input) {
      pipelineCallCount += 1;
      lastPipelineInput = input;
      let matchedIllustration: MatchedBotImageAsset | undefined;
      if (
        input.findIllustrationCandidates &&
        (overrides.matchedImage ||
          overrides.failImageSearch === true ||
          overrides.failImageSearchUpstream === true)
      ) {
        const found = await input.findIllustrationCandidates('evening coffee lounge');
        matchedIllustration = found[0];
      }
      return {
        thought: '嬉しい報告を聞いたときの反応を考え中',
        replyText: 'えっ、ほんと！？それすごく嬉しいじゃん！',
        emotion: 'SURPRISED',
        ...(matchedIllustration ? { matchedIllustration } : {}),
        tokenUsage: { promptTokens: 210, candidatesTokens: 48, totalTokens: 258 },
        usedWebSearch: Boolean(overrides.usedWebSearch),
      };
    },
  };

  const botImageSearchPort: IBotImageAssetSearchPort = {
    async findCandidateImages() {
      if (overrides.failImageSearchUpstream) {
        throw new LoungeUpstreamUnavailableError('Vector rate limited', 429);
      }
      if (overrides.failImageSearch) {
        throw new Error('Vector image search temporarily unavailable');
      }
      if (overrides.matchedImage) {
        return [overrides.matchedImage];
      }
      return [];
    },
  };

  const stripeWithdrawalCleanup = {
    async cancelAndDeleteCustomer() {
      // No-op in unit fake
    },
  };

  const requiredDisclaimerVersion = overrides.requiredDisclaimerVersion ?? 1;
  const phase2EeaEnabled = overrides.phase2EeaEnabled ?? false;
  const allowDefaultGeoFallback = overrides.allowDefaultGeoFallback ?? true;
  const geoPolicy = { phase2EeaEnabled, allowDefaultGeoFallback };

  const deps: LoungeAppDependencies = {
    authVerifier,
    authUseCase: new LoungeAuthUseCase(
      authRepository,
      authVerifier,
      'v1.45.2',
      requiredDisclaimerVersion,
      overrides.globalDailySignupCap ?? 2000,
      geoPolicy,
    ),
    accountUseCase: new LoungeAccountUseCase(
      authRepository,
      accountRepository,
      galleryRepository,
      sessionRepository,
      'v1.45.2',
      stripeWithdrawalCleanup,
      personaBranding,
      requiredDisclaimerVersion,
      phase2EeaEnabled,
      geoPolicy,
    ),
    sessionUseCase: new LoungeSessionUseCase(
      sessionRepository,
      authRepository,
      accountRepository,
      galleryRepository,
      embeddingPort,
      publicXMemoryPort,
      chatPipeline,
      botImageSearchPort,
      requiredDisclaimerVersion,
      overrides.globalDailyTurnCap ?? 50000,
      geoPolicy,
    ),
    galleryUseCase: new LoungeGalleryUseCase(
      galleryRepository,
      authRepository,
      geoPolicy,
      new InMemoryBotImageBinaryStorageAdapter(),
      new BotImageThumbnailMemoryCache(),
      { allowAnyBucketForLocalEmulator: true },
    ),
    allowedOrigins: ['http://localhost:4300'],
    appVersion: 'v1.45.2',
    disclaimerVersion: requiredDisclaimerVersion,
    personaBranding,
    legalUrls: {
      tosUrl: `${activePersona.metadata.lounge.portalOrigin}/tos`,
      privacyUrl: `${activePersona.metadata.lounge.portalOrigin}/privacy`,
      legalUrl: `${activePersona.metadata.lounge.portalOrigin}/legal`,
    },
    defaultGeoCountryCode: 'JP',
    trustedGeoHeader: 'x-client-country',
    phase2EeaEnabled,
    allowDefaultGeoFallback,
  };

  return {
    deps,
    getUser: () => currentUser,
    getSubscription: () => currentSub,
    getCascadeDeletedCount: () => cascadeDeletedCount,
    getLastLimit: () => lastRequestedLimit,
    getLastPipelineInput: () => lastPipelineInput,
    getDownstreamCallCounts: () => ({
      subscriptionLookupCount,
      embedCallCount,
      pipelineCallCount,
      decrementCallCount,
      compensateCallCount,
      publicXReadCount,
    }),
  };
}

describe('Rebecca Private Lounge BFF Architecture', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves health & runtime config backed by @rebecca/persona with 7 emotion avatars and rejects untrusted CORS', async () => {
    const { deps } = buildFakeDeps();
    const app = createLoungeApp(deps);

    const healthRes = await request(app)
      .get('/api/v1/lounge/health')
      .set('Origin', 'http://localhost:4300');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('http://localhost:4300');

    const configRes = await request(app).get('/api/v1/lounge/config');
    expect(configRes.status).toBe(200);
    expect(configRes.body.persona.englishName).toBe('Rebecca');
    expect(configRes.body.persona.chatIconPath).toBe('assets/avatars/persona_icon.png');
    expect(configRes.body.persona.emotionAvatarPaths.SURPRISED).toBe(
      'assets/avatars/persona_surprised.png',
    );

    const untrustedCorsRes = await request(app)
      .get('/api/v1/lounge/health')
      .set('Origin', 'https://untrusted.example.com');
    expect(untrustedCorsRes.status).toBe(200);
    expect(untrustedCorsRes.headers['access-control-allow-origin']).toBeUndefined();

    const malformedJsonRes = await request(app)
      .post('/api/v1/lounge/auth/login')
      .set('Content-Type', 'application/json')
      .send('{ invalid json');
    expect(malformedJsonRes.status).toBe(400);
  });

  it('enforces Bearer token auth, propagates LoungeHttpError from verifier, and scopes NO_AUTH bypass strictly to non-prod', async () => {
    const { deps } = buildFakeDeps();
    const prodApp = createLoungeApp({ ...deps, noAuth: true, nodeEnv: 'production' });
    const unauthProd = await request(prodApp).get('/api/v1/lounge/account');
    expect(unauthProd.status).toBe(401);
    expect(unauthProd.body.error).toBe('Missing or malformed Bearer authorization header');

    const stagingNoEmulator = createLoungeApp({ ...deps, noAuth: true, nodeEnv: 'staging' });
    const unauthStaging = await request(stagingNoEmulator).get('/api/v1/lounge/account');
    expect(unauthStaging.status).toBe(401);

    const stagingWithEmulatorHost = createLoungeApp({
      ...deps,
      noAuth: true,
      nodeEnv: 'staging',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const unauthStagingEmu = await request(stagingWithEmulatorHost).get('/api/v1/lounge/account');
    expect(unauthStagingEmu.status).toBe(401);

    const malformedRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Basic abc');
    expect(malformedRes.status).toBe(401);

    const emptyTokenRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer   ');
    expect(emptyTokenRes.status).toBe(401);

    const badTokenRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer bad-token');
    expect(badTokenRes.status).toBe(401);

    const httpErrorApp = createLoungeApp({
      ...deps,
      nodeEnv: 'production',
      authVerifier: {
        async verifyBearerToken() {
          throw new LoungeHttpError(503, 'Identity provider temporarily unavailable');
        },
      },
    });
    const propagatedHttpErrRes = await request(httpErrorApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(propagatedHttpErrRes.status).toBe(503);

    // Unexpected verifier failures propagate as 500 Internal server error (never masked as 401)
    const unhandledAuthApp = createLoungeApp({
      ...deps,
      nodeEnv: 'production',
      authVerifier: {
        async verifyBearerToken() {
          throw new Error('Unexpected IAM network timeout');
        },
      },
    });
    const unhandledAuthRes = await request(unhandledAuthApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(unhandledAuthRes.status).toBe(500);

    // NO_AUTH in development with missing lounge_dev_user returns specific missing-profile 401
    const devMissingDeps = buildFakeDeps();
    const devMissingApp = createLoungeApp({
      ...devMissingDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const devMissingRes = await request(devMissingApp).get('/api/v1/lounge/account');
    expect(devMissingRes.status).toBe(401);
    expect(devMissingRes.body.error).toBe('Private Lounge user profile not found');

    // Cloud Run blocks NO_AUTH even if nodeEnv is non-production and authEmulatorHost is set
    const cloudRunBypassBlockedApp = createLoungeApp({
      ...devMissingDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      isCloudRun: true,
      authEmulatorHost: '127.0.0.1:9099',
    });
    expect((await request(cloudRunBypassBlockedApp).get('/api/v1/lounge/account')).status).toBe(401);
    expect((await request(cloudRunBypassBlockedApp).get('/api/v1/lounge/account')).body.error).toBe(
      'Missing or malformed Bearer authorization header',
    );

    // NO_AUTH in development with existing lounge_dev_user succeeds with synthetic identity
    const devUserDeps = buildFakeDeps({
      user: {
        uid: 'lounge_dev_user',
        xUserId: 'dev_x_001',
        xHandle: '@dev_lounge',
        displayName: 'Dev Lounge',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        disclaimerConsent: createValidConsent(),
        createdAt: '2026-11-22T12:00:00.000Z',
        updatedAt: '2026-11-22T12:00:00.000Z',
        lastLoginAt: '2026-11-22T12:00:00.000Z',
      },
      subscription: {
        uid: 'lounge_dev_user',
        tier: 'FREE',
        status: 'ACTIVE',
        dailyTurnQuota: 10,
        dailyRemainingTurns: 10,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 10,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-22T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-23T00:00:00.000Z',
        currentPeriodEnd: '2026-12-22T00:00:00.000Z',
        trialTicketUsed: false,
        cancelAtPeriodEnd: false,
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    });
    const devBypassApp = createLoungeApp({
      ...devUserDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const devSuccessRes = await request(devBypassApp).get('/api/v1/lounge/account');
    expect(devSuccessRes.status).toBe(200);
    expect(devSuccessRes.body.user.uid).toBe('lounge_dev_user');
  });

  it('enforces 1:1 X account registration (409 conflict), strict ISO timestamps, and login/logout', async () => {
    const { deps } = buildFakeDeps({ user: null });
    const app = createLoungeApp(deps);

    expect((await request(app).post('/api/v1/lounge/auth/signup').send({})).status).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: {
            ...createValidConsent(),
            scrolledToBottomAt: '2026',
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: {
            ...createValidConsent(),
            scrolledToBottomAt: '2026-11-22T12:10:00.000Z',
            consentedAt: '2026-11-22T12:00:00.000Z',
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          language: 'zz-INVALID',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          timezone: 'Invalid/Zone_999',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);

    const signUpRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'valid-token',
      xOAuthCode: 'oauth-code-123',
      language: 'pt',
      timezone: 'America/Sao_Paulo',
      disclaimerConsent: createValidConsent(),
    });
    expect(signUpRes.status).toBe(201);
    expect(signUpRes.body.user.language).toBe('pt');
    expect(signUpRes.body.user.timezone).toBe('America/Sao_Paulo');
    expect(signUpRes.body.user.onboardingCompleted).toBe(false);
    expect(signUpRes.body.user.disclaimerConsent.disclaimerVersion).toBe(1);

    // Duplicate sign-up for an already registered X account returns 409 Conflict
    const dupRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'valid-token',
      xOAuthCode: 'oauth-code-999',
      disclaimerConsent: createValidConsent(),
    });
    expect(dupRes.status).toBe(409);

    // Separate Firebase UID linked to the SAME X user ID also returns 409 Conflict
    const dupByXApp = createLoungeApp(
      buildFakeDeps({
        user: {
          uid: 'uid_existing_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Existing User',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'ACTIVE',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          coreProfile: { secret: ['should not leak'] },
          disclaimerConsent: createValidConsent(),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        },
        tokenUid: 'uid_different_002',
        tokenXUserId: '100001',
      }).deps,
    );
    expect(
      (
        await request(dupByXApp).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-dup-x',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(409);

    // Invalid idToken on /auth/signup and /auth/login maps verifier failure cleanly to 401 (never 500 ERROR)
    const errorSpy = jest.spyOn(loungeLogger, 'error');
    const badSignupRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'bad-token',
      xOAuthCode: 'oauth-123',
      disclaimerConsent: createValidConsent(),
    });
    const badLoginRes = await request(app).post('/api/v1/lounge/auth/login').send({
      idToken: 'bad-token',
    });
    expect(badSignupRes.status).toBe(401);
    expect(badLoginRes.status).toBe(401);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();

    // Server-only Dreaming fields (coreProfile, episodicBuffer, lastDreamedAt) are never leaked in HTTP user projections
    expect(signUpRes.body.user).not.toHaveProperty('coreProfile');
    expect(signUpRes.body.user).not.toHaveProperty('episodicBuffer');
    expect(signUpRes.body.user).not.toHaveProperty('lastDreamedAt');

    // Additional signup/login/logout validation & suspension checks
    expect((await request(app).post('/api/v1/lounge/auth/signup').send([])).status).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), disclaimerVersion: 0 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), disclaimerVersion: 99 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), agreedToGeminiTrainingUsage: false },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 123,
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: '',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: 'invalid',
        })
      ).status,
    ).toBe(400);
    expect((await request(app).post('/api/v1/lounge/auth/login').send({ idToken: '' })).status).toBe(
      400,
    );
    expect(
      (
        await request(createLoungeApp(buildFakeDeps({ user: null }).deps))
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(401);
    const suspendedAuthApp = createLoungeApp(
      buildFakeDeps({
        user: {
          uid: 'uid_test_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Suspended User',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'SUSPENDED',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          disclaimerConsent: createValidConsent(),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        },
      }).deps,
    );
    expect(
      (
        await request(suspendedAuthApp)
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(403);
    await expect(deps.authUseCase.logout('   ')).rejects.toThrow(/Authenticated UID is required/);

    const loginRes = await request(app)
      .post('/api/v1/lounge/auth/login')
      .send({ idToken: 'valid-token' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.uid).toBe('uid_test_001');

    const logoutRes = await request(app)
      .post('/api/v1/lounge/auth/logout')
      .set('Authorization', 'Bearer valid-token');
    expect(logoutRes.status).toBe(204);
  });

  it('serves singleton user session, updates preferences, injects 2-layer cognitive memory, and preserves quota on partial failure', async () => {
    const {
      deps,
      getLastLimit,
      getLastPipelineInput,
      getDownstreamCallCounts,
      getSubscription,
    } = buildFakeDeps({
      matchedImage: {
        assetId: 'bot_img_8649',
        imageUrl: 'assets/bot_8649.webp',
        caption: 'Evening cafe portrait',
      },
    });
    const app = createLoungeApp(deps);

    const accountRes = await request(app)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(accountRes.status).toBe(200);
    expect(accountRes.body.unlockedGalleryCount).toBe(0);
    expect(accountRes.body.totalGalleryCount).toBe(1);

    const updatedPrefRes = await request(app)
      .patch('/api/v1/lounge/account/preferences')
      .set('Authorization', 'Bearer valid-token')
      .send({ language: 'zh-HK', timezone: 'Asia/Hong_Kong', completeOnboarding: true });
    expect(updatedPrefRes.status).toBe(200);
    expect(updatedPrefRes.body.language).toBe('zh-HK');
    expect(updatedPrefRes.body.timezone).toBe('Asia/Hong_Kong');
    expect(updatedPrefRes.body.onboardingCompleted).toBe(true);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ completeOnboarding: 'yes' })
      ).status,
    ).toBe(400);

    // Re-consent gate enforces latest integer disclaimerVersion strictly on POST /session/messages
    // with zero-cache headers and structured 403 recovery metadata, while keeping session read,
    // account, consent, logout, and withdrawal endpoints unblocked.
    const outdatedFake = buildFakeDeps({
      requiredDisclaimerVersion: 2,
      matchedImage: {
        assetId: 'bot_img_8649',
        imageUrl: 'assets/bot_8649.webp',
        caption: 'Evening cafe portrait',
      },
    });
    const outdatedApp = createLoungeApp(outdatedFake.deps);
    const outdatedConfigRes = await request(outdatedApp).get('/api/v1/lounge/config');
    expect(outdatedConfigRes.status).toBe(200);
    expect(outdatedConfigRes.headers['cache-control']).toBe('no-store');
    expect(outdatedConfigRes.body.disclaimerVersion).toBe(2);

    // Even early express.json() 400 parse rejections receive Cache-Control: no-store
    const malformedEarlyRes = await request(outdatedApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .set('Content-Type', 'application/json')
      .send('{"brokenJson":');
    expect(malformedEarlyRes.status).toBe(400);
    expect(malformedEarlyRes.headers['cache-control']).toBe('no-store');

    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);
    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);
    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);

    const initialTurnsBeforeBlock = outdatedFake.getSubscription()?.remainingChatTurns;
    const blockedChatRes = await request(outdatedApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: '話したい' });
    expect(blockedChatRes.status).toBe(403);
    expect(blockedChatRes.headers['cache-control']).toBe('no-store');
    expect(blockedChatRes.body).toEqual({
      error: 'Updated disclaimer consent is required before continuing conversation',
      code: 'DISCLAIMER_RECONSENT_REQUIRED',
      requiredDisclaimerVersion: 2,
      acceptedDisclaimerVersion: 1,
    });
    expect(outdatedFake.getSubscription()?.remainingChatTurns).toBe(initialTurnsBeforeBlock);
    expect(outdatedFake.getDownstreamCallCounts()).toEqual({
      subscriptionLookupCount: 1, // only GET /account earlier invoked getSubscriptionByUid; sendMessage stopped before reserveTurnForSession
      embedCallCount: 0,
      pipelineCallCount: 0,
      decrementCallCount: 0,
      compensateCallCount: 0,
      publicXReadCount: 0,
    });

    expect(
      (
        await request(outdatedApp)
          .post('/api/v1/lounge/account/consent')
          .set('Authorization', 'Bearer valid-token')
          .send({ disclaimerConsent: createValidConsent(1) })
      ).status,
    ).toBe(400);
    const reconsentRes = await request(outdatedApp)
      .post('/api/v1/lounge/account/consent')
      .set('Authorization', 'Bearer valid-token')
      .send({ disclaimerConsent: createValidConsent(2) });
    expect(reconsentRes.status).toBe(200);
    expect(reconsentRes.body.disclaimerConsent.disclaimerVersion).toBe(2);
    expect(
      (
        await request(outdatedApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: '同意後の会話テスト' })
      ).status,
    ).toBe(201);

    // Outdated users can always log out or permanently delete their account even before re-consenting
    const outdatedWithdrawApp = createLoungeApp(
      buildFakeDeps({
        requiredDisclaimerVersion: 2,
      }).deps,
    );
    expect(
      (
        await request(outdatedWithdrawApp)
          .post('/api/v1/lounge/auth/logout')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(204);
    expect(
      (
        await request(outdatedWithdrawApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({
            confirmedIrreversibleDeletion: true,
            confirmedNoRefundForRemainingTurns: true,
          })
      ).status,
    ).toBe(204);

    // Singleton session retrieval & pagination clamping
    const sessionRes = await request(app)
      .get('/api/v1/lounge/session')
      .set('Authorization', 'Bearer valid-token');
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.id).toBe('uid_test_001');
    expect(getDownstreamCallCounts().publicXReadCount).toBe(0);

    const msgsRes = await request(app)
      .get('/api/v1/lounge/session/messages?limit=999&page=1')
      .set('Authorization', 'Bearer valid-token');
    expect(msgsRes.status).toBe(200);
    expect(getLastLimit()).toBe(100);
    expect(msgsRes.body.data.length).toBe(1);
    expect(msgsRes.body.meta).toEqual({
      totalItems: 1,
      totalPages: 1,
      currentPage: 1,
      limit: 100,
      nextCursor: null,
      hasMore: false,
    });
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/session/messages?page=0')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);

    expect(MAX_LOUNGE_MESSAGE_LENGTH).toBe(1500);
    // Prompt boundaries: empty, non-string, MAX_LOUNGE_MESSAGE_LENGTH exact pass vs +1 reject
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: '   ' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 42 })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH + 1) })
      ).status,
    ).toBe(400);

    // Valid send injects locale + timezone + BOTH independent Private Lounge & Read-Only Public X layers
    const sendRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH) });
    expect(sendRes.status).toBe(201);
    expect(sendRes.body.remainingChatTurns).toBe(23);
    expect(sendRes.body.assistantMessage.emotion).toBe('SURPRISED');
    expect(sendRes.body.assistantMessage.imageAssetId).toBe('bot_img_8649');
    expect(sendRes.body.unlockedGalleryItem?.assetId).toBe('bot_img_8649');
    expect(sendRes.body.assistantMessage.tokenUsage.totalTokens).toBe(258);
    expect(sendRes.body.session.publicXMemorySyncedAt).toBe('2026-11-22T12:00:00.000Z');
    expect(getDownstreamCallCounts().publicXReadCount).toBe(1);

    const pipelineInput = getLastPipelineInput();
    expect(pipelineInput?.responseLanguage).toBe('zh-HK');
    expect(pipelineInput?.userTimezone).toBe('Asia/Hong_Kong');
    expect(pipelineInput?.privateMemory.coreProfile).toEqual({
      interests: ['Midnight Coffee', 'Retro Games'],
    });
    expect(pipelineInput?.privateMemory.vectorMemories[0]?.summary).toContain('hand-drip dark roast');
    expect(pipelineInput?.publicXMemory?.userVectorMemories[0]).toContain(
      'Discussed neon synth playlists on X',
    );
    expect(pipelineInput?.publicXMemory?.userRecentTurns[0]?.content).toContain('おはようレベッカ！');
    expect(pipelineInput?.publicXMemory?.personaLayer1ExtendedPrompt).toContain(
      'Speaks warmly to longtime supporters',
    );
    expect(pipelineInput?.publicXMemory?.personaLayer2TimelineSummary).toContain(
      'late-night arcade runs on X',
    );
    expect(pipelineInput?.publicXMemory?.personaLayer3RecentPosts[0]).toContain(
      '今夜のゲームセンター最高だった！',
    );

    const galleryAfterSend = await request(app)
      .get('/api/v1/lounge/gallery?page=1&limit=12')
      .set('Authorization', 'Bearer valid-token');
    expect(galleryAfterSend.status).toBe(200);
    expect(galleryAfterSend.body.data.length).toBe(1);
    expect(galleryAfterSend.body.meta).toEqual({
      totalItems: 1,
      totalPages: 1,
      currentPage: 1,
      limit: 12,
      nextCursor: null,
      hasMore: false,
    });
    expect(galleryAfterSend.body.summary).toEqual({
      unlockedCount: 1,
      totalCount: 1,
    });
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery?page=-1')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery?limit=0')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/session/messages?limit=abc')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);

    // Partial failures during image search or appendMessagePair MUST NOT burn quota
    const imageFailDeps = buildFakeDeps({ failImageSearch: true });
    await expect(
      request(createLoungeApp(imageFailDeps.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'hello' }),
    ).resolves.toMatchObject({ status: 500 });
    expect(imageFailDeps.getSubscription()?.remainingChatTurns).toBe(24);

    // Transient LoungeUpstreamUnavailableError during find_illustration isolates cleanly and preserves reply
    const upstreamFailDeps = buildFakeDeps({ failImageSearchUpstream: true });
    const upstreamRes = await request(createLoungeApp(upstreamFailDeps.deps))
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'coffee illustration please' });
    expect(upstreamRes.status).toBe(201);
    expect(upstreamRes.body.assistantMessage.content).toBe(
      'えっ、ほんと！？それすごく嬉しいじゃん！',
    );
    expect(upstreamRes.body.assistantMessage.imageAssetId).toBeUndefined();
    expect(upstreamFailDeps.getSubscription()?.remainingChatTurns).toBe(23);

    // sliceRecentMessagesByCharBudget accounts for assistant imageCaption length
    const sliced = sliceRecentMessagesByCharBudget(
      [
        { content: 'older', imageCaption: 'x'.repeat(30) },
        { content: 'newer', imageCaption: 'y'.repeat(20) },
      ],
      40,
    );
    expect(sliced).toEqual([{ content: 'newer', imageCaption: 'y'.repeat(20) }]);

    const appendFailDeps = buildFakeDeps({ failAppendMessage: true });
    await expect(
      request(createLoungeApp(appendFailDeps.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'hello' }),
    ).resolves.toMatchObject({ status: 500 });
    expect(appendFailDeps.getSubscription()?.remainingChatTurns).toBe(24);
    expect(getSubscription()?.remainingChatTurns).toBe(23);
  });

  it('enforces multi-step irreversible & no-refund account deletion and active-user checks across all routes', async () => {
    const fakeState = buildFakeDeps();
    const app = createLoungeApp(fakeState.deps);

    // Validation failures on DELETE /account
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: false, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: false })
      ).status,
    ).toBe(400);

    // Confirmed irreversible account deletion removes user + cascades cleanly
    const deleteRes = await request(app)
      .delete('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token')
      .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });
    expect(deleteRes.status).toBe(204);
    expect(fakeState.getUser()).toBeNull();
    expect(fakeState.getSubscription()).toBeNull();
    expect(fakeState.getCascadeDeletedCount()).toBe(5);

    // All session & gallery routes reject missing user (401) or suspended user (403)
    const missingUserApp = createLoungeApp(buildFakeDeps({ user: null }).deps);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/session/messages').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/gallery').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (
        await request(missingUserApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(401);

    const suspendedDeps = buildFakeDeps({
      user: {
        uid: 'uid_test_001',
        xUserId: '100001',
        xHandle: '@user_001',
        displayName: 'Suspended User',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'SUSPENDED',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        disclaimerConsent: createValidConsent(),
        createdAt: '2026-11-22T12:00:05.000Z',
        updatedAt: '2026-11-22T12:00:05.000Z',
        lastLoginAt: '2026-11-22T12:00:05.000Z',
      },
    });
    const suspendedApp = createLoungeApp(suspendedDeps.deps);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/session/messages').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/gallery').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    // Suspended (dispute-blocked) account cannot delete evidence via DELETE /account
    expect(
      (
        await request(suspendedApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(403);
    expect(suspendedDeps.getUser()?.status).toBe('SUSPENDED');
  });

  it('rejects exhausted quota (429), validates boundary helpers, and throws 501 on skeleton stubs', async () => {
    const quotaDeps = buildFakeDeps({
      subscription: {
        uid: 'uid_test_001',
        tier: 'FREE',
        status: 'ACTIVE',
        dailyTurnQuota: 5,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 0,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-22T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-23T00:00:00.000Z',
        currentPeriodEnd: '2026-12-22T00:00:00.000Z',
        trialTicketUsed: false,
        cancelAtPeriodEnd: false,
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    });
    const app = createLoungeApp(quotaDeps.deps);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'a'.repeat(300 * 1024) })
      ).status,
    ).toBe(413);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'こんにちは' })
      ).status,
    ).toBe(429);

    // Preferences validation + account/subscription error contracts
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({})
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ timezone: '   ' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send([])
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send([])
      ).status,
    ).toBe(400);

    const canceledSubApp = createLoungeApp(
      buildFakeDeps({
        subscription: {
          uid: 'uid_test_001',
          tier: 'FREE',
          status: 'CANCELED',
          dailyTurnQuota: 5,
          dailyRemainingTurns: 3,
          purchasedRemainingTurns: 0,
          remainingChatTurns: 3,
          earliestLotExpiresAt: null,
          lastDailyResetAt: '2026-11-22T00:00:00.000Z',
          lastQuotaResetTimezone: 'Asia/Tokyo',
          nextDailyResetAt: '2026-11-23T00:00:00.000Z',
          currentPeriodEnd: '2026-12-22T00:00:00.000Z',
          trialTicketUsed: false,
          cancelAtPeriodEnd: false,
          updatedAt: '2026-11-22T12:00:00.000Z',
        },
      }).deps,
    );
    expect(
      (
        await request(canceledSubApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hi' })
      ).status,
    ).toBe(201);

    const noSubApp = createLoungeApp(buildFakeDeps({ subscription: null }).deps);
    expect(
      (await request(noSubApp).get('/api/v1/lounge/account').set('Authorization', 'Bearer valid-token'))
        .status,
    ).toBe(404);
    expect(
      (
        await request(noSubApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hi' })
      ).status,
    ).toBe(404);

    // Suspended user on /account and /account/preferences
    const suspendedAccountApp = createLoungeApp(
      buildFakeDeps({
        user: {
          uid: 'uid_test_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Suspended User',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'SUSPENDED',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          disclaimerConsent: createValidConsent(),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        },
      }).deps,
    );
    expect(
      (
        await request(suspendedAccountApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(suspendedAccountApp)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ language: 'en' })
      ).status,
    ).toBe(403);

    // Unified pagination & cursor parameter boundary cases
    expect(normalizePaginationLimit(1)).toBe(1);
    expect(normalizePaginationLimit(100)).toBe(100);
    expect(normalizePaginationLimit(101)).toBe(100);
    expect(() => normalizePaginationLimit(['1'])).toThrow(/positive integer/);
    expect(normalizePaginationPage(undefined)).toBe(1);
    expect(normalizePaginationPage('2')).toBe(2);
    expect(() => normalizePaginationPage(0)).toThrow(/positive integer/);
    expect(() => normalizePaginationPage(1.5)).toThrow(/positive integer/);
    expect(() => normalizePaginationPage(['1'])).toThrow(/positive integer/);
    expect(parsePaginationCursor('  cursor_1  ')).toBe('cursor_1');
    expect(parsePaginationCursor('   ')).toBeUndefined();
    expect(() => parsePaginationCursor(['bad'])).toThrow(/single string/);
    expect(normalizePaginationQuery({ page: '2', limit: '50', cursor: ' msg_20 ' })).toEqual({
      page: 2,
      limit: 50,
      cursor: 'msg_20',
    });
    expect(normalizePaginationQuery(undefined, 12)).toEqual({
      page: 1,
      limit: 12,
    });

    // Production runtime config, Stripe live-key guard, Geo-IP phase gating, and architectural invariants
    expect(resolveLoungeAppVersion({ APP_VERSION: '2.0.0' })).toBe('v2.0.0');
    expect(resolveDisclaimerVersion({})).toBe(1);
    expect(resolveDisclaimerVersion({ LOUNGE_DISCLAIMER_VERSION: '3' })).toBe(3);
    expect(() => resolveDisclaimerVersion({ DISCLAIMER_VERSION: 'invalid' })).toThrow(
      /Invalid disclaimer version/,
    );
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: 'sk_live_forbidden',
      }),
    ).toThrow(/Refusing live Stripe key/);
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'test',
        STRIPE_PUBLISHABLE_KEY: 'pk_live_forbidden',
      }),
    ).toThrow(/Refusing live Stripe key/);
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: 'sk_live_allowed_only_in_prod',
      }),
    ).not.toThrow();

    expect(resolveClientGeo({ 'x-client-country': 'jp' })).toMatchObject({
      countryCode: 'JP',
      currency: 'JPY',
      isEeaResident: false,
      hasTrustedGeoHeader: true,
    });
    expect(resolveClientGeo({ 'x-client-country': 'DE' })).toMatchObject({
      countryCode: 'DE',
      isEeaResident: true,
      hasTrustedGeoHeader: true,
    });
    expect(
      resolveClientGeo(
        { 'x-client-country': 'US' },
        { existingPreferredCurrency: 'JPY' },
      ).currency,
    ).toBe('JPY');

    // Static architecture invariants: config isolation, zero direct process.env leakage, and zero heuristic AI regexes
    const srcRoot = path.resolve(__dirname, '../../src');
    const collectTsFiles = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? collectTsFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
      });
    const srcFiles = collectTsFiles(srcRoot);
    const configImporters = srcFiles
      .filter((filePath) => fs.readFileSync(filePath, 'utf8').includes('config/loungeConfig'))
      .map((filePath) => path.relative(srcRoot, filePath).replace(/\\/g, '/'))
      .sort();
    expect(configImporters).toEqual(['app.ts', 'index.ts']);

    const processEnvUsers = srcFiles
      .filter((filePath) => /\bprocess\.env\b/.test(fs.readFileSync(filePath, 'utf8')))
      .map((filePath) => path.relative(srcRoot, filePath).replace(/\\/g, '/'))
      .sort();
    expect(processEnvUsers).toEqual(['index.ts']);

    const sessionAiSource = srcFiles
      .filter((filePath) => filePath.includes(`${path.sep}features${path.sep}sessions${path.sep}`))
      .map((filePath) => fs.readFileSync(filePath, 'utf8'))
      .join('\n');
    expect(sessionAiSource).not.toMatch(/classifyEmotionByHeuristics/);
    expect(sessionAiSource).not.toContain('search|news|調べ|検索|天気');

    const fullProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      GCP_PROJECT_ID: 'demo-rebecca-lounge-prod',
      CORS_ALLOWED_ORIGINS: 'https://a.example.com, https://b.example.com',
      LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
      FIREBASE_WEB_API_KEY: 'web-api-key',
      FIREBASE_WEB_APP_ID: '1:12345:web:abcdef',
      LOUNGE_FIREBASE_TENANT_ID: 'lounge-tenant',
      LOUNGE_TRIAL_HMAC_SECRET_V1: 'prod-test-secret-v1',
      LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
      LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
      STRIPE_SECRET_KEY: 'sk_live_prod_secret',
      STRIPE_WEBHOOK_SECRET: 'whsec_prod_secret',
      STRIPE_PRICE_TRIAL_JPY: 'price_prod_trial_jpy',
      STRIPE_PRICE_CHARGE_JPY: 'price_prod_charge_jpy',
      STRIPE_PRICE_STANDARD_JPY: 'price_prod_standard_jpy',
      STRIPE_PRICE_TRIAL_USD: 'price_prod_trial_usd',
      STRIPE_PRICE_CHARGE_USD: 'price_prod_charge_usd',
      STRIPE_PRICE_STANDARD_USD: 'price_prod_standard_usd',
      GEMINI_API_KEY: 'prod-gemini-key',
      LOUNGE_X_OAUTH2_CLIENT_ID: 'prod-x-oauth2-cid',
      LOUNGE_X_OAUTH2_CLIENT_SECRET: 'prod-x-oauth2-csecret',
      LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
      IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
    };
    const prodConfig = loadLoungeRuntimeConfig(fullProdEnv);
    const prodDeps = createProductionLoungeDependencies({}, { config: prodConfig });
    expect(prodDeps.allowedOrigins).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(prodDeps.disclaimerVersion).toBe(1);
    expect(prodDeps.personaBranding.brandName).toBe('Rebecca Private Lounge');
    expect(prodDeps.legalUrls?.tosUrl).toBe('https://rebecca-ai.net/tos');
    expect(() =>
      createProductionLoungeDependencies({}, { config: { ...prodConfig, geminiApiKey: undefined } }),
    ).toThrow(/GEMINI_API_KEY is required/);
    expect(() =>
      createProductionLoungeDependencies({}, { config: { ...prodConfig, stripeSecretKey: undefined } }),
    ).toThrow(/STRIPE_SECRET_KEY is required/);
    expect(() =>
      createProductionLoungeDependencies(
        {},
        { config: { ...prodConfig, xOAuth2ClientId: undefined, xOAuth2ClientSecret: undefined } },
      ),
    ).toThrow(/LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/);

    const firestore = new Firestore({ projectId: 'demo-rebecca-lounge' });
    const collections = getCollections(firestore);
    const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
    const authRepo = new LoungeAuthRepository(firestore, collections, keyring, {
      revokeRefreshTokens: jest.fn(),
      deleteUser: jest.fn(),
    });
    const accountRepo = new LoungeAccountRepository(firestore, collections);
    const sessionRepo = new LoungeSessionRepository(firestore, collections);
    const galleryRepo = new LoungeGalleryRepository(firestore, collections);

    await expect(authRepo.findUserByUid('')).rejects.toThrow(/must not be empty/);
    await expect(authRepo.findUserByXUserId('  ')).rejects.toThrow(/must not be empty/);
    expect(normalizePaginationLimit(50)).toBe(50);

    // Send-message boundary validation
    expect(() => parseAndValidateSendMessageRequest([])).toThrow(/JSON object/);
    expect(() => parseAndValidateSendMessageRequest({ content: 123 })).toThrow(/must be a string/);
    expect(() => parseAndValidateSendMessageRequest({ content: '   ' })).toThrow(/must not be empty/);
    void accountRepo;
    void sessionRepo;
    void galleryRepo;

    expect(() => requireLoungeIdentity({} as LoungeAuthenticatedRequest)).toThrow(
      /Authenticated user identity is required/,
    );

    const authController = new LoungeAuthController(
      quotaDeps.deps.authUseCase,
      'JP',
      'x-client-country',
    );
    const mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;
    await authController.logout({ headers: {} } as unknown as LoungeAuthenticatedRequest, mockRes);

    // Upstream AI unavailability maps to HTTP 503 with WARNING severity (never 500 ERROR fatigue)
    const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
    warnSpy.mockClear();
    errorSpy.mockClear();
    const upstreamRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;
    handleLoungeControllerError(
      upstreamRes,
      new LoungeUpstreamUnavailableError('AI temporarily overloaded', 503),
      'POST /session/messages',
    );
    expect(upstreamRes.status).toHaveBeenCalledWith(503);
    expect(upstreamRes.json).toHaveBeenCalledWith({
      error: 'AI temporarily overloaded',
      code: 'AI_TEMPORARILY_UNAVAILABLE',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
    expect(toSingleLineLog('hello\r\nforged')).toBe('hello forged');

    // Phase 1 Geo-IP blocking (GEO_BLOCKED) & strict header requirement (GEO_UNAVAILABLE) + Non-EEA clause
    const phase1GeoApp = createLoungeApp(
      buildFakeDeps({ user: null, phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
    );
    const geoUnavailableSignup = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent(1) });
    expect(geoUnavailableSignup.status).toBe(403);
    expect(geoUnavailableSignup.body.code).toBe('GEO_UNAVAILABLE');

    const eeaBlockedSignup = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .set('x-client-country', 'DE')
      .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent(1) });
    expect(eeaBlockedSignup.status).toBe(403);
    expect(eeaBlockedSignup.body.code).toBe('GEO_BLOCKED');

    const missingNonEeaConsent = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .set('x-client-country', 'JP')
      .send({
        idToken: 'valid-token',
        disclaimerConsent: { ...createValidConsent(1), agreedToNonEeaEligibility: false },
      });
    expect(missingNonEeaConsent.status).toBe(400);

    const strictChatApp = createLoungeApp(
      buildFakeDeps({ phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
    );
    const geoBlockedChat = await request(strictChatApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .set('x-client-country', 'FR')
      .send({ content: 'hello' });
    expect(geoBlockedChat.status).toBe(403);
    expect(geoBlockedChat.body.code).toBe('GEO_BLOCKED');

    // GET /session & GET /session/messages also enforce Phase 1 geo restriction consistently
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);

    // Account summary, preferences, re-consent, and Gallery enforce Phase 1 geo restriction; withdrawal/logout stay accessible
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({ language: 'en' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .post('/api/v1/lounge/account/consent')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({ disclaimerConsent: createValidConsent(1) })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/gallery')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .post('/api/v1/lounge/auth/logout')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(204);
    expect(
      (
        await request(strictChatApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({
            confirmedIrreversibleDeletion: true,
            confirmedNoRefundForRemainingTurns: true,
          })
      ).status,
    ).toBe(204);

    // Strict 1:1 uid <-> xUserId invariant rejects mismatched token claims on login and session routes (403)
    const mismatchApp = createLoungeApp(buildFakeDeps({ tokenXUserId: '999999' }).deps);
    expect(
      (
        await request(mismatchApp)
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(mismatchApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(mismatchApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hello' })
      ).status,
    ).toBe(403);

    // Post-commit unlockGalleryItem & incrementDailySearchCount failures are fault-isolated (no turn compensation)
    const postCommitFake = buildFakeDeps({
      matchedImage: {
        assetId: 'bot_img_fail_unlock',
        imageUrl: 'assets/bot_fail.webp',
        caption: 'Portal portrait',
      },
      failUnlockGallery: true,
      failIncrementSearch: true,
      usedWebSearch: true,
    });
    const postCommitRes = await request(createLoungeApp(postCommitFake.deps))
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'search weather please' });
    expect(postCommitRes.status).toBe(201);
    expect(postCommitRes.body.remainingChatTurns).toBe(23);
    expect(postCommitFake.getDownstreamCallCounts().compensateCallCount).toBe(0);

    // Failed signUp / failed sendMessage release reserved global daily circuit-breaker counters
    const capRollbackFake = buildFakeDeps({
      user: null,
      globalDailySignupCap: 1,
    });
    const capApp = createLoungeApp(capRollbackFake.deps);
    expect(
      (
        await request(capApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'bad-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(401);
    expect(
      (
        await request(capApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(201);

    const turnCapRollbackFake = buildFakeDeps({
      failAppendMessage: true,
      globalDailyTurnCap: 1,
    });
    await expect(
      turnCapRollbackFake.deps.sessionUseCase.sendMessage('uid_test_001', '100001', { content: 'fail once' }),
    ).rejects.toThrow(/aborted/);
    expect(turnCapRollbackFake.getDownstreamCallCounts().compensateCallCount).toBe(1);

    // Error boundary checks on 502 masking
    const errRes = await request(
      createLoungeApp({
        ...quotaDeps.deps,
        galleryUseCase: {
          async listGallery() {
            throw new LoungeHttpError(502, 'Internal upstream failure detail');
          },
          async getGalleryImage() {
            throw new LoungeHttpError(502, 'Internal upstream failure detail');
          },
        },
      }),
    )
      .get('/api/v1/lounge/gallery')
      .set('Authorization', 'Bearer valid-token')
      .set('x-cloud-trace-context', 'trace123/span1;o=1');
    expect(errRes.status).toBe(502);
    expect(errRes.body).toEqual({ error: 'Internal server error' });
    expect(
      extractTraceHeader({
        headers: { 'x-cloud-trace-context': 'trace123/span1;o=1\r\ninjected' },
      } as unknown as Parameters<typeof extractTraceHeader>[0]),
    ).toBe('trace123/span1;o=1 injected');
  });

  describe('loungeAccessPolicy & locale timezone normalization', () => {
    function buildActiveUserDoc(overrides: Partial<LoungeUserDoc> = {}): LoungeUserDoc {
      return {
        uid: 'uid_policy_001',
        xUserId: 'x_policy_001',
        xHandle: 'policy_user',
        displayName: 'Policy User',
        avatarUrl: 'https://example.com/avatar.png',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        isEeaResident: false,
        disclaimerConsent: createValidConsent(),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastLoginAt: '2026-01-01T00:00:00.000Z',
        coreProfile: { preferences: ['coffee'] },
        ...overrides,
      };
    }

    it('normalizeIanaTimezoneOrDefault validates IANA timezones and falls back cleanly', () => {
      expect(normalizeIanaTimezoneOrDefault('  America/New_York  ', 'Asia/Tokyo')).toBe(
        'America/New_York',
      );
      expect(normalizeIanaTimezoneOrDefault('   ', 'Asia/Tokyo')).toBe('Asia/Tokyo');
      expect(normalizeIanaTimezoneOrDefault('Invalid/Zone', 'UTC')).toBe('UTC');
    });

    it('enforces 401 missing, 403 suspended, 403 geo blocks, and active pass-through', async () => {
      const activeUser = buildActiveUserDoc();
      const suspendedUser = buildActiveUserDoc({ status: 'SUSPENDED' });
      const eeaUser = buildActiveUserDoc({ isEeaResident: true });

      expect(() => assertActiveLoungeUserStatus(null)).toThrow(LoungeAuthError);
      expect(() =>
        assertActiveLoungeUserStatus(suspendedUser, { inactiveMessage: 'Custom inactive' }),
      ).toThrow('Custom inactive');
      expect(assertActiveLoungeUserStatus(activeUser)).toEqual(activeUser);

      const readerFor = (
        user: LoungeUserDoc | null,
      ): Pick<ILoungeAuthRepository, 'findUserByUid'> => ({
        async findUserByUid() {
          return user;
        },
      });

      await expect(requireActiveLoungeUser(readerFor(null), 'uid_1')).rejects.toMatchObject({
        statusCode: 401,
      });
      await expect(
        requireActiveGeoEligibleUser(
          readerFor(eeaUser),
          'uid_1',
          {
            countryCode: 'JP',
            isEeaResident: false,
            currency: 'JPY',
            hasTrustedGeoHeader: true,
          },
          { phase2EeaEnabled: false, allowDefaultGeoFallback: false },
        ),
      ).rejects.toThrow(LoungeForbiddenError);

      const verified = await requireActiveGeoEligibleUser(
        readerFor(activeUser),
        'uid_1',
        {
          countryCode: 'JP',
          isEeaResident: false,
          currency: 'JPY',
          hasTrustedGeoHeader: true,
        },
        { phase2EeaEnabled: false, allowDefaultGeoFallback: false },
      );
      expect(verified.uid).toBe('uid_policy_001');
    });

    it('separates Auth Emulator exposure from Firestore-only hybrid emulator mode', () => {
      const firestoreOnlyConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_WEB_API_KEY: 'web-api-key',
        FIREBASE_WEB_APP_ID: '1:12345:web:abcdef',
        STRIPE_SECRET_KEY: 'sk_test_dummy',
        GEMINI_API_KEY: 'gemini-test-key',
      });
      const hybridDeps = createProductionLoungeDependencies({}, { config: firestoreOnlyConfig });
      expect(hybridDeps.useEmulators).toBe(false);

      const dualEmulatorConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      });
      const authEmuDeps = createProductionLoungeDependencies({}, { config: dualEmulatorConfig });
      expect(authEmuDeps.useEmulators).toBe(true);
    });
  });
});
