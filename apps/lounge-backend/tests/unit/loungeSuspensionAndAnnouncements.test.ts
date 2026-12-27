import type { Firestore } from '@google-cloud/firestore';
import {
  LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS,
  LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  projectEffectiveLoungeQuota,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementReadDoc,
  type LoungeCreditLotDoc,
  type LoungeSubscriptionDoc,
  type LoungeUserDoc,
} from '@rebecca/types';
import {
  assertActiveLoungeUserStatus,
  assertRegisteredNonDeletingUserStatus,
} from '../../src/domain/loungeAccessPolicy';
import {
  isUserDeletionHeld,
  isUserDisputeSuspension,
  toPublicLoungeUser,
} from '../../src/domain/loungeUser.domain';
import { LoungeAnnouncementUseCase } from '../../src/features/announcements/usecases/loungeAnnouncement.usecase';
import { LoungeInternalAdminUseCase } from '../../src/features/internalAdmin/usecases/loungeInternalAdmin.usecase';
import {
  parseAndValidateInternalSuspendRequest,
  parseAndValidateInternalUnsuspendRequest,
  parseAndValidateTargetUid,
} from '../../src/features/internalAdmin/validators/loungeInternalAdmin.validator';
import { LoungeAuthError, LoungeConflictError, LoungeHttpError, LoungeValidationError } from '../../src/utils/errors';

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
    lastLoginAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeSub(overrides: Partial<LoungeSubscriptionDoc> = {}): LoungeSubscriptionDoc {
  return {
    uid: 'user_001',
    tier: 'STANDARD',
    status: 'ACTIVE',
    dailyTurnQuota: 50,
    dailyRemainingTurns: 40,
    purchasedRemainingTurns: 100,
    remainingChatTurns: 140,
    earliestLotExpiresAt: '2027-02-01T00:00:00.000Z',
    lastDailyResetAt: '2026-12-26T15:00:00.000Z',
    lastQuotaResetTimezone: 'Asia/Tokyo',
    nextDailyResetAt: '2026-12-27T15:00:00.000Z',
    currentPeriodEnd: '2027-01-26T00:00:00.000Z',
    trialTicketUsed: true,
    cancelAtPeriodEnd: false,
    todaysConsumedDailyTurns: 10,
    stripeCustomerId: 'cus_test_001',
    stripeSubscriptionId: 'sub_test_001',
    updatedAt: '2026-12-26T15:00:00.000Z',
    ...overrides,
  };
}

describe('projectEffectiveLoungeQuota (shared @rebecca/types read-only projection)', () => {
  const activeLot: LoungeCreditLotDoc = {
    id: 'lot_1',
    uid: 'user_001',
    productId: 'CHARGE_TICKET_100',
    isPaid: true,
    initialTurns: 100,
    remainingTurns: 80,
    currency: 'JPY',
    unitAmount: 500,
    status: 'ACTIVE',
    purchasedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-01-30T00:00:00.000Z',
  };

  it('returns active projected quota when reset and period end are in the future', () => {
    const projected = projectEffectiveLoungeQuota(
      makeSub(),
      [activeLot],
      new Date('2026-12-27T05:00:00.000Z'),
    );
    expect(projected.tier).toBe('STANDARD');
    expect(projected.status).toBe('ACTIVE');
    expect(projected.dailyRemainingTurns).toBe(40);
    expect(projected.purchasedRemainingTurns).toBe(80);
    expect(projected.remainingChatTurns).toBe(120);
  });

  it('transitions CANCELING subscription past currentPeriodEnd and resets daily quota read-only', () => {
    const expiredLot: LoungeCreditLotDoc = {
      ...activeLot,
      id: 'lot_exp',
      expiresAt: '2026-12-20T00:00:00.000Z',
    };
    const sub = makeSub({
      status: 'CANCELING',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-12-25T00:00:00.000Z',
      nextDailyResetAt: '2026-12-26T15:00:00.000Z',
      todaysConsumedDailyTurns: 5,
    });
    const projected = projectEffectiveLoungeQuota(
      sub,
      [expiredLot],
      new Date('2026-12-27T05:00:00.000Z'),
    );
    expect(projected.tier).toBe('FREE');
    expect(projected.status).toBe('CANCELED');
    expect(projected.cancelAtPeriodEnd).toBe(false);
    expect(projected.dailyTurnQuota).toBe(3);
    expect(projected.dailyRemainingTurns).toBe(3);
    expect(projected.purchasedRemainingTurns).toBe(0);
    expect(projected.remainingChatTurns).toBe(3);
    // Input sub must never be mutated
    expect(sub.status).toBe('CANCELING');
  });
});

