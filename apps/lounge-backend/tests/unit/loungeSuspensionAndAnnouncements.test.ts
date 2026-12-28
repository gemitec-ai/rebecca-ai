import { Timestamp, type Firestore } from '@google-cloud/firestore';
import {
  LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS,
  LOUNGE_ERROR_CODE_ACCOUNT_DELETION_HELD,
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
import { LoungeAccountUseCase } from '../../src/features/account/usecases/loungeAccount.usecase';
import { LoungeAnnouncementRepository } from '../../src/features/announcements/repositories/loungeAnnouncement.repository';
import { LoungeAnnouncementUseCase } from '../../src/features/announcements/usecases/loungeAnnouncement.usecase';
import { LoungeInternalAdminRepository } from '../../src/features/internalAdmin/repositories/loungeInternalAdmin.repository';
import { LoungeInternalAdminUseCase } from '../../src/features/internalAdmin/usecases/loungeInternalAdmin.usecase';
import {
  parseAndValidateInternalSuspendRequest,
  parseAndValidateInternalUnsuspendRequest,
  parseAndValidateTargetUid,
} from '../../src/features/internalAdmin/validators/loungeInternalAdmin.validator';
import {
  LoungeAuthError,
  LoungeConflictError,
  LoungeHttpError,
  LoungeNotFoundError,
  LoungeValidationError,
} from '../../src/utils/errors';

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

  it('flags dispute suspension and deletion hold accurately including deletionHoldUntil boundaries', () => {
    const now = new Date('2026-12-27T07:00:00.000Z');
    const disputeFuture = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: '2026-12-27T07:00:01.000Z',
    });
    const disputeNoExpiry = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
    });
    const disputeInvalidExpiry = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: 'not-a-valid-date',
    });
    const disputeExactBoundary = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: '2026-12-27T07:00:00.000Z',
    });
    const disputeExpired = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: '2026-12-27T06:59:59.000Z',
    });
    const complianceActive = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'COMPLIANCE_INVESTIGATION',
      suspensionSource: 'ADMIN',
      deletionHoldUntil: '2027-01-10T00:00:00.000Z',
    });
    const complianceExpired = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'COMPLIANCE_INVESTIGATION',
      suspensionSource: 'ADMIN',
      deletionHoldUntil: '2026-12-01T00:00:00.000Z',
    });

    expect(isUserDisputeSuspension(disputeFuture)).toBe(true);
    expect(isUserDeletionHeld(disputeFuture, now)).toBe(true);
    expect(isUserDeletionHeld(disputeNoExpiry, now)).toBe(true);
    expect(isUserDeletionHeld(disputeInvalidExpiry, now)).toBe(true);
    expect(isUserDeletionHeld(disputeExactBoundary, now)).toBe(false);
    expect(isUserDeletionHeld(disputeExpired, now)).toBe(false);
    expect(toPublicLoungeUser(disputeFuture, now).deletionHeld).toBe(true);
    expect(toPublicLoungeUser(disputeExpired, now).deletionHeld).toBe(false);

    expect(isUserDisputeSuspension(complianceActive)).toBe(false);
    expect(isUserDeletionHeld(complianceActive, now)).toBe(true);
    expect(isUserDeletionHeld(complianceExpired, now)).toBe(false);
    expect(isUserDeletionHeld(makeUser({ status: 'ACTIVE' }), now)).toBe(false);
  });

  it('allows SUSPENDED users to re-consent and lift expired holds on withdrawal with correct riskStatus', async () => {
    const expiredDisputeUser = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: '2020-01-01T00:00:00.000Z',
    });
    const expiredComplianceUser = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'COMPLIANCE_INVESTIGATION',
      suspensionSource: 'ADMIN',
      deletionHoldUntil: '2020-01-01T00:00:00.000Z',
    });
    const activeDisputeUser = makeUser({
      status: 'SUSPENDED',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      deletionHoldUntil: '2099-01-01T00:00:00.000Z',
    });

    const buildAccountUc = (user: LoungeUserDoc | null) => {
      const recordSuspendedBlockedTrialGrant = jest.fn().mockResolvedValue(undefined);
      const updateUserDisclaimerConsent = jest
        .fn()
        .mockImplementation(async (_uid, consent) => ({ ...(user as LoungeUserDoc), disclaimerConsent: consent }));
      const authRepo = {
        findUserByUid: jest.fn().mockResolvedValue(user),
        updateUserDisclaimerConsent,
        recordSuspendedBlockedTrialGrant,
        updateUserStatus: jest.fn().mockResolvedValue(undefined),
        revokeSession: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      };
      const accountRepo = {
        getSubscriptionDocByUid: jest.fn().mockResolvedValue(null),
        deleteSubscription: jest.fn().mockResolvedValue(undefined),
      };
      const galleryRepo = { deleteAllUserGalleryItems: jest.fn().mockResolvedValue(undefined) };
      const sessionRepo = { deleteAllUserSessionData: jest.fn().mockResolvedValue(undefined) };
      const stripeCleanup = { cancelAndDeleteCustomer: jest.fn().mockResolvedValue(undefined) };
      const uc = new LoungeAccountUseCase(
        authRepo as never,
        accountRepo as never,
        galleryRepo as never,
        sessionRepo as never,
        '1.0.0',
        stripeCleanup as never,
        {
          displayName: 'Rebecca',
          englishName: 'Rebecca',
          brandName: 'Rebecca AI',
          avatarPath: 'a',
          chatIconPath: 'b',
          emotionAvatarPaths: {
            NEUTRAL: 'a',
            HAPPY: 'a',
            TEASING: 'a',
            SHY: 'a',
            EXCITED: 'a',
            THOUGHTFUL: 'a',
            SURPRISED: 'a',
          },
        },
        2,
        false,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );
      return { uc, authRepo };
    };

    const reconsentCase = buildAccountUc(expiredDisputeUser);
    const updated = await reconsentCase.uc.updateDisclaimerConsent('user_001', {
      disclaimerConsent: {
        disclaimerVersion: 2,
        agreedToGeminiTrainingUsage: true,
        agreedToZeroPiiProhibition: true,
        agreedToOneWayMemoryIsolation: true,
        agreedToNonEeaEligibility: true,
        scrolledToBottomAt: '2026-12-27T00:00:00.000Z',
        consentedAt: '2026-12-27T00:00:05.000Z',
      },
    });
    expect(updated.disclaimerConsent.disclaimerVersion).toBe(2);

    const deletingCase = buildAccountUc(makeUser({ status: 'DELETING' }));
    await expect(
      deletingCase.uc.updateDisclaimerConsent('user_001', {
        disclaimerConsent: {
          disclaimerVersion: 2,
          agreedToGeminiTrainingUsage: true,
          agreedToZeroPiiProhibition: true,
          agreedToOneWayMemoryIsolation: true,
          agreedToNonEeaEligibility: true,
          scrolledToBottomAt: '2026-12-27T00:00:00.000Z',
          consentedAt: '2026-12-27T00:00:05.000Z',
        },
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: LOUNGE_ERROR_CODE_ACCOUNT_DELETING });

    const confirmDelete = {
      confirmedIrreversibleDeletion: true,
      confirmedNoRefundForRemainingTurns: true,
    };

    const activeHeld = buildAccountUc(activeDisputeUser);
    await expect(activeHeld.uc.deleteAccount('user_001', confirmDelete)).rejects.toMatchObject({
      statusCode: 403,
      code: LOUNGE_ERROR_CODE_ACCOUNT_DELETION_HELD,
    });

    const disputeLifted = buildAccountUc(expiredDisputeUser);
    await disputeLifted.uc.deleteAccount('user_001', confirmDelete);
    expect(disputeLifted.authRepo.recordSuspendedBlockedTrialGrant).toHaveBeenCalledWith(
      '100001',
      expect.any(Date),
      'DISPUTE_BLOCKED',
    );

    const complianceLifted = buildAccountUc(expiredComplianceUser);
    await complianceLifted.uc.deleteAccount('user_001', confirmDelete);
    expect(complianceLifted.authRepo.recordSuspendedBlockedTrialGrant).toHaveBeenCalledWith(
      '100001',
      expect.any(Date),
      'SUSPENDED_BLOCKED',
    );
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

  function makeUseCase(
    initialUser: LoungeUserDoc | null,
    initialSub: LoungeSubscriptionDoc | null,
    stripeOverrides: {
      cancelSubscriptionAtPeriodEnd?: jest.Mock;
      cancelSubscriptionImmediately?: jest.Mock;
    } = {},
  ) {
    const store = createFakeFirestore(initialUser, initialSub);
    const repo = new LoungeInternalAdminRepository(store.fakeFirestore, store.collections);
    const stripe = {
      cancelSubscriptionAtPeriodEnd:
        stripeOverrides.cancelSubscriptionAtPeriodEnd ?? jest.fn().mockResolvedValue(undefined),
      cancelSubscriptionImmediately:
        stripeOverrides.cancelSubscriptionImmediately ?? jest.fn().mockResolvedValue(undefined),
    };
    const uc = new LoungeInternalAdminUseCase(repo, stripe);
    return { ...store, repo, stripe, uc };
  }

  it('fails closed with 502 and leaves user ACTIVE if Stripe cancellation fails', async () => {
    const { uc, getUser } = makeUseCase(makeUser(), makeSub(), {
      cancelSubscriptionAtPeriodEnd: jest.fn().mockRejectedValue(new Error('stripe down')),
    });
    await expect(
      uc.suspendUser('user_001', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'STRIPE_CANCELLATION_FAILED' });
    expect(getUser()?.status).toBe('ACTIVE');
  });

  it('stops Stripe auto-renewal before suspending and omits deletionHoldUntil for TOS_VIOLATION', async () => {
    const { uc, stripe, getSub } = makeUseCase(makeUser(), makeSub());
    const res = await uc.suspendUser('user_001', {
      adminUid: 'admin_1',
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
      reason: 'Abusive spam',
    });
    expect(stripe.cancelSubscriptionAtPeriodEnd).toHaveBeenCalledWith('sub_test_001');
    expect(res.status).toBe('SUSPENDED');
    expect(res.alreadyApplied).toBe(false);
    expect(res.deletionHoldUntil).toBeUndefined();
    expect(getSub()?.cancelAtPeriodEnd).toBe(true);
    expect(getSub()?.status).toBe('CANCELING');

    // Re-suspending an already-suspended account without Stripe action is idempotent.
    const idempotentRes = await uc.suspendUser('user_001', {
      adminUid: 'admin_2',
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
    });
    expect(idempotentRes.alreadyApplied).toBe(true);
  });

  it('cancels subscription immediately, downgrades to FREE daily quota, and sets 90-day hold for DISPUTE_HOLD', async () => {
    const { uc, stripe, getSub, getUser } = makeUseCase(
      makeUser(),
      makeSub({ status: 'CANCELING', cancelAtPeriodEnd: true, todaysConsumedDailyTurns: 1 }),
    );
    const res = await uc.suspendUser('user_001', {
      adminUid: 'admin_1',
      suspensionCategory: 'DISPUTE_HOLD',
      subscriptionAction: 'cancel_immediately',
      reason: 'Chargeback review',
    });
    expect(stripe.cancelSubscriptionImmediately).toHaveBeenCalledWith('sub_test_001');
    expect(res.deletionHoldUntil).toBeDefined();
    expect(getUser()?.deletionHoldUntil).toBe(res.deletionHoldUntil);
    expect(getSub()?.tier).toBe('FREE');
    expect(getSub()?.status).toBe('CANCELED');
    expect(getSub()?.cancelAtPeriodEnd).toBe(false);
    expect(getSub()?.dailyTurnQuota).toBe(3);
    expect(getSub()?.dailyRemainingTurns).toBe(2);
    expect(getSub()?.remainingChatTurns).toBe(102);
  });

  it('rejects missing users with 404 and DELETING users with 409', async () => {
    const missing = makeUseCase(null, null);
    await expect(
      missing.uc.suspendUser('user_missing', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      }),
    ).rejects.toThrow(LoungeNotFoundError);
    await expect(missing.uc.unsuspendUser('user_missing', { adminUid: 'admin_1' })).rejects.toThrow(
      LoungeNotFoundError,
    );

    const deleting = makeUseCase(makeUser({ status: 'DELETING' }), makeSub());
    await expect(
      deleting.uc.suspendUser('user_001', {
        adminUid: 'admin_1',
        suspensionCategory: 'TOS_VIOLATION',
        subscriptionAction: 'cancel_at_period_end',
      }),
    ).rejects.toThrow(LoungeConflictError);
    await expect(deleting.uc.unsuspendUser('user_001', { adminUid: 'admin_1' })).rejects.toThrow(
      LoungeConflictError,
    );
  });

  it('requires confirmDisputeOverride when unsuspending STRIPE_DISPUTE account and is idempotent once ACTIVE', async () => {
    const { uc, getUser } = makeUseCase(
      makeUser({
        status: 'SUSPENDED',
        suspensionSource: 'STRIPE_DISPUTE',
        suspensionCategory: 'DISPUTE_HOLD',
        deletionHoldUntil: '2027-03-27T00:00:00.000Z',
      }),
      makeSub(),
    );
    await expect(uc.unsuspendUser('user_001', { adminUid: 'admin_1' })).rejects.toThrow(
      LoungeConflictError,
    );
    const restored = await uc.unsuspendUser('user_001', {
      adminUid: 'admin_1',
      confirmDisputeOverride: true,
    });
    expect(restored.status).toBe('ACTIVE');
    expect(restored.alreadyApplied).toBe(false);
    expect(getUser()?.suspensionSource).toBeUndefined();
    expect(getUser()?.deletionHoldUntil).toBeUndefined();

    const idempotent = await uc.unsuspendUser('user_001', { adminUid: 'admin_1' });
    expect(idempotent.alreadyApplied).toBe(true);
  });
});

