import type { Firestore } from '@google-cloud/firestore';
import type { Request, Response } from 'express';
import type {
  LoungeAnnouncementDoc,
  LoungeCreditLotDoc,
  LoungeRuntimeSettingsDoc,
  LoungeSubscriptionDoc,
  LoungeSystemCounterDoc,
  LoungeUserDoc,
} from '@rebecca/types';
import { config } from '../../src/config';
import {
  getLoungeServiceHeaders,
  suspendLoungeUserViaService,
  unsuspendLoungeUserViaService,
} from '../../src/core/loungeServiceClient';
import { AnnouncementTranslationError } from '../../src/features/lounge/announcementTranslator';
import { LoungeAdminController } from '../../src/features/lounge/controller';
import {
  AnnouncementInvariantError,
  LoungeAdminRepository,
} from '../../src/features/lounge/repository';
import { LoungeAdminHttpError, LoungeAdminUseCase } from '../../src/features/lounge/usecase';
import type { AuthenticatedRequest } from '../../src/types/auth';

const mockGetIdTokenClient = jest.fn();

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getIdTokenClient: (...args: unknown[]) => mockGetIdTokenClient(...args),
  })),
}));

function makeUser(overrides: Partial<LoungeUserDoc> = {}): LoungeUserDoc {
  return {
    uid: 'user_001',
    xUserId: '100001',
    xHandle: '@user_001',
    displayName: 'User One',
    avatarUrl: 'https://example.com/avatar.png',
    status: 'ACTIVE',
    language: 'ja',
    timezone: 'Asia/Tokyo',
    onboardingCompleted: true,
    disclaimerConsent: {
      disclaimerVersion: 1,
      agreedToGeminiTrainingUsage: true,
      agreedToZeroPiiProhibition: true,
      agreedToOneWayMemoryIsolation: true,
      scrolledToBottomAt: '2026-01-01T00:00:00.000Z',
      consentedAt: '2026-01-01T00:00:05.000Z',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastLoginAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeSub(overrides: Partial<LoungeSubscriptionDoc> = {}): LoungeSubscriptionDoc {
  return {
    uid: 'user_001',
    tier: 'STANDARD',
    status: 'ACTIVE',
    dailyTurnQuota: 50,
    dailyRemainingTurns: 45,
    purchasedRemainingTurns: 20,
    remainingChatTurns: 65,
    earliestLotExpiresAt: '2099-02-01T00:00:00.000Z',
    lastDailyResetAt: '2026-12-26T15:00:00.000Z',
    lastQuotaResetTimezone: 'Asia/Tokyo',
    nextDailyResetAt: '2099-12-27T15:00:00.000Z',
    currentPeriodEnd: '2099-01-26T00:00:00.000Z',
    trialTicketUsed: true,
    cancelAtPeriodEnd: false,
    todaysConsumedDailyTurns: 5,
    stripeCustomerId: 'cus_secret_123',
    stripeSubscriptionId: 'sub_secret_123',
    updatedAt: '2026-12-26T15:00:00.000Z',
    ...overrides,
  };
}

function makeLot(overrides: Partial<LoungeCreditLotDoc> = {}): LoungeCreditLotDoc {
  return {
    id: 'lot_1',
    uid: 'user_001',
    productId: 'WELCOME_BONUS_20',
    isPaid: false,
    initialTurns: 20,
    remainingTurns: 20,
    currency: 'NONE',
    unitAmount: 0,
    status: 'ACTIVE',
    purchasedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2099-01-30T00:00:00.000Z',
    stripePaymentIntentId: 'pi_secret_123',
    ...overrides,
  };
}

function makeAnnouncement(overrides: Partial<LoungeAnnouncementDoc> = {}): LoungeAnnouncementDoc {
  return {
    id: 'ann_1',
    sourceLocale: 'en',
    translations: {
      en: {
        title: 'Maintenance Notice',
        content: 'Planned update at 02:00 UTC.',
      },
    },
    severity: 'INFO',
    targetAudience: 'EXISTING_ONLY',
    isPublished: true,
    publishedAt: '2026-12-20T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    createdBy: 'admin_1',
    ...overrides,
  };
}

function createFakeRes(): { res: Response; statusCode: number; body: unknown } {
  const state = { statusCode: 0, body: undefined as unknown };
  const res = {
    status: jest.fn((code: number) => {
      state.statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      state.body = payload;
      return res;
    }),
    send: jest.fn(() => res),
  } as unknown as Response;
  return {
    res,
    get statusCode() {
      return state.statusCode;
    },
    get body() {
      return state.body;
    },
  };
}

describe('LoungeAdminUseCase (#611 & #612)', () => {
  const originalFetch = global.fetch;
  const mutableServices = config.services as {
    loungeBackendUrl: string;
    batchSecret: string;
  };
  const originalLoungeUrl = mutableServices.loungeBackendUrl;
  const originalBatchSecret = mutableServices.batchSecret;

  beforeEach(() => {
    jest.clearAllMocks();
    mutableServices.loungeBackendUrl = 'http://127.0.0.1:8083';
    mutableServices.batchSecret = 'local-test-secret';
  });

  afterAll(() => {
    global.fetch = originalFetch;
    mutableServices.loungeBackendUrl = originalLoungeUrl;
    mutableServices.batchSecret = originalBatchSecret;
  });

  function makeRepo(overrides: Partial<LoungeAdminRepository> = {}): LoungeAdminRepository {
    return {
      findUserByUid: jest.fn().mockResolvedValue(makeUser()),
      getSignupCapSettings: jest.fn().mockResolvedValue({
        settings: null,
        todaySignupCount: 0,
      }),
      updateSignupCapSettings: jest.fn(
        async (
          globalDailySignupCap: number | null,
          adminUid: string,
          nowIso: string,
        ): Promise<LoungeRuntimeSettingsDoc> => ({
          id: 'global',
          globalDailySignupCap,
          updatedAt: nowIso,
          updatedBy: adminUid,
        }),
      ),
      getSubscriptionsByUids: jest.fn().mockResolvedValue(new Map([['user_001', makeSub()]])),
      getActiveCreditLotsByUids: jest.fn().mockResolvedValue(new Map([['user_001', [makeLot()]]])),
      listCreditLotsByUid: jest.fn().mockResolvedValue([makeLot()]),
      countUnlockedGalleryByUid: jest.fn().mockResolvedValue(9),
      getUnlockedGalleryCountsByUids: jest.fn(
        async (uids: readonly string[]) => new Map(uids.map((uid) => [uid, 9])),
      ),
      listUsers: jest.fn().mockResolvedValue({
        users: [makeUser()],
        totalItems: 1,
        searchTruncated: false,
      }),
      listAnnouncements: jest.fn().mockResolvedValue({ items: [makeAnnouncement()], totalItems: 1 }),
      findAnnouncementById: jest.fn().mockResolvedValue(null),
      createAnnouncement: jest.fn(async (doc: LoungeAnnouncementDoc) => doc),
      updateAnnouncement: jest.fn(async (id: string, patch: Partial<LoungeAnnouncementDoc>) =>
        makeAnnouncement({ id, ...patch }),
      ),
      deleteAnnouncement: jest.fn().mockResolvedValue(true),
      ...overrides,
    } as unknown as LoungeAdminRepository;
  }

  it('reads and validates global daily sign-up cap overrides (#670)', async () => {
    const emptyRepo = makeRepo({
      getSignupCapSettings: jest.fn().mockResolvedValue({
        settings: null,
        todaySignupCount: 3,
      }),
    });
    const emptyUc = new LoungeAdminUseCase(emptyRepo);
    const initial = await emptyUc.getSignupCapSettings();
    expect(initial).toMatchObject({
      overrideCap: null,
      todaySignupCount: 3,
      updatedAt: null,
      updatedBy: null,
    });
    expect(initial.dateUtc).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const overriddenSettings: LoungeRuntimeSettingsDoc = {
      id: 'global',
      globalDailySignupCap: 25,
      updatedAt: '2026-12-31T08:00:00.000Z',
      updatedBy: 'admin_1',
    };
    const presetRepo = makeRepo({
      getSignupCapSettings: jest.fn().mockResolvedValue({
        settings: overriddenSettings,
        todaySignupCount: 7,
      }),
    });
    const presetUc = new LoungeAdminUseCase(presetRepo);
    expect(await presetUc.getSignupCapSettings()).toMatchObject({
      overrideCap: 25,
      todaySignupCount: 7,
      updatedAt: '2026-12-31T08:00:00.000Z',
      updatedBy: 'admin_1',
    });

    for (const validCap of [0, null, 25, 100_000]) {
      const updated = await presetUc.updateSignupCapSettings('admin_1', {
        globalDailySignupCap: validCap,
      });
      expect(updated.overrideCap).toBe(validCap);
      expect(updated.todaySignupCount).toBe(7);
      expect(updated.updatedBy).toBe('admin_1');
      expect(updated.updatedAt).not.toBeNull();
      expect(presetRepo.updateSignupCapSettings).toHaveBeenCalledWith(
        validCap,
        'admin_1',
        expect.any(String),
      );
    }

    await expect(presetUc.updateSignupCapSettings('admin_1', {})).rejects.toMatchObject({
      statusCode: 400,
    });
    for (const invalidCap of [-1, 100_001, 1.5, '10', true, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
      await expect(
        presetUc.updateSignupCapSettings('admin_1', { globalDailySignupCap: invalidCap }),
      ).rejects.toMatchObject({ statusCode: 400 });
    }
  });

  it('lists accounts with privacy minimization, live gallery counts, nullable NONE period end, and fail-fast invariants', async () => {
    const repo = makeRepo({
      getSubscriptionsByUids: jest.fn().mockResolvedValue(
        new Map([['user_001', makeSub({ tier: 'FREE', status: 'NONE' })]]),
      ),
      getUnlockedGalleryCountsByUids: jest.fn().mockResolvedValue(new Map([['user_001', 37]])),
      listUsers: jest.fn().mockResolvedValue({
        users: [
          makeUser({
            suspensionCategory: 'DISPUTE_HOLD',
            suspensionSource: 'STRIPE_DISPUTE',
          }),
        ],
        totalItems: 1,
        searchTruncated: true,
      }),
    });
    const uc = new LoungeAdminUseCase(repo);
    const res = await uc.listUsers({ page: 1, limit: 20, status: 'ALL', tier: 'FREE' });
    expect(res.data).toHaveLength(1);
    expect(res.searchTruncated).toBe(true);
    expect(res.data[0].tier).toBe('FREE');
    expect(res.data[0].currentPeriodEnd).toBeNull();
    expect(res.data[0].unlockedGalleryCount).toBe(37);
    expect(res.data[0].suspensionCategory).toBe('DISPUTE_HOLD');
    expect(res.data[0].suspensionSource).toBe('STRIPE_DISPUTE');
    expect('stripeCustomerId' in res.data[0]).toBe(false);
    expect('stripeSubscriptionId' in res.data[0]).toBe(false);
    expect('coreProfile' in res.data[0]).toBe(false);

    const missingSubUc = new LoungeAdminUseCase(
      makeRepo({ getSubscriptionsByUids: jest.fn().mockResolvedValue(new Map()) }),
    );
    await expect(
      missingSubUc.listUsers({ page: 1, limit: 20, status: 'ALL', tier: 'ALL' }),
    ).rejects.toThrow(/Missing lounge_subscriptions invariant/);

    const missingCountUc = new LoungeAdminUseCase(
      makeRepo({ getUnlockedGalleryCountsByUids: jest.fn().mockResolvedValue(new Map()) }),
    );
    await expect(
      missingCountUc.listUsers({ page: 1, limit: 20, status: 'ALL', tier: 'ALL' }),
    ).rejects.toThrow(/Missing live gallery count invariant/);
  });

  it('uses live gallery .count(), separates active vs historical lots, and enforces missing-user/sub invariants', async () => {
    const expiredLot = makeLot({
      id: 'lot_old',
      status: 'EXPIRED',
      remainingTurns: 0,
      purchasedAt: '2025-01-01T00:00:00.000Z',
      expiresAt: '2025-02-01T00:00:00.000Z',
    });
    const olderExpired = makeLot({
      id: 'lot_oldest',
      status: 'EXPIRED',
      remainingTurns: 0,
      purchasedAt: '2024-01-01T00:00:00.000Z',
      expiresAt: '2024-02-01T00:00:00.000Z',
    });
    const legacy = makeUser({
      suspendedAt: '2026-12-20T00:00:00.000Z',
      suspendedBy: 'admin_1',
      suspensionReason: 'Manual review',
      deletionHoldUntil: '2027-03-20T00:00:00.000Z',
    });
    const repo = makeRepo({
      findUserByUid: jest.fn().mockResolvedValue(legacy),
      listCreditLotsByUid: jest.fn().mockResolvedValue([makeLot(), olderExpired, expiredLot]),
    });
    const uc = new LoungeAdminUseCase(repo);
    const detail = await uc.getUserDetail('user_001');
    expect(detail.unlockedGalleryCount).toBe(9);
    expect(repo.countUnlockedGalleryByUid).toHaveBeenCalledWith('user_001');
    expect(detail.activeLots).toHaveLength(1);
    expect(detail.historicalLots.map((l) => l.id)).toEqual(['lot_old', 'lot_oldest']);
    expect(detail.suspendedBy).toBe('admin_1');
    expect(detail.deletionHoldUntil).toBe('2027-03-20T00:00:00.000Z');
    expect('stripePaymentIntentId' in detail.activeLots[0]).toBe(false);

    const missingUc = new LoungeAdminUseCase(
      makeRepo({ findUserByUid: jest.fn().mockResolvedValue(null) }),
    );
    await expect(missingUc.getUserDetail('missing')).rejects.toMatchObject({ statusCode: 404 });

    const missingSubDetailUc = new LoungeAdminUseCase(
      makeRepo({ getSubscriptionsByUids: jest.fn().mockResolvedValue(new Map()) }),
    );
    await expect(missingSubDetailUc.getUserDetail('user_001')).rejects.toThrow(
      /Missing lounge_subscriptions invariant/,
    );
  });

  it('delegates suspend/unsuspend through OIDC client and validates request bodies', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ uid: 'user_001', status: 'SUSPENDED', alreadyApplied: false }),
    }) as unknown as typeof fetch;

    const repo = makeRepo();
    const uc = new LoungeAdminUseCase(repo);
    await expect(
      uc.suspendUser('user_001', 'admin_1', {
        suspensionCategory: 'BAD' as 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.suspendUser('user_001', 'admin_1', {
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'INVALID' as 'cancel_at_period_end',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.suspendUser('user_001', 'admin_1', {
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
        reason: 123 as unknown as string,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.suspendUser('user_001', 'admin_1', {
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
        reason: 'x'.repeat(301),
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const suspended = await uc.suspendUser('user_001', 'admin_1', {
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
      reason: 'Abuse\r\nreport',
    });
    expect(suspended.uid).toBe('user_001');

    await expect(
      uc.unsuspendUser('user_001', 'admin_1', {
        confirmDisputeOverride: 'yes' as unknown as boolean,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const unsuspended = await uc.unsuspendUser('user_001', 'admin_1', {
      confirmDisputeOverride: true,
    });
    expect(unsuspended.uid).toBe('user_001');

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'Dispute override required', code: 'DISPUTE_HOLD' }),
    }) as unknown as typeof fetch;
    await expect(
      uc.unsuspendUser('user_001', 'admin_1', {}),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('validates multi-language announcement CRUD boundaries, strips control chars, and delegates translation', async () => {
    const repo = makeRepo();
    const fakeTranslator = {
      translate: jest.fn().mockResolvedValue({
        en: { title: 'Hello World', content: 'Translated body' },
        de: { title: 'Hallo Welt', content: 'Übersetzter Text' },
      }),
    };
    const uc = new LoungeAdminUseCase(repo, fakeTranslator);
    const list = await uc.listAnnouncements({ page: 1, limit: 10 });
    expect(list.data).toHaveLength(1);

    const created = await uc.createAnnouncement('admin_1', {
      sourceLocale: 'ja',
      translations: {
        ja: {
          title: 'Hello\r\nWorld',
          content: 'Line 1\nLine 2\u0007',
        },
        en: {
          title: 'English Title',
          content: 'English body',
        },
      },
      severity: 'IMPORTANT',
      isPublished: false,
    });
    expect(created.sourceLocale).toBe('ja');
    expect(created.translations.ja).toEqual({
      title: 'Hello World',
      content: 'Line 1\nLine 2',
    });
    expect(created.isPublished).toBe(false);
    expect(created.targetAudience).toBe('EXISTING_ONLY');

    const createdAll = await uc.createAnnouncement('admin_1', {
      sourceLocale: 'en',
      translations: { en: { title: 'Beta Welcome', content: 'Welcome!' } },
      severity: 'IMPORTANT',
      targetAudience: 'ALL',
    });
    expect(createdAll.targetAudience).toBe('ALL');

    const updated = await uc.updateAnnouncement('ann_1', {
      sourceLocale: 'en',
      translations: {
        en: { title: 'Updated', content: 'Updated body' },
      },
      severity: 'INFO',
      targetAudience: 'ALL',
      isPublished: true,
    });
    expect(updated.translations.en?.title).toBe('Updated');
    expect(updated.severity).toBe('INFO');
    expect(updated.targetAudience).toBe('ALL');

    const toggledBack = await uc.updateAnnouncement('ann_1', {
      targetAudience: 'EXISTING_ONLY',
    });
    expect(toggledBack.targetAudience).toBe('EXISTING_ONLY');

    const translated = await uc.translateAnnouncement({
      sourceLocale: 'ja',
      title: 'お知らせ',
      content: '本文',
      targetLocales: ['en', 'de', 'en'],
    });
    expect(fakeTranslator.translate).toHaveBeenCalledWith({
      sourceLocale: 'ja',
      title: 'お知らせ',
      content: '本文',
      targetLocales: ['en', 'de'],
    });
    expect(translated.translations.de?.title).toBe('Hallo Welt');

    // Validation failures (400)
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'fr',
        translations: { fr: { title: 'T', content: 'B' } },
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'ja',
        translations: [],
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'ja',
        translations: {},
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'ja',
        translations: { xx: { title: 'T', content: 'B' } },
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'ja',
        translations: { ja: 'invalid' },
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'ja',
        translations: { en: { title: 'Only EN', content: 'Body' } },
        severity: 'INFO',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 42, content: 'Body' } },
        severity: 'INFO',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'x'.repeat(121), content: 'Body' } },
        severity: 'INFO',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 123 } },
        severity: 'INFO',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 'x'.repeat(10_001) } },
        severity: 'INFO',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 'Body' } },
        severity: 'CRITICAL',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 'Body' } },
        severity: 'INFO',
        isPublished: 'true',
      }),
    ).rejects.toThrow(LoungeAdminHttpError);
    await expect(
      uc.updateAnnouncement('ann_1', { isPublished: 'no' }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 'Body' } },
        severity: 'INFO',
        targetAudience: 'INVALID',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.createAnnouncement('admin_1', {
        sourceLocale: 'en',
        translations: { en: { title: 'Valid', content: 'Body' } },
        severity: 'INFO',
        targetAudience: null,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.updateAnnouncement('ann_1', { targetAudience: 'INVALID' }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.updateAnnouncement('ann_1', { targetAudience: null }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const preserveRepo = makeRepo({
      updateAnnouncement: jest.fn(async (id: string, patch: Partial<LoungeAnnouncementDoc>) => {
        const existing = makeAnnouncement({ id, targetAudience: 'ALL' });
        return { ...existing, ...patch };
      }),
    });
    const preserveUc = new LoungeAdminUseCase(preserveRepo, fakeTranslator);
    const preserved = await preserveUc.updateAnnouncement('ann_1', { severity: 'IMPORTANT' });
    expect(preserved.targetAudience).toBe('ALL');
    expect(preserveRepo.updateAnnouncement).toHaveBeenCalledWith(
      'ann_1',
      expect.not.objectContaining({ targetAudience: expect.anything() }),
    );

    const invariantRepo = makeRepo({
      updateAnnouncement: jest
        .fn()
        .mockRejectedValue(new AnnouncementInvariantError('Translations map must include sourceLocale "ja"')),
    });
    const invariantUc = new LoungeAdminUseCase(invariantRepo, fakeTranslator);
    await expect(
      invariantUc.updateAnnouncement('ann_1', { sourceLocale: 'ja' }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      uc.translateAnnouncement({
        sourceLocale: 'ja',
        title: 'T',
        content: 'B',
        targetLocales: 'en',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.translateAnnouncement({
        sourceLocale: 'ja',
        title: 'T',
        content: 'B',
        targetLocales: [],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.translateAnnouncement({
        sourceLocale: 'ja',
        title: 'T',
        content: 'B',
        targetLocales: ['ja'],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      uc.translateAnnouncement({
        sourceLocale: 'ja',
        title: 'T',
        content: 'B',
        targetLocales: ['zz'],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const txErr = new AnnouncementTranslationError(503, 'API key missing');
    fakeTranslator.translate.mockRejectedValueOnce(txErr);
    let caughtTxErr: unknown;
    try {
      await uc.translateAnnouncement({
        sourceLocale: 'ja',
        title: 'T',
        content: 'B',
        targetLocales: ['en'],
      });
    } catch (err) {
      caughtTxErr = err;
    }
    expect(caughtTxErr).toBeInstanceOf(LoungeAdminHttpError);
    expect((caughtTxErr as LoungeAdminHttpError).statusCode).toBe(503);
    expect((caughtTxErr as LoungeAdminHttpError).cause).toBe(txErr);

    const missingRepo = makeRepo({
      deleteAnnouncement: jest.fn().mockResolvedValue(false),
      updateAnnouncement: jest.fn().mockResolvedValue(null),
    });
    const missingUc = new LoungeAdminUseCase(missingRepo, fakeTranslator);
    await expect(missingUc.deleteAnnouncement('missing')).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      missingUc.updateAnnouncement('missing', { severity: 'IMPORTANT' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  describe('loungeServiceClient', () => {
    it('acquires OIDC ID token on remote URLs and handles Headers vs record shapes', async () => {
      mockGetIdTokenClient.mockResolvedValueOnce({
        getRequestHeaders: async () => new Headers({ Authorization: 'Bearer oidc-tok' }),
      });
      const h1 = await getLoungeServiceHeaders('https://lounge.example.com/');
      expect(h1['Authorization']).toBe('Bearer oidc-tok');

      mockGetIdTokenClient.mockResolvedValueOnce({
        getRequestHeaders: async () => ({ authorization: 'Bearer oidc-lower' }),
      });
      const h2 = await getLoungeServiceHeaders('https://lounge.example.com');
      expect(h2['Authorization']).toBe('Bearer oidc-lower');

      mockGetIdTokenClient.mockRejectedValueOnce(new Error('metadata unavailable'));
      const h3 = await getLoungeServiceHeaders('https://lounge.example.com');
      expect(h3['x-batch-secret']).toBeUndefined();

      const hLocal = await getLoungeServiceHeaders('http://127.0.0.1:8083');
      expect(hLocal['x-batch-secret']).toBe('local-test-secret');
    });

    it('returns 503 when LOUNGE_BACKEND_URL is unset, 502 on network error, and logs 5xx errors', async () => {
      mutableServices.loungeBackendUrl = '   ';
      const missing = await suspendLoungeUserViaService('user_001', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      });
      expect(missing).toEqual({
        ok: false,
        statusCode: 503,
        error: 'LOUNGE_BACKEND_URL is not configured',
      });

      mutableServices.loungeBackendUrl = 'http://127.0.0.1:8083/';
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      }) as unknown as typeof fetch;
      const err500 = await unsuspendLoungeUserViaService('user_001', { adminUid: 'admin_1' });
      expect(err500).toEqual({ ok: false, statusCode: 500, error: 'HTTP 500' });

      global.fetch = jest.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')) as unknown as typeof fetch;
      const netErr = await suspendLoungeUserViaService('user_001', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      });
      expect(netErr).toEqual({ ok: false, statusCode: 502, error: 'ECONNREFUSED' });
    });
  });

  describe('LoungeAdminController', () => {
    it('routes valid requests and returns 400/401 on invalid params, bodies, or missing admin identity', async () => {
      const uc = {
        getSignupCapSettings: jest.fn().mockResolvedValue({
          overrideCap: null,
          todaySignupCount: 2,
          dateUtc: '2026-12-31',
          updatedAt: null,
          updatedBy: null,
        }),
        updateSignupCapSettings: jest.fn().mockResolvedValue({
          overrideCap: 0,
          todaySignupCount: 2,
          dateUtc: '2026-12-31',
          updatedAt: '2026-12-31T10:00:00.000Z',
          updatedBy: 'admin_1',
        }),
        listUsers: jest.fn().mockResolvedValue({ data: [], meta: {} }),
        getUserDetail: jest.fn().mockResolvedValue({ uid: 'user_001' }),
        suspendUser: jest.fn().mockResolvedValue({ uid: 'user_001' }),
        unsuspendUser: jest.fn().mockResolvedValue({ uid: 'user_001' }),
        listAnnouncements: jest.fn().mockResolvedValue({ data: [], meta: {} }),
        createAnnouncement: jest.fn().mockResolvedValue({ id: 'ann_1' }),
        updateAnnouncement: jest.fn().mockResolvedValue({ id: 'ann_1' }),
        deleteAnnouncement: jest.fn().mockResolvedValue(undefined),
        translateAnnouncement: jest.fn().mockResolvedValue({ sourceLocale: 'ja', translations: {} }),
      } as unknown as LoungeAdminUseCase;
      const ctrl = new LoungeAdminController(uc);

      const listRes = createFakeRes();
      await ctrl.listUsers(
        {
          query: { page: '2', limit: '200', status: 'suspended', tier: 'standard', search: ' @u1 ' },
        } as unknown as AuthenticatedRequest,
        listRes.res,
      );
      expect(listRes.statusCode).toBe(200);
      expect(uc.listUsers).toHaveBeenCalledWith({
        page: 2,
        limit: 100,
        status: 'SUSPENDED',
        tier: 'STANDARD',
        search: '@u1',
      });

      const badList = createFakeRes();
      await ctrl.listUsers(
        { query: { page: '0' } } as unknown as AuthenticatedRequest,
        badList.res,
      );
      expect(badList.statusCode).toBe(400);

      const badStatus = createFakeRes();
      await ctrl.listUsers(
        { query: { status: 'BOGUS' } } as unknown as AuthenticatedRequest,
        badStatus.res,
      );
      expect(badStatus.statusCode).toBe(400);

      const longSearch = createFakeRes();
      await ctrl.listUsers(
        { query: { search: 'a'.repeat(129) } } as unknown as AuthenticatedRequest,
        longSearch.res,
      );
      expect(longSearch.statusCode).toBe(400);

      const badTier = createFakeRes();
      await ctrl.listUsers(
        { query: { tier: 'PRO' } } as unknown as AuthenticatedRequest,
        badTier.res,
      );
      expect(badTier.statusCode).toBe(400);

      const detailRes = createFakeRes();
      await ctrl.getUserDetail(
        { params: { uid: 'user_001' } } as unknown as AuthenticatedRequest,
        detailRes.res,
      );
      expect(detailRes.statusCode).toBe(200);

      const badId = createFakeRes();
      await ctrl.getUserDetail(
        { params: { uid: '../bad' } } as unknown as AuthenticatedRequest,
        badId.res,
      );
      expect(badId.statusCode).toBe(400);

      const unauthSuspend = createFakeRes();
      await ctrl.suspendUser(
        { params: { uid: 'user_001' }, body: {} } as unknown as AuthenticatedRequest,
        unauthSuspend.res,
      );
      expect(unauthSuspend.statusCode).toBe(401);

      const badBodySuspend = createFakeRes();
      await ctrl.suspendUser(
        {
          user: { uid: 'admin_1' },
          params: { uid: 'user_001' },
          body: [],
        } as unknown as AuthenticatedRequest,
        badBodySuspend.res,
      );
      expect(badBodySuspend.statusCode).toBe(400);

      const okSuspend = createFakeRes();
      await ctrl.suspendUser(
        {
          user: { uid: 'admin_1' },
          params: { uid: 'user_001' },
          body: { suspensionCategory: 'TOS_VIOLATION', subscriptionAction: 'cancel_at_period_end' },
        } as unknown as AuthenticatedRequest,
        okSuspend.res,
      );
      expect(okSuspend.statusCode).toBe(200);

      const okUnsuspend = createFakeRes();
      await ctrl.unsuspendUser(
        {
          user: { uid: 'admin_1' },
          params: { uid: 'user_001' },
          body: null,
        } as unknown as AuthenticatedRequest,
        okUnsuspend.res,
      );
      expect(okUnsuspend.statusCode).toBe(200);

      const listAnn = createFakeRes();
      await ctrl.listAnnouncements(
        { query: {} } as unknown as AuthenticatedRequest,
        listAnn.res,
      );
      expect(listAnn.statusCode).toBe(200);

      const createBad = createFakeRes();
      await ctrl.createAnnouncement(
        { user: { uid: 'admin_1' }, body: 'str' } as unknown as AuthenticatedRequest,
        createBad.res,
      );
      expect(createBad.statusCode).toBe(400);

      const createOk = createFakeRes();
      await ctrl.createAnnouncement(
        { user: { uid: 'admin_1' }, body: { title: 'Hi' } } as unknown as AuthenticatedRequest,
        createOk.res,
      );
      expect(createOk.statusCode).toBe(201);

      const patchBad = createFakeRes();
      await ctrl.updateAnnouncement(
        { params: { id: 'ann_1' }, body: null } as unknown as AuthenticatedRequest,
        patchBad.res,
      );
      expect(patchBad.statusCode).toBe(400);

      const patchOk = createFakeRes();
      await ctrl.updateAnnouncement(
        { params: { id: 'ann_1' }, body: { severity: 'IMPORTANT' } } as unknown as AuthenticatedRequest,
        patchOk.res,
      );
      expect(patchOk.statusCode).toBe(200);

      const translateBad = createFakeRes();
      await ctrl.translateAnnouncement(
        { user: { uid: 'admin_1' }, body: [] } as unknown as AuthenticatedRequest,
        translateBad.res,
      );
      expect(translateBad.statusCode).toBe(400);

      const translateOk = createFakeRes();
      await ctrl.translateAnnouncement(
        {
          user: { uid: 'admin_1' },
          body: { sourceLocale: 'ja', title: 'Hi', content: 'Body', targetLocales: ['en'] },
        } as unknown as AuthenticatedRequest,
        translateOk.res,
      );
      expect(translateOk.statusCode).toBe(200);

      const delOk = createFakeRes();
      await ctrl.deleteAnnouncement(
        { params: { id: 'ann_1' } } as unknown as Request as AuthenticatedRequest,
        delOk.res,
      );
      expect(delOk.statusCode).toBe(204);

      const getCapOk = createFakeRes();
      await ctrl.getSignupCapSettings({} as unknown as AuthenticatedRequest, getCapOk.res);
      expect(getCapOk.statusCode).toBe(200);
      expect(getCapOk.body).toMatchObject({ overrideCap: null, todaySignupCount: 2 });

      const getCapErr = createFakeRes();
      (uc.getSignupCapSettings as jest.Mock).mockRejectedValueOnce(
        new LoungeAdminHttpError(500, 'read failed'),
      );
      await ctrl.getSignupCapSettings({} as unknown as AuthenticatedRequest, getCapErr.res);
      expect(getCapErr.statusCode).toBe(500);

      const patchCapUnauth = createFakeRes();
      await ctrl.updateSignupCapSettings(
        { body: { globalDailySignupCap: 0 } } as unknown as AuthenticatedRequest,
        patchCapUnauth.res,
      );
      expect(patchCapUnauth.statusCode).toBe(401);

      for (const badBody of [null, 'str', [], 42]) {
        const patchCapBad = createFakeRes();
        await ctrl.updateSignupCapSettings(
          { user: { uid: 'admin_1' }, body: badBody } as unknown as AuthenticatedRequest,
          patchCapBad.res,
        );
        expect(patchCapBad.statusCode).toBe(400);
      }

      const patchCapOk = createFakeRes();
      await ctrl.updateSignupCapSettings(
        { user: { uid: 'admin_1' }, body: { globalDailySignupCap: 0 } } as unknown as AuthenticatedRequest,
        patchCapOk.res,
      );
      expect(patchCapOk.statusCode).toBe(200);
      expect(uc.updateSignupCapSettings).toHaveBeenCalledWith('admin_1', {
        globalDailySignupCap: 0,
      });
    });
  });

  describe('LoungeAdminRepository', () => {
    it('supports listUsers filters, bounded search, exact search, and announcement CRUD/cleanup', async () => {
      const users = new Map<string, LoungeUserDoc>([
        ['u1', makeUser({ uid: 'u1', xUserId: '101', xHandle: '@alpha', status: 'ACTIVE' })],
        ['u2', makeUser({ uid: 'u2', xUserId: '102', xHandle: '@beta', status: 'SUSPENDED' })],
      ]);
      const subs = new Map<string, LoungeSubscriptionDoc>([
        ['u1', makeSub({ uid: 'u1', tier: 'STANDARD' })],
        ['u2', makeSub({ uid: 'u2', tier: 'STANDARD' })],
      ]);
      const lots = new Map<string, LoungeCreditLotDoc>([['l1', makeLot({ uid: 'u1' })]]);
      const announcements = new Map<string, LoungeAnnouncementDoc>([
        ['ann_1', makeAnnouncement()],
      ]);
      const reads = new Map<string, { announcementId: string }>([
        ['u1_ann_1', { announcementId: 'ann_1' }],
      ]);
      const runtimeSettings = new Map<string, LoungeRuntimeSettingsDoc>();
      const systemCounters = new Map<string, LoungeSystemCounterDoc>();

      const makeDocSnap = <T>(id: string, map: Map<string, T>) => ({
        id,
        exists: map.has(id),
        data: () => map.get(id),
      });

      interface FakeQuery<T> {
        where: jest.Mock<FakeQuery<T>, [string, string, unknown]>;
        orderBy: jest.Mock<FakeQuery<T>, []>;
        offset: jest.Mock<FakeQuery<T>, [number]>;
        limit: jest.Mock<FakeQuery<T>, [number]>;
        count: jest.Mock<{ get: () => Promise<{ data: () => { count: number } }> }, []>;
        get: () => Promise<{
          empty: boolean;
          size: number;
          docs: Array<{
            id: string;
            ref: { __col: string; id: string };
            exists: boolean;
            data: () => T;
          }>;
        }>;
      }

      const makeQuery = <T>(
        items: () => Array<{ id: string; data: T; ref: { __col: string; id: string } }>,
        filters: ReadonlyArray<(row: { id: string; data: T }) => boolean> = [],
        max = Infinity,
        skip = 0,
      ): FakeQuery<T> => {
        const apply = () =>
          items()
            .filter((row) => filters.every((fn) => fn(row)))
            .slice(skip, skip + max);
        return {
          where: jest.fn((field: string, op: string, val: unknown) =>
            makeQuery(
              items,
              [
                ...filters,
                (row) => {
                  const rec = row.data as Record<string, unknown>;
                  if (op === '==') return rec[field] === val;
                  if (op === 'in' && Array.isArray(val)) return val.includes(rec[field]);
                  return true;
                },
              ],
              max,
              skip,
            ),
          ),
          orderBy: jest.fn(() => makeQuery(items, filters, max, skip)),
          offset: jest.fn((n: number) => makeQuery(items, filters, max, n)),
          limit: jest.fn((n: number) => makeQuery(items, filters, n, skip)),
          count: jest.fn(() => ({
            get: async () => ({ data: () => ({ count: apply().length }) }),
          })),
          get: async () => {
            const matched = apply();
            return {
              empty: matched.length === 0,
              size: matched.length,
              docs: matched.map((m) => ({
                id: m.id,
                ref: m.ref,
                exists: true,
                data: () => m.data,
              })),
            };
          },
        };
      };

      const makeCol = <T>(name: string, map: Map<string, T>) => {
        const baseItems = () =>
          Array.from(map.entries()).map(([id, data]) => ({
            id,
            data,
            ref: { __col: name, id },
          }));
        return {
          ...makeQuery(baseItems),
          doc: jest.fn((id: string) => ({
            __col: name,
            id,
            get: async () => makeDocSnap(id, map),
            set: async (data: T) => {
              map.set(id, data);
            },
            delete: async () => {
              map.delete(id);
            },
          })),
        };
      };

      const colMap: Record<string, unknown> = {
        lounge_users: makeCol('lounge_users', users as Map<string, unknown>),
        lounge_subscriptions: makeCol('lounge_subscriptions', subs as Map<string, unknown>),
        lounge_credit_lots: makeCol('lounge_credit_lots', lots as Map<string, unknown>),
        lounge_gallery: makeCol(
          'lounge_gallery',
          new Map<string, unknown>([['g1', { uid: 'u1', unlocked: true }]]),
        ),
        lounge_announcements: makeCol('lounge_announcements', announcements as Map<string, unknown>),
        lounge_announcement_reads: makeCol('lounge_announcement_reads', reads as Map<string, unknown>),
        lounge_runtime_settings: makeCol(
          'lounge_runtime_settings',
          runtimeSettings as Map<string, unknown>,
        ),
        lounge_system_counters: makeCol(
          'lounge_system_counters',
          systemCounters as Map<string, unknown>,
        ),
      };

      const fakeFirestore = {
        collection: jest.fn((name: string) => {
          const base = colMap[name] as Record<string, unknown>;
          return {
            ...base,
            withConverter: jest.fn(() => base),
          };
        }),
        getAll: jest.fn(async (...refs: Array<{ __col: string; id: string }>) =>
          refs.map((ref) => {
            if (ref.__col === 'lounge_users') return makeDocSnap(ref.id, users);
            if (ref.__col === 'lounge_subscriptions') return makeDocSnap(ref.id, subs);
            if (ref.__col === 'lounge_runtime_settings') return makeDocSnap(ref.id, runtimeSettings);
            if (ref.__col === 'lounge_system_counters') return makeDocSnap(ref.id, systemCounters);
            return { id: ref.id, exists: false, data: () => undefined };
          }),
        ),
        runTransaction: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            get: async (ref: { get: () => Promise<unknown> }) => ref.get(),
            set: (ref: { __col: string; id: string }, data: LoungeAnnouncementDoc) => {
              if (ref.__col === 'lounge_announcements') announcements.set(ref.id, data);
            },
          };
          return fn(tx);
        }),
        batch: jest.fn(() => {
          const ops: Array<() => void> = [];
          return {
            delete: (ref: { __col: string; id: string }) => {
              ops.push(() => {
                if (ref.__col === 'lounge_announcement_reads') reads.delete(ref.id);
              });
            },
            commit: async () => {
              for (const op of ops) op();
            },
          };
        }),
      } as unknown as Firestore;

      const repo = new LoungeAdminRepository(fakeFirestore);

      expect((await repo.findUserByUid('u1'))?.uid).toBe('u1');
      expect(await repo.findUserByUid('missing')).toBeNull();
      expect((await repo.getSubscriptionsByUids([])).size).toBe(0);
      expect((await repo.getSubscriptionsByUids(['u1'])).get('u1')?.tier).toBe('STANDARD');
      expect((await repo.getActiveCreditLotsByUids([])).size).toBe(0);
      expect((await repo.getActiveCreditLotsByUids(['u1'])).get('u1')).toHaveLength(1);
      expect(await repo.listCreditLotsByUid('u1')).toHaveLength(1);
      expect(await repo.countUnlockedGalleryByUid('u1')).toBe(1);
      expect((await repo.getUnlockedGalleryCountsByUids([])).size).toBe(0);
      const batchCounts = await repo.getUnlockedGalleryCountsByUids(['u1', 'u1', 'u2']);
      expect(batchCounts.get('u1')).toBe(1);
      expect(batchCounts.get('u2')).toBe(0);
      expect(batchCounts.size).toBe(2);

      // Multi-chunk boundary (> GALLERY_COUNT_BATCH_SIZE = 20): 25 unique UIDs across 2 waves.
      const manyUids = Array.from({ length: 25 }, (_, idx) => (idx === 0 ? 'u1' : `u_${idx + 1}`));
      const manyCounts = await repo.getUnlockedGalleryCountsByUids(manyUids);
      expect(manyCounts.size).toBe(25);
      expect(manyCounts.get('u1')).toBe(1);
      expect(manyCounts.get('u_25')).toBe(0);

      const all = await repo.listUsers({ page: 1, limit: 10, status: 'ALL', tier: 'ALL' });
      expect(all.totalItems).toBe(2);
      const suspended = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'SUSPENDED',
        tier: 'ALL',
      });
      expect(suspended.users.map((u) => u.uid)).toEqual(['u2']);
      const stdAll = await repo.listUsers({ page: 1, limit: 10, status: 'ALL', tier: 'STANDARD' });
      expect(stdAll.totalItems).toBe(2);
      const stdSuspended = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'SUSPENDED',
        tier: 'STANDARD',
      });
      expect(stdSuspended.totalItems).toBe(1);
      expect(stdSuspended.users.map((u) => u.uid)).toEqual(['u2']);

      const exact = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'ALL',
        tier: 'ALL',
        search: 'alpha',
      });
      expect(exact.users.map((u) => u.uid)).toEqual(['u1']);

      const fallback = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'ALL',
        tier: 'ALL',
        search: 'user one',
      });
      expect(fallback.totalItems).toBe(2);

      // Search with `/` must not invoke doc() or crash Firestore path validation.
      const slashSearch = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'ALL',
        tier: 'ALL',
        search: 'foo/bar',
      });
      expect(slashSearch.users).toEqual([]);

      // Combined (search, tier) filters before pagination/count calculation.
      const searchFreeTier = await repo.listUsers({
        page: 1,
        limit: 10,
        status: 'ALL',
        tier: 'FREE',
        search: 'user one',
      });
      expect(searchFreeTier.totalItems).toBe(0);
      expect(searchFreeTier.users).toEqual([]);

      // filterByEffectiveTier fails fast when a matched user is missing lounge_subscriptions.
      const savedU2Sub = subs.get('u2');
      if (!savedU2Sub) {
        throw new Error('Expected seeded subscription for u2');
      }
      subs.delete('u2');
      await expect(
        repo.listUsers({
          page: 1,
          limit: 10,
          status: 'ALL',
          tier: 'FREE',
          search: 'user one',
        }),
      ).rejects.toThrow(/Missing lounge_subscriptions invariant for user "u2"/);
      subs.set('u2', savedU2Sub);

      // Out-of-range page clamps back to the last non-empty page.
      const clampedUsers = await repo.listUsers({
        page: 5,
        limit: 1,
        status: 'ALL',
        tier: 'ALL',
      });
      expect(clampedUsers.users).toHaveLength(1);
      expect(clampedUsers.totalItems).toBe(2);

      const createdAnn = await repo.createAnnouncement(makeAnnouncement({ id: 'ann_2' }));
      expect((await repo.findAnnouncementById(createdAnn.id))?.id).toBe('ann_2');
      expect((await repo.listAnnouncements({ page: 5, limit: 1 })).items).toHaveLength(1);
      expect((await repo.listAnnouncements({ page: 1, limit: 10 })).totalItems).toBe(2);
      expect(
        (
          await repo.updateAnnouncement('ann_2', {
            translations: { en: { title: 'Edited', content: 'Edited body' } },
            updatedAt: '2026-12-27T00:00:00.000Z',
          })
        )?.translations.en?.title,
      ).toBe('Edited');
      await expect(
        repo.updateAnnouncement('ann_2', {
          sourceLocale: 'ja',
          updatedAt: '2026-12-27T00:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(AnnouncementInvariantError);
      expect(
        await repo.updateAnnouncement('ann_missing', { updatedAt: '2026-12-27T00:00:00.000Z' }),
      ).toBeNull();
      expect(await repo.deleteAnnouncement('ann_missing')).toBe(false);
      expect(await repo.deleteAnnouncement('ann_1')).toBe(true);
      expect(reads.size).toBe(0);

      // Runtime sign-up cap settings & daily counter batch read (#670)
      const getAllMock = fakeFirestore.getAll as jest.Mock;
      getAllMock.mockClear();
      expect(await repo.getSignupCapSettings('2026-12-31')).toEqual({
        settings: null,
        todaySignupCount: 0,
      });
      expect(getAllMock).toHaveBeenCalledTimes(1);

      await expect(repo.getSignupCapSettings('2026/12/31')).rejects.toThrow(/Invalid UTC date/);

      const savedSettings = await repo.updateSignupCapSettings(
        25,
        'admin_1',
        '2026-12-31T10:00:00.000Z',
      );
      expect(savedSettings).toEqual({
        id: 'global',
        globalDailySignupCap: 25,
        updatedAt: '2026-12-31T10:00:00.000Z',
        updatedBy: 'admin_1',
      });
      systemCounters.set('daily_signups_2026-12-31', {
        id: 'daily_signups_2026-12-31',
        dateUtc: '2026-12-31',
        count: 14,
        updatedAt: '2026-12-31T09:59:00.000Z',
        expireAt: '2027-01-30T09:59:00.000Z',
      });
      getAllMock.mockClear();
      expect(await repo.getSignupCapSettings('2026-12-31')).toEqual({
        settings: savedSettings,
        todaySignupCount: 14,
      });
      expect(getAllMock).toHaveBeenCalledTimes(1);
    });
  });
});