describe('loungeUser.domain & two-tier access guards', () => {
  it('strips internal-only suspension metadata from toPublicLoungeUser and exposes safe flags', () => {
    const suspended = makeUser({
      status: 'SUSPENDED',
      suspendedAt: '2026-12-27T00:00:00.000Z',
      suspendedBy: 'admin_uid_1',
      suspensionCategory: 'TOS_VIOLATION',
      suspensionSource: 'ADMIN',
      suspensionReason: 'Internal note never exposed',
      deletionHoldUntil: '2027-03-27T00:00:00.000Z',
      unlockedGalleryCount: 7,
    });
    const pub = toPublicLoungeUser(suspended);
    expect(pub.status).toBe('SUSPENDED');
    expect(pub.suspensionCategory).toBe('TOS_VIOLATION');
    expect(pub.isDisputeSuspension).toBe(false);
    expect(pub.deletionHeld).toBe(false);
    expect('suspendedBy' in pub).toBe(false);
    expect('suspensionReason' in pub).toBe(false);
    expect('deletionHoldUntil' in pub).toBe(false);
    expect('unlockedGalleryCount' in pub).toBe(false);
  });

  it('flags dispute suspension and deletion hold accurately', () => {
    const dispute = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
    });
    const compliance = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'COMPLIANCE_INVESTIGATION',
      suspensionSource: 'ADMIN',
    });
    expect(isUserDisputeSuspension(dispute)).toBe(true);
    expect(isUserDeletionHeld(dispute)).toBe(true);
    expect(isUserDisputeSuspension(compliance)).toBe(false);
    expect(isUserDeletionHeld(compliance)).toBe(true);
  });

  it('allows SUSPENDED in Tier 1 guard and blocks with ACCOUNT_SUSPENDED in Tier 2 guard', () => {
    const suspended = makeUser({ status: 'SUSPENDED' });
    const deleting = makeUser({ status: 'DELETING' });
    expect(assertRegisteredNonDeletingUserStatus(suspended).uid).toBe('user_001');
    expect(() => assertRegisteredNonDeletingUserStatus(deleting)).toThrow(
      expect.objectContaining({ statusCode: 403, code: LOUNGE_ERROR_CODE_ACCOUNT_DELETING }),
    );
    expect(() => assertActiveLoungeUserStatus(suspended)).toThrow(
      expect.objectContaining({ statusCode: 403, code: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED }),
    );
  });
});