describe('LoungeAnnouncementUseCase (Tier 1 access & validation)', () => {
  const sampleAnn: LoungeAnnouncementDoc = {
    id: 'ann_1',
    sourceLocale: 'ja',
    translations: {
      ja: {
        title: 'メンテナンスのお知らせ',
        content: '今夜定期メンテナンスを実施します。',
      },
      en: {
        title: 'Maintenance Notice',
        content: 'Scheduled maintenance tonight.',
      },
      th: {
        title: 'แจ้งปิดปรับปรุงระบบ',
        content: 'จะมีการปิดปรับปรุงระบบคืนนี้',
      },
    },
    severity: 'IMPORTANT',
    targetAudience: 'EXISTING_ONLY',
    isPublished: true,
    publishedAt: '2026-12-27T00:00:00.000Z',
    createdAt: '2026-12-27T00:00:00.000Z',
    updatedAt: '2026-12-27T00:00:00.000Z',
  };
  const fakeRepo = {
    listPublishedForUser: jest.fn().mockResolvedValue({
      data: [
        {
          id: sampleAnn.id,
          title: 'Maintenance Notice',
          content: 'Scheduled maintenance tonight.',
          severity: sampleAnn.severity,
          contentLocale: 'en',
          publishedAt: sampleAnn.publishedAt,
          isRead: false,
          readAt: null,
        },
      ],
      meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      unreadCount: 1,
    }),
    listUnreadForUser: jest.fn().mockResolvedValue({
      items: [
        {
          id: sampleAnn.id,
          title: 'Maintenance Notice',
          content: 'Scheduled maintenance tonight.',
          severity: sampleAnn.severity,
          contentLocale: 'en',
          publishedAt: sampleAnn.publishedAt,
          isRead: false,
          readAt: null,
        },
      ],
      unreadCount: 1,
    }),
    markRead: jest.fn().mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z' }),
    markManyRead: jest.fn().mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z', markedIds: ['ann_1'] }),
    deleteAllUserAnnouncementReads: jest.fn().mockResolvedValue(undefined),
  };

  it('allows SUSPENDED users to read and acknowledge announcements and passes user language', async () => {
    const authRepo = {
      findUserByUid: jest.fn().mockResolvedValue(makeUser({ status: 'SUSPENDED', language: 'th' })),
    } as never;
    const uc = new LoungeAnnouncementUseCase(fakeRepo, authRepo, {
      phase2EeaEnabled: false,
      allowDefaultGeoFallback: true,
    });
    const unread = await uc.listUnreadAnnouncements('user_001');
    expect(unread.unreadCount).toBe(1);
    expect(fakeRepo.listUnreadForUser).toHaveBeenCalledWith(
      'user_001',
      expect.any(String),
      'th',
    );
    await uc.listAnnouncements('user_001', { page: 1, limit: 10 });
    expect(fakeRepo.listPublishedForUser).toHaveBeenCalledWith(
      'user_001',
      expect.any(String),
      'th',
      { page: 1, limit: 10 },
    );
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

  it('passes a Firestore Timestamp and resolves preferred -> en -> sourceLocale content in listUnreadForUser', async () => {
    const jaOnlyAnn: LoungeAnnouncementDoc = {
      ...sampleAnn,
      id: 'ann_ja_only',
      translations: {
        ja: { title: '日本語のみ', content: '本文' },
      },
    };
    const whereCalls: Array<[string, string, unknown]> = [];
    const fakeQuery: {
      where: jest.Mock;
      orderBy: jest.Mock;
      limit: jest.Mock;
      get: jest.Mock;
    } = {
      where: jest.fn((field: string, op: string, value: unknown) => {
        whereCalls.push([field, op, value]);
        return fakeQuery;
      }),
      orderBy: jest.fn(() => fakeQuery),
      limit: jest.fn(() => fakeQuery),
      get: jest.fn().mockResolvedValue({
        docs: [{ data: () => sampleAnn }, { data: () => jaOnlyAnn }],
      }),
    };
    const fakeFirestore = {
      getAll: jest.fn().mockResolvedValue([
        { exists: false, data: () => undefined },
        { exists: false, data: () => undefined },
      ]),
    } as unknown as Firestore;
    const repo = new LoungeAnnouncementRepository(fakeFirestore, {
      loungeAnnouncements: fakeQuery as never,
      loungeAnnouncementReads: { doc: jest.fn((id: string) => ({ id })) } as never,
    });

    const now = new Date('2026-12-27T07:00:00.000Z');
    const createdBeforeWindow = '2026-01-01T00:00:00.000Z';
    const expectedWindowMs = now.getTime() - 90 * 24 * 60 * 60 * 1000;

    const thResult = await repo.listUnreadForUser('user_001', createdBeforeWindow, 'th', now);
    expect(thResult.unreadCount).toBe(2);
    expect(thResult.items[0]).toMatchObject({
      id: 'ann_1',
      title: 'แจ้งปิดปรับปรุงระบบ',
      contentLocale: 'th',
    });
    expect(thResult.items[1]).toMatchObject({
      id: 'ann_ja_only',
      title: '日本語のみ',
      contentLocale: 'ja',
    });

    const deResult = await repo.listUnreadForUser('user_001', createdBeforeWindow, 'de', now);
    expect(deResult.items[0]).toMatchObject({
      id: 'ann_1',
      title: 'Maintenance Notice',
      contentLocale: 'en',
    });
    expect(deResult.items[1]).toMatchObject({
      id: 'ann_ja_only',
      title: '日本語のみ',
      contentLocale: 'ja',
    });

    const publishedAtFilter = whereCalls.find(
      ([field, op]) => field === 'publishedAt' && op === '>=',
    );
    expect(publishedAtFilter).toBeDefined();
    expect(publishedAtFilter?.[2]).toBeInstanceOf(Timestamp);
    expect((publishedAtFilter?.[2] as Timestamp).toMillis()).toBe(expectedWindowMs);
  });

  it('includes targetAudience=ALL for newly signed-up users and enforces publishedAt >= userCreatedAt for EXISTING_ONLY', async () => {
    const allForNewUsers: LoungeAnnouncementDoc = {
      ...sampleAnn,
      id: 'ann_all',
      targetAudience: 'ALL',
      publishedAt: '2026-12-20T00:00:00.000Z',
    };
    const existingBeforeSignup: LoungeAnnouncementDoc = {
      ...sampleAnn,
      id: 'ann_existing_before',
      targetAudience: 'EXISTING_ONLY',
      publishedAt: '2026-12-26T23:59:59.999Z',
    };
    const existingAtSignupBoundary: LoungeAnnouncementDoc = {
      ...sampleAnn,
      id: 'ann_existing_exact',
      targetAudience: 'EXISTING_ONLY',
      publishedAt: '2026-12-27T00:00:00.000Z',
    };
    const fakeQuery: {
      where: jest.Mock;
      orderBy: jest.Mock;
      limit: jest.Mock;
      get: jest.Mock;
    } = {
      where: jest.fn(() => fakeQuery),
      orderBy: jest.fn(() => fakeQuery),
      limit: jest.fn(() => fakeQuery),
      get: jest.fn().mockResolvedValue({
        docs: [
          { data: () => allForNewUsers },
          { data: () => existingBeforeSignup },
          { data: () => existingAtSignupBoundary },
        ],
      }),
    };
    const getAll = jest.fn().mockImplementation(async (...refs: Array<{ id: string }>) =>
      refs.map(() => ({ exists: false, data: () => undefined })),
    );
    const repo = new LoungeAnnouncementRepository(
      { getAll } as unknown as Firestore,
      {
        loungeAnnouncements: fakeQuery as never,
        loungeAnnouncementReads: { doc: jest.fn((id: string) => ({ id })) } as never,
      },
    );

    const now = new Date('2026-12-28T00:00:00.000Z');
    const newUserCreatedAt = '2026-12-27T00:00:00.000Z';
    const result = await repo.listUnreadForUser('user_new', newUserCreatedAt, 'en', now);
    expect(result.unreadCount).toBe(2);
    expect(result.items.map((i) => i.id)).toEqual(['ann_existing_exact', 'ann_all']);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll).toHaveBeenCalledWith(
      { id: 'user_new_ann_all' },
      { id: 'user_new_ann_existing_exact' },
    );

    const invalidCreatedResult = await repo.listUnreadForUser('user_new', 'not-a-date', 'en', now);
    expect(invalidCreatedResult.unreadCount).toBe(3);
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
