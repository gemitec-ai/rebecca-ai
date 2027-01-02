import type { Firestore } from '@google-cloud/firestore';
import { getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import {
  computeCosineSimilarity,
  LoungeSessionRepository,
} from '../../src/features/sessions/repositories/loungeSession.repository';
import { deleteQueryInBatches } from '../../src/utils/firestoreBatch';
import { computeActiveTrialGrantHash } from '../../src/utils/trialGrantHmac';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

function createAuthAndRepos(failFindNearest = false) {
  const { firestore } = createInMemoryFirestore({ failFindNearest });
  const cols = getCollections(firestore);
  const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
  const authMock = {
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
  };
  return {
    firestore,
    cols,
    keyring,
    authMock,
    authRepo: new LoungeAuthRepository(firestore, cols, keyring, authMock),
    accountRepo: new LoungeAccountRepository(firestore, cols),
    galleryRepo: new LoungeGalleryRepository(firestore, cols),
    sessionRepo: new LoungeSessionRepository(firestore, cols, failFindNearest),
  };
}

describe('Private Lounge Firestore Repositories & Chunked Batch Deletion', () => {
  describe('LoungeAuthRepository', () => {
    it('creates a user with a 3-year trial grant retention TTL and looks up by UID and X ID', async () => {
      const { cols, authRepo } = createAuthAndRepos();

      const created = await authRepo.createUserWithConsent({
        uid: 'uid_repo_1',
        xUserId: 'x_repo_1',
        xHandle: '@repo1',
        displayName: 'Repo User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
        preferredCurrency: 'JPY',
      });

      expect(created.uid).toBe('uid_repo_1');
      expect((await authRepo.findUserByUid('uid_repo_1'))?.xUserId).toBe('x_repo_1');
      expect((await authRepo.findUserByXUserId('x_repo_1'))?.uid).toBe('uid_repo_1');
      expect(await authRepo.findUserByXUserId('missing_x')).toBeNull();

      const grants = (await cols.loungeTrialGrants.get()).docs.map((d) => d.data());
      expect(Date.parse(grants[0].retainUntil)).toBeGreaterThan(Date.now() + 1000 * 86400 * 1090);

      const createdSub = (await cols.loungeSubscriptions.doc('uid_repo_1').get()).data();
      expect(createdSub?.status).toBe('NONE');
      expect(createdSub?.currentPeriodEnd).toBeNull();
    });

    it('rejects duplicate X user ID registration with 409', async () => {
      const { authRepo } = createAuthAndRepos();
      await authRepo.createUserWithConsent({
        uid: 'uid_repo_1',
        xUserId: 'x_repo_1',
        xHandle: '@repo1',
        displayName: 'Repo User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
      });

      await expect(
        authRepo.createUserWithConsent({
          uid: 'uid_repo_2',
          xUserId: 'x_repo_1',
          xHandle: '@repo1',
          displayName: 'Dup',
          avatarUrl: 'assets/gemitec_icon.svg',
          disclaimerConsent: createConsent(1),
          onboardingCompleted: false,
          globalDailySignupCap: 100,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('updates login timestamp, preferences, consent, and status cleanly', async () => {
      const { authRepo } = createAuthAndRepos();
      await authRepo.createUserWithConsent({
        uid: 'uid_repo_1',
        xUserId: 'x_repo_1',
        xHandle: '@repo1',
        displayName: 'Repo User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
      });

      await authRepo.recordLoginTimestamp('uid_repo_1', '2026-11-24T10:00:00.000Z');
      const prefs = await authRepo.updateUserPreferences('uid_repo_1', 'en', 'UTC', true);
      await authRepo.updateUserDisclaimerConsent('uid_repo_1', createConsent(2));
      await authRepo.updateUserStatus('uid_repo_1', 'ACTIVE');

      expect(prefs.language).toBe('en');
      expect(prefs.onboardingCompleted).toBe(true);
      expect((await authRepo.findUserByUid('uid_repo_1'))?.disclaimerConsent.disclaimerVersion).toBe(
        2,
      );
    });

    it('retains lounge_users doc when Firebase Auth deletion fails transiently and tolerates user-not-found', async () => {
      const { cols, authRepo, authMock } = createAuthAndRepos();
      await authRepo.createUserWithConsent({
        uid: 'uid_repo_1',
        xUserId: 'x_repo_1',
        xHandle: '@repo1',
        displayName: 'Repo User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
      });

      authMock.deleteUser.mockRejectedValueOnce(new Error('transient auth outage'));
      await expect(authRepo.deleteUser('uid_repo_1')).rejects.toThrow(/Failed to delete/);
      expect((await cols.loungeUsers.doc('uid_repo_1').get()).exists).toBe(true);

      await authRepo.revokeSession('uid_repo_1');
      await authRepo.deleteUser('uid_repo_1');
      expect((await cols.loungeUsers.doc('uid_repo_1').get()).exists).toBe(false);

      authMock.revokeRefreshTokens.mockRejectedValueOnce({ code: 'auth/user-not-found' });
      authMock.deleteUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });
      await expect(authRepo.revokeSession('uid_missing')).resolves.toBeUndefined();
      await expect(authRepo.deleteUser('uid_missing')).resolves.toBeUndefined();
    });

    it('fails closed when an existing daily signup counter snapshot has undefined data', async () => {
      const { cols, keyring, authMock } = createAuthAndRepos();
      const fakeFirestore = {
        runTransaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> => {
          const tx = {
            get: async (target: { id?: string; path?: string }) => {
              if (target.path?.startsWith('lounge_system_counters/')) {
                return { exists: true, id: target.id, data: () => undefined };
              }
              return { exists: false, empty: true, docs: [], data: () => undefined };
            },
            set: jest.fn(),
          };
          return fn(tx);
        },
      } as unknown as Firestore;

      const repo = new LoungeAuthRepository(fakeFirestore, cols, keyring, authMock);
      await expect(
        repo.createUserWithConsent({
          uid: 'uid_corrupt_cnt',
          xUserId: 'x_corrupt_cnt',
          xHandle: '@corrupt',
          displayName: 'Corrupt',
          avatarUrl: 'assets/gemitec_icon.svg',
          disclaimerConsent: createConsent(1),
          onboardingCompleted: false,
          globalDailySignupCap: 10,
        }),
      ).rejects.toThrow(/Missing data payload in lounge_system_counters/);
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
      'rejects invalid globalDailySignupCap (%s) before touching Firestore',
      async (cap) => {
        const { cols, authRepo } = createAuthAndRepos();
        jest.useFakeTimers();
        try {
          jest.setSystemTime(new Date('2026-12-26T23:59:59.000Z'));
          await expect(
            authRepo.createUserWithConsent({
              uid: 'uid_bad_cap',
              xUserId: 'x_bad_cap',
              xHandle: '@bad',
              displayName: 'Bad',
              avatarUrl: 'assets/gemitec_icon.svg',
              disclaimerConsent: createConsent(1),
              onboardingCompleted: false,
              globalDailySignupCap: cap,
            }),
          ).rejects.toThrow('globalDailySignupCap must be a non-negative safe integer');
          expect(
            (await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).exists,
          ).toBe(false);
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('enforces distributed UTC daily signup cap and rolls over at UTC midnight without charging rejected signups', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-26T23:59:59.000Z'));
        const { firestore, cols, keyring, authMock } = createAuthAndRepos();
        const repoA = new LoungeAuthRepository(firestore, cols, keyring, authMock);
        const repoB = new LoungeAuthRepository(firestore, cols, keyring, authMock);

        const buildInput = (idx: number, cap: number) => ({
          uid: `uid_cap_${idx}`,
          xUserId: `x_cap_${idx}`,
          xHandle: `@cap${idx}`,
          displayName: `Cap User ${idx}`,
          avatarUrl: 'assets/gemitec_icon.svg',
          disclaimerConsent: createConsent(1),
          onboardingCompleted: false,
          globalDailySignupCap: cap,
        });

        await expect(repoA.createUserWithConsent(buildInput(0, 0))).rejects.toMatchObject({
          statusCode: 429,
        });

        await repoA.createUserWithConsent(buildInput(1, 2));
        await expect(
          repoB.createUserWithConsent({ ...buildInput(99, 2), xUserId: 'x_cap_1' }),
        ).rejects.toMatchObject({ statusCode: 409 });

        const blockedHash = computeActiveTrialGrantHash('x_cap_blocked', keyring);
        await cols.loungeTrialGrants.doc(blockedHash.hash).set({
          xUserIdHash: blockedHash.hash,
          keyVersion: blockedHash.keyVersion,
          riskStatus: 'DISPUTE_BLOCKED',
          retainUntil: '2029-12-26T23:59:59.000Z',
        });
        await expect(
          repoA.createUserWithConsent({ ...buildInput(98, 2), xUserId: 'x_cap_blocked' }),
        ).rejects.toMatchObject({ statusCode: 403 });
        expect(
          (await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).data()?.count,
        ).toBe(1);

        await repoB.createUserWithConsent(buildInput(2, 2));
        await expect(repoA.createUserWithConsent(buildInput(3, 2))).rejects.toMatchObject({
          statusCode: 429,
        });
        expect(
          (await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).data(),
        ).toMatchObject({
          count: 2,
          expireAt: '2027-01-25T23:59:59.000Z',
        });

        jest.setSystemTime(new Date('2026-12-27T00:00:00.000Z'));
        await repoA.createUserWithConsent(buildInput(3, 1));
        await expect(repoB.createUserWithConsent(buildInput(4, 1))).rejects.toMatchObject({
          statusCode: 429,
        });
        expect(
          (await cols.loungeSystemCounters.doc('daily_signups_2026-12-27').get()).data()?.count,
        ).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('LoungeAccountRepository, LoungeGalleryRepository, and deleteQueryInBatches', () => {
    it('tracks daily search count rollover, reserves a turn, and cleans up subscription', async () => {
      const { authRepo, accountRepo } = createAuthAndRepos();
      await authRepo.createUserWithConsent({
        uid: 'uid_acc_1',
        xUserId: 'x_acc_1',
        xHandle: '@acc1',
        displayName: 'Acc User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
      });

      const now = new Date();
      await accountRepo.incrementDailySearchCount('uid_acc_1', now);
      await accountRepo.incrementDailySearchCount('uid_acc_1', new Date(now.getTime() + 1_000));
      expect((await accountRepo.getSubscriptionDocByUid('uid_acc_1'))?.todaysSearchCount).toBe(2);

      await accountRepo.incrementDailySearchCount(
        'uid_acc_1',
        new Date(now.getTime() + 26 * 60 * 60 * 1000),
      );
      expect((await accountRepo.getSubscriptionDocByUid('uid_acc_1'))?.todaysSearchCount).toBe(1);
      expect(await accountRepo.listActiveCreditLotsByUid('uid_acc_1')).toHaveLength(1);

      const reserved = await accountRepo.reserveTurnForSession('uid_acc_1', 'turn_repo_check');
      expect(reserved.subscription.dailyRemainingTurns).toBe(2);
      expect(reserved.todaysSearchCount).toBe(1);

      await accountRepo.deleteSubscription('uid_acc_1');
      expect(await accountRepo.getSubscriptionDocByUid('uid_acc_1')).toBeNull();
    });

    it('unlocks ready catalog assets idempotently, excludes non-SUCCESS items, and rejects missing cursors', async () => {
      const { cols, authRepo, galleryRepo } = createAuthAndRepos();
      await authRepo.createUserWithConsent({
        uid: 'uid_gal_1',
        xUserId: 'x_gal_1',
        xHandle: '@gal1',
        displayName: 'Gal User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 100,
      });
      await cols.images.doc('img_ready').set({
        url: 'assets/ready.webp',
        caption: 'Ready',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-22T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
      await cols.images.doc('img_failed').set({
        url: 'assets/fail.webp',
        caption: 'Failed',
        status: AssetStatus.FAILED,
        createdAt: '2026-11-22T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [],
      });

      expect(await galleryRepo.countUnlockedGalleryItems('uid_gal_1')).toBe(0);

      const first = await galleryRepo.unlockGalleryItem(
        'uid_gal_1',
        'img_ready',
        'assets/ready.webp',
        'uid_gal_1',
      );
      const second = await galleryRepo.unlockGalleryItem(
        'uid_gal_1',
        'img_ready',
        'assets/ready.webp',
        'uid_gal_1',
      );
      expect(first?.isNewlyUnlocked).toBe(true);
      expect(first?.item.unlocked).toBe(true);
      expect(second?.isNewlyUnlocked).toBe(false);
      expect(second?.item.id).toBe(first?.item.id);
      expect(await galleryRepo.countUnlockedGalleryItems('uid_gal_1')).toBe(1);
      expect((await galleryRepo.listGalleryByUid('uid_gal_1', { page: 1, limit: 10 })).summary).toEqual({
        unlockedCount: 1,
        totalCount: 1,
      });
      await expect(
        galleryRepo.listGalleryByUid('uid_gal_1', { cursor: 'missing_gallery_cursor' }),
      ).rejects.toMatchObject({ statusCode: 400 });

      await galleryRepo.deleteAllUserGalleryItems('uid_gal_1');
      expect(await galleryRepo.countUnlockedGalleryItems('uid_gal_1')).toBe(0);
      const afterDelete = await galleryRepo.listGalleryByUid('uid_gal_1');
      expect(afterDelete.summary).toEqual({ unlockedCount: 0, totalCount: 1 });
      expect((await cols.loungeGallery.where('uid', '==', 'uid_gal_1').get()).empty).toBe(true);
    });

    it('deletes matching documents across multiple batches in deleteQueryInBatches', async () => {
      const { firestore, cols } = createAuthAndRepos();
      for (let i = 0; i < 5; i += 1) {
        await cols.loungeQuotaLedger.doc(`chunk_${i}`).set({
          id: `chunk_${i}`,
          uid: 'uid_chunk_only',
          deltaType: 'DAILY_RESET',
          deltaDaily: 0,
          deltaPurchased: 0,
          balanceTotalAfter: 5,
          referenceId: `ref_${i}`,
          createdAt: '2026-11-24T00:00:00.000Z',
          expireAt: '2027-05-24T00:00:00.000Z',
        });
      }

      const deleted = await deleteQueryInBatches(
        firestore,
        cols.loungeQuotaLedger.where('uid', '==', 'uid_chunk_only'),
        2,
      );
      expect(deleted).toBe(5);
    });
  });

  describe('LoungeSessionRepository and cosine similarity', () => {
    it('computes cosine similarity safely for empty, zero, and parallel vectors', () => {
      expect(computeCosineSimilarity([], [])).toBe(0);
      expect(computeCosineSimilarity([0, 0], [1, 1])).toBe(0);
      expect(computeCosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    });

    it('supports chronological cursor/page pagination and rejects invalid cursors', async () => {
      const { cols, sessionRepo } = createAuthAndRepos();
      const session = await sessionRepo.getOrCreateSingletonSession(
        'uid_sess_1',
        '2026-11-24T00:00:00.000Z',
      );
      expect(session.id).toBe('uid_sess_1');
      expect((await sessionRepo.listMessages('uid_sess_1')).data).toEqual([]);

      await cols.loungeUsers.doc('uid_sess_1').set({
        uid: 'uid_sess_1',
        xUserId: 'x_sess_1',
        xHandle: '@sess1',
        displayName: 'Sess 1',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        disclaimerConsent: createConsent(1),
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
        lastLoginAt: '2026-11-24T00:00:00.000Z',
      });

      const nowSpy = jest
        .spyOn(Date, 'now')
        .mockReturnValueOnce(1795500000000)
        .mockReturnValueOnce(1795500005000);
      await sessionRepo.appendMessagePair({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        userContent: 'First question',
        userEmotion: 'NEUTRAL',
        assistantContent: 'First answer',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 12, totalTokens: 22 },
        safetySignal: 'NONE',
      });
      await sessionRepo.appendMessagePair({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        userContent: 'Second question',
        userEmotion: 'THOUGHTFUL',
        assistantContent: 'Second answer',
        assistantEmotion: 'EXCITED',
        assistantTokenUsage: { promptTokens: 15, candidatesTokens: 14, totalTokens: 29 },
        safetySignal: 'NONE',
        imageAssetId: 'img_2',
        imageUrl: 'assets/img2.webp',
      });
      nowSpy.mockRestore();

      const latest = await sessionRepo.listMessages('uid_sess_1', { limit: 2 });
      const olderByCursor = await sessionRepo.listMessages('uid_sess_1', {
        limit: 2,
        cursor: latest.meta.nextCursor ?? undefined,
      });
      const olderByPage = await sessionRepo.listMessages('uid_sess_1', { page: 2, limit: 2 });

      expect(latest.data.map((m) => m.content)).toEqual(['Second question', 'Second answer']);
      expect(olderByCursor.data.map((m) => m.content)).toEqual(['First question', 'First answer']);
      expect(olderByPage.data.map((m) => m.content)).toEqual(['First question', 'First answer']);
      expect((await sessionRepo.listRecentMessages('uid_sess_1', 2)).map((m) => m.content)).toEqual([
        'Second question',
        'Second answer',
      ]);
      await expect(
        sessionRepo.listMessages('uid_sess_1', { cursor: 'nonexistent_msg_id' }),
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('aborts appendMessagePair for DELETING accounts and cascades session deletion', async () => {
      const { cols, sessionRepo } = createAuthAndRepos();
      await sessionRepo.getOrCreateSingletonSession('uid_sess_del', '2026-11-24T00:00:00.000Z');
      await cols.loungeUsers.doc('uid_sess_del').set({
        uid: 'uid_sess_del',
        xUserId: 'x_sess_del',
        xHandle: '@sess_del',
        displayName: 'Sess Del',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'DELETING',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        disclaimerConsent: createConsent(1),
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
        lastLoginAt: '2026-11-24T00:00:00.000Z',
      });

      await expect(
        sessionRepo.appendMessagePair({
          uid: 'uid_sess_del',
          sessionId: 'uid_sess_del',
          userContent: 'Should abort',
          userEmotion: 'NEUTRAL',
          assistantContent: 'Should not persist',
          assistantEmotion: 'NEUTRAL',
          assistantTokenUsage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
          safetySignal: 'NONE',
        }),
      ).rejects.toMatchObject({ statusCode: 403 });

      await sessionRepo.deleteAllUserSessionData('uid_sess_del');
      expect(await sessionRepo.findSessionByUid('uid_sess_del')).toBeNull();
    });

    it('indexes private RAG memories, falls back to cosine search in emulator, and fails fast in prod', async () => {
      const prod = createAuthAndRepos(false);
      await prod.sessionRepo.indexPrivateTurnMemory({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        category: 'EPISODE',
        summary: 'Loves pour-over coffee',
        embedding: [1, 0, 0],
        episodicEntries: [
          { role: 'user', content: 'I love coffee', timestamp: '2026-11-24T00:01:00.000Z' },
        ],
      });
      expect(await prod.sessionRepo.searchPrivateRagMemoriesByVector('uid_sess_1', [], 2)).toHaveLength(
        1,
      );
      expect(
        await prod.sessionRepo.searchPrivateRagMemoriesByVector('uid_sess_1', [1, 0, 0], 2),
      ).toHaveLength(1);

      const emu = createAuthAndRepos(true);
      await emu.sessionRepo.indexPrivateTurnMemory({
        uid: 'uid_emu_rag',
        sessionId: 'uid_emu_rag',
        category: 'PREFERENCE',
        summary: 'Matcha over espresso',
        embedding: [0, 1, 0],
        episodicEntries: [],
      });
      expect(
        (await emu.sessionRepo.searchPrivateRagMemoriesByVector('uid_emu_rag', [0, 1, 0], 3))[0]
          .summary,
      ).toBe('Matcha over espresso');

      const nonEmuBroken = new LoungeSessionRepository(emu.firestore, emu.cols, false);
      await expect(
        nonEmuBroken.searchPrivateRagMemoriesByVector('uid_emu_rag', [0, 1, 0], 3),
      ).rejects.toThrow(/Private RAG vector query failed/);
    });

    it('persists safetyState atomically on appendMessagePair, strips it publicly, and wipes it on deletion', async () => {
      const { cols, sessionRepo } = createAuthAndRepos();
      await cols.loungeUsers.doc('uid_safe_repo').set({
        uid: 'uid_safe_repo',
        xUserId: 'x_safe_repo',
        xHandle: '@safe_repo',
        displayName: 'Safe Repo',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        disclaimerConsent: createConsent(1),
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
        lastLoginAt: '2027-01-01T00:00:00.000Z',
      });

      const result = await sessionRepo.appendMessagePair({
        uid: 'uid_safe_repo',
        sessionId: 'uid_safe_repo',
        userContent: 'I feel hopeless',
        userEmotion: 'NEUTRAL',
        assistantContent: 'I am here with you.',
        assistantEmotion: 'THOUGHTFUL',
        assistantTokenUsage: { promptTokens: 5, candidatesTokens: 5, totalTokens: 10 },
        safetySignal: 'CRISIS',
      });

      expect('safetyState' in result.session).toBe(false);
      expect(result.safetyTransition.showSupportCard).toBe(true);
      expect(result.safetyTransition.nextState.safetyState).toBe('CRISIS');

      const stored = await sessionRepo.findSessionByUid('uid_safe_repo');
      expect(stored?.safetyState?.safetyState).toBe('CRISIS');

      await sessionRepo.deleteAllUserSessionData('uid_safe_repo');
      expect(await sessionRepo.findSessionByUid('uid_safe_repo')).toBeNull();
    });
  });
});