describe('loungeInternalAdmin validators and fail-closed usecase', () => {
  it('validates target UID, suspension reason boundary (300/301), and strips control chars', () => {
    expect(parseAndValidateTargetUid('user_abc-123')).toBe('user_abc-123');
    expect(() => parseAndValidateTargetUid('../bad')).toThrow(LoungeValidationError);

    const exact = 'a'.repeat(LOUNGE_SUSPENSION_REASON_MAX_LENGTH);
    const valid = parseAndValidateInternalSuspendRequest({
      adminUid: 'admin_1',
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
      reason: `line1\r\nline2`,
    });
    expect(valid.reason).toBe('line1 line2');
    expect(
      parseAndValidateInternalSuspendRequest({
        adminUid: 'admin_1',
        suspensionCategory: 'DISPUTE_HOLD',
        subscriptionAction: 'cancel_immediately',
        reason: exact,
      }).reason,
    ).toHaveLength(300);
    expect(() =>
      parseAndValidateInternalSuspendRequest({
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
        reason: 'a'.repeat(LOUNGE_SUSPENSION_REASON_MAX_LENGTH + 1),
      }),
    ).toThrow(LoungeValidationError);
    expect(
      parseAndValidateInternalUnsuspendRequest({ adminUid: 'admin_1', confirmDisputeOverride: true }),
    ).toEqual({ adminUid: 'admin_1', confirmDisputeOverride: true });
  });

  function createFakeFirestore(initialUser: LoungeUserDoc | null, initialSub: LoungeSubscriptionDoc | null) {
    let user = initialUser ? { ...initialUser } : null;
    let sub = initialSub ? { ...initialSub } : null;
    const makeDocRef = (kind: 'user' | 'sub') => ({
      __kind: kind,
      get: async () => {
        const data = kind === 'user' ? user : sub;
        return { exists: data !== null, data: () => (data ? { ...data } : undefined) };
      },
    });
    const fakeFirestore = {
      runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        const tx = {
          get: async (ref: ReturnType<typeof makeDocRef>) => ref.get(),
          set: (ref: ReturnType<typeof makeDocRef>, data: unknown) => {
            if (ref.__kind === 'user') user = data as LoungeUserDoc;
            else sub = data as LoungeSubscriptionDoc;
          },
        };
        return fn(tx);
      },
    } as unknown as Firestore;
    const collections = {
      loungeUsers: { doc: () => makeDocRef('user') },
      loungeSubscriptions: { doc: () => makeDocRef('sub') },
    } as never;
    return {
      fakeFirestore,
      collections,
      getUser: () => user,
      getSub: () => sub,
    };
  }

  it('fails closed with 502 and leaves user ACTIVE if Stripe cancellation fails', async () => {
    const store = createFakeFirestore(makeUser(), makeSub());
    const stripe = {
      cancelSubscriptionAtPeriodEnd: jest.fn().mockRejectedValue(new Error('stripe down')),
      cancelSubscriptionImmediately: jest.fn(),
    };
    const uc = new LoungeInternalAdminUseCase(store.fakeFirestore, store.collections, stripe);
    await expect(
      uc.suspendUser('user_001', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'STRIPE_CANCELLATION_FAILED' });
    expect(store.getUser()?.status).toBe('ACTIVE');
  });

  it('stops Stripe auto-renewal before suspending and omits deletionHoldUntil for TOS_VIOLATION', async () => {
    const store = createFakeFirestore(makeUser(), makeSub());
    const stripe = {
      cancelSubscriptionAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
      cancelSubscriptionImmediately: jest.fn(),
    };
    const uc = new LoungeInternalAdminUseCase(store.fakeFirestore, store.collections, stripe);
    const res = await uc.suspendUser('user_001', {
      adminUid: 'admin_1',
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
      reason: 'Abusive spam',
    });
    expect(stripe.cancelSubscriptionAtPeriodEnd).toHaveBeenCalledWith('sub_test_001');
    expect(res.status).toBe('SUSPENDED');
    expect(res.deletionHoldUntil).toBeUndefined();
    expect(store.getSub()?.cancelAtPeriodEnd).toBe(true);
    expect(store.getSub()?.status).toBe('CANCELING');
  });

  it('requires confirmDisputeOverride when unsuspending STRIPE_DISPUTE account', async () => {
    const store = createFakeFirestore(
      makeUser({
        status: 'SUSPENDED',
        suspensionSource: 'STRIPE_DISPUTE',
        suspensionCategory: 'DISPUTE_HOLD',
        deletionHoldUntil: '2027-03-27T00:00:00.000Z',
      }),
      makeSub(),
    );
    const stripe = {
      cancelSubscriptionAtPeriodEnd: jest.fn(),
      cancelSubscriptionImmediately: jest.fn(),
    };
    const uc = new LoungeInternalAdminUseCase(store.fakeFirestore, store.collections, stripe);
    await expect(uc.unsuspendUser('user_001', { adminUid: 'admin_1' })).rejects.toThrow(
      LoungeConflictError,
    );
    const restored = await uc.unsuspendUser('user_001', {
      adminUid: 'admin_1',
      confirmDisputeOverride: true,
    });
    expect(restored.status).toBe('ACTIVE');
    expect(store.getUser()?.suspensionSource).toBeUndefined();
    expect(store.getUser()?.deletionHoldUntil).toBeUndefined();
  });
});

