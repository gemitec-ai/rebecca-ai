/**
 * @fileoverview Shared Express application test harnesses for `lounge-backend` unit tests.
 */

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
  LoungeSafetySignal,
  LoungeSession,
  LoungeSessionDoc,
  LoungeSubscription,
  LoungeUserDoc,
} from '@rebecca/types';
import { toPublicLoungeSession } from '@rebecca/types';
import { transitionLoungeSafetyState } from '../../src/features/sessions/domain/loungeSafetyState.engine';
import {
  createLoungeApp,
  createProductionLoungeDependencies,
  type LoungeAppDependencies,
} from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import { type ILoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAccountUseCase } from '../../src/features/account/usecases/loungeAccount.usecase';
import type {
  ILoungeAuthVerifierPort,
  LoungeVerifiedIdentity,
} from '../../src/features/auth/ports/loungeAuthVerifier.port';
import {
  type CreateLoungeUserWithConsentInput,
  type ILoungeAuthRepository,
} from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import {
  BotImageThumbnailMemoryCache,
  InMemoryBotImageBinaryStorageAdapter,
} from '../../src/features/gallery/adapters/gcsBotImageBinaryStorage.adapter';
import { type ILoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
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
  type AppendLoungeMessagePairInput,
  type ILoungeSessionRepository,
} from '../../src/features/sessions/repositories/loungeSession.repository';
import { LoungeSessionUseCase } from '../../src/features/sessions/usecases/loungeSession.usecase';
import {
  LoungeAuthError,
  LoungeConflictError,
  LoungeNotFoundError,
  LoungeQuotaExhaustedError,
  LoungeUpstreamUnavailableError,
} from '../../src/utils/errors';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from './inMemoryFirestore.helpers';

/**
 * Overrides supported by {@link buildFakeLoungeAppDeps} to simulate specific user,
 * quota, geo-policy, and downstream dependency fault scenarios.
 */
export interface FakeLoungeAppDepsOverrides {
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
  failCountUnlockedGallery?: boolean;
  failIncrementSearch?: boolean;
  usedWebSearch?: boolean;
  globalDailySignupCap?: number;
  globalDailyTurnCap?: number;
  requiredDisclaimerVersion?: number;
  phase2EeaEnabled?: boolean;
  allowDefaultGeoFallback?: boolean;
}

/**
 * Builds an isolated in-memory `LoungeAppDependencies` bundle with inspection getters
 * for exercising route auth, session orchestration, gallery, and account lifecycle tests.
 */