describe('LoungeAnnouncementUseCase (Tier 1 access & validation)', () => {
  const sampleAnn: LoungeAnnouncementDoc = {
    id: 'ann_1',
    title: 'Maintenance Notice',
    content: 'Scheduled maintenance tonight.',
    severity: 'IMPORTANT',
    contentLocale: 'en',
    isPublished: true,
    publishedAt: '2026-12-27T00:00:00.000Z',
    createdAt: '2026-12-27T00:00:00.000Z',
    updatedAt: '2026-12-27T00:00:00.000Z',
  };
  const fakeRepo = {
    listPublishedForUser: jest.fn().mockResolvedValue({
      data: [{ ...sampleAnn, isRead: false, readAt: null }],
      meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      unreadCount: 1,
    }),
    listUnreadForUser: jest.fn().mockResolvedValue({
      items: [{ ...sampleAnn, isRead: false, readAt: null }],
      unreadCount: 1,
    }),
    markRead: jest.fn().mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z' }),
    markManyRead: jest.fn().mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z', markedIds: ['ann_1'] }),
    deleteAllUserAnnouncementReads: jest.fn().mockResolvedValue(undefined),
  };

  it('allows SUSPENDED users to read and acknowledge announcements', async () => {
    const authRepo = {
      findUserByUid: jest.fn().mockResolvedValue(makeUser({ status: 'SUSPENDED' })),
    } as never;
    const uc = new LoungeAnnouncementUseCase(fakeRepo, authRepo, {
      phase2EeaEnabled: false,
      allowDefaultGeoFallback: true,
    });
    const unread = await uc.listUnreadAnnouncements('user_001');
    expect(unread.unreadCount).toBe(1);
    const marked = await uc.markAnnouncementRead('user_001', 'ann_1');
    expect(marked.readAt).toBe('2026-12-27T01:00:00.000Z');
  });

  it('rejects DELETING users and enforces batch size bounds', async () => {
    const deletingAuth = {
      findUserByUid: jest.fn().mockResolvedValue(makeUser({ status: 'DELETING' })),
    } as never;
    const ucDeleting = new LoungeAnnouncementUseCase(fakeRepo, deletingAuth, {
      phase2EeaEnabled: false,
      allowDefaultGeoFallback: true,
    });
    await expect(ucDeleting.listAnnouncements('user_001')).rejects.toThrow(LoungeAuthError);

    const activeAuth = {
      findUserByUid: jest.fn().mockResolvedValue(makeUser({ status: 'ACTIVE' })),
    } as never;
    const ucActive = new LoungeAnnouncementUseCase(fakeRepo, activeAuth, {
      phase2EeaEnabled: false,
      allowDefaultGeoFallback: true,
    });
    await expect(ucActive.markAnnouncementsReadBatch('user_001', [])).rejects.toThrow(
      LoungeValidationError,
    );
    const overMax = Array.from(
      { length: LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS + 1 },
      (_, idx) => `ann_${idx}`,
    );
    await expect(ucActive.markAnnouncementsReadBatch('user_001', overMax)).rejects.toThrow(
      LoungeValidationError,
    );
  });

  it('validates read doc structure cleanly', () => {
    const receipt: LoungeAnnouncementReadDoc = {
      id: 'user_001_ann_1',
      uid: 'user_001',
      announcementId: 'ann_1',
      readAt: '2026-12-27T01:00:00.000Z',
    };
    expect(receipt.id).toBe(`${receipt.uid}_${receipt.announcementId}`);
    expect(LoungeHttpError.name).toBe('LoungeHttpError');
  });
});