export function buildFakeLoungeAppDeps(overrides: FakeLoungeAppDepsOverrides = {}) {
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
          disclaimerConsent: createValidLoungeConsent(1),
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

  let activeSession: LoungeSessionDoc | null =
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
  let galleryCountQueryCount = 0;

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

  const dailySignupsByUtcDate = new Map<string, number>();

  const authRepository: ILoungeAuthRepository = {
    async findUserByUid(uid: string) {
      return currentUser && currentUser.uid === uid ? currentUser : null;
    },
    async findUserByXUserId(xUserId: string) {
      return currentUser && currentUser.xUserId === xUserId ? currentUser : null;
    },
    async getEffectiveDailySignupStatus(envCap: number, dateUtc?: string) {
      const targetDate = dateUtc ?? new Date().toISOString().slice(0, 10);
      const todaySignupCount = dailySignupsByUtcDate.get(targetDate) ?? 0;
      const signupsPaused = envCap === 0;
      return {
        effectiveCap: envCap,
        todaySignupCount,
        signupsPaused,
        dailySignupCapReached: signupsPaused || todaySignupCount >= envCap,
      };
    },
    async createUserWithConsent(input: CreateLoungeUserWithConsentInput) {
      if (currentUser && (currentUser.uid === input.uid || currentUser.xUserId === input.xUserId)) {
        throw new LoungeConflictError('An account linked to this X account is already registered');
      }
      const todayUtc = new Date().toISOString().slice(0, 10);
      const currentCount = dailySignupsByUtcDate.get(todayUtc) ?? 0;
      if (input.globalDailySignupCap === 0 || currentCount >= input.globalDailySignupCap) {
        throw new LoungeQuotaExhaustedError(
          'Daily registration capacity reached; please try again later',
          { code: 'DAILY_SIGNUP_CAP_REACHED' },
        );
      }
      dailySignupsByUtcDate.set(todayUtc, currentCount + 1);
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
    async recordSuspendedBlockedTrialGrant() {
      // No-op in unit test harness; covered directly by repository tests.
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
        ...(language !== undefined ? { language } : {}),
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
    async deleteOrphanedAuthUser() {
      // No-op in unit test harness; covered directly by repository tests.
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
      const existing = galleryItems.find(
        (item) => item.uid === uid && item.assetId === assetId && item.unlocked,
      );
      if (existing) {
        return { item: existing, isNewlyUnlocked: false };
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
      galleryItems = [...galleryItems.filter((item) => item.unlocked), updatedItem];
      return { item: updatedItem, isNewlyUnlocked: true };
    },
    async countUnlockedGalleryItems(uid: string) {
      galleryCountQueryCount += 1;
      if (overrides.failCountUnlockedGallery) {
        throw new Error('Gallery count transient error');
      }
      return galleryItems.filter((item) => item.uid === uid && item.unlocked).length;
    },
    async deleteAllUserGalleryItems() {
      galleryItems = [];
      cascadeDeletedCount += 1;
    },
    async findUnlockedGalleryItem(uid: string, assetId: string) {
      return (
        galleryItems.find((item) => item.uid === uid && item.assetId === assetId && item.unlocked) ??
        null
      );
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
      const base: LoungeSessionDoc = activeSession ?? {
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
      const safetyTransition = transitionLoungeSafetyState(
        base.safetyState,
        input.safetySignal,
        '2026-11-22T12:10:01.000Z',
      );
      const nextSession: LoungeSessionDoc = {
        ...base,
        messageCount: base.messageCount + 2,
        currentEmotion: input.assistantEmotion,
        ...(input.publicXMemorySyncedAt
          ? { publicXMemorySyncedAt: input.publicXMemorySyncedAt }
          : {}),
        safetyState: safetyTransition.nextState,
        lastMessagePreview: input.assistantContent,
      };
      activeSession = nextSession;
      return {
        session: toPublicLoungeSession(nextSession),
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
        safetyTransition,
      };
    },
    async indexPrivateTurnMemory() {
      // No-op in unit fake
    },
    async getMessageForDelete() {
      return null;
    },
    async commitMessageDeletion() {
      throw new LoungeNotFoundError('Message not found');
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
      let safetySignal: LoungeSafetySignal = 'NONE';
      if (input.userPrompt.includes('[TEST_CRISIS]')) {
        safetySignal = 'CRISIS';
      } else if (input.userPrompt.includes('[TEST_SOFT]')) {
        safetySignal = 'SOFT';
      }
      return {
        thought: '嬉しい報告を聞いたときの反応を考え中',
        replyText: 'えっ、ほんと！？それすごく嬉しいじゃん！',
        emotion: 'SURPRISED',
        safetySignal,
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
      galleryCountQueryCount,
    }),
  };
}

/**
 * Sets up a full `createLoungeApp` billing test harness backed by an in-memory Firestore
 * instance and `LocalTestStripeGatewayAdapter` with two distinct synthetic bearer users.
 */
export function setupBillingAppHarness(envOverrides: NodeJS.ProcessEnv = {}) {
  const { firestore } = createInMemoryFirestore();
  const stripeGateway = new LocalTestStripeGatewayAdapter('http://localhost:4300');
  const config = loadLoungeRuntimeConfig({
    NODE_ENV: 'test',
    GCP_PROJECT_ID: 'demo-rebecca-lounge',
    STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
    LOUNGE_TRIAL_HMAC_KEYS: '{"1":"old-hmac-secret","2":"active-hmac-secret"}',
    ...envOverrides,
  });

  const deps = createProductionLoungeDependencies(undefined, {
    config,
    firestore,
    stripeGateway,
    authVerifier: {
      async verifyBearerToken(idToken: string) {
        if (idToken === 'uid_b') {
          return {
            uid: 'uid_user_b',
            xUserId: 'x_999002',
            xHandle: '@user_b',
            displayName: 'User B',
            avatarUrl: 'assets/gemitec_icon.svg',
          };
        }
        return {
          uid: 'uid_user_a',
          xUserId: 'x_999001',
          xHandle: '@user_a',
          displayName: 'User A',
          avatarUrl: 'assets/gemitec_icon.svg',
        };
      },
    },
  });
  const cols = getCollections(firestore);
  const app = createLoungeApp(deps);

  return { app, firestore, cols, stripeGateway, config, deps };
}
