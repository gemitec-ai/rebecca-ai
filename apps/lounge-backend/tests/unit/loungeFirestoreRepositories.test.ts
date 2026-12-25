import { getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { computeActiveTrialGrantHash } from '../../src/utils/trialGrantHmac';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import {
  computeCosineSimilarity,
  LoungeSessionRepository,
} from '../../src/features/sessions/repositories/loungeSession.repository';
import { deleteQueryInBatches } from '../../src/utils/firestoreBatch';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

const createVectorCapableFirestore = createInMemoryFirestore;
const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

describe('Private Lounge Firestore Repositories & Chunked Batch Deletion', () => {
  describe('Firestore Repositories & Chunked Batch Deletion', () => {
    it('executes auth, account, gallery, and chunked deletion lifecycle cleanly', async () => {
      const { firestore } = createVectorCapableFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authMock = {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      };

      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, authMock);
      const accountRepo = new LoungeAccountRepository(firestore, cols);
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);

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

      // Verify trial grant retains a 3-year (~1095d) retainUntil TTL field
      const grantMap = Array.from((await cols.loungeTrialGrants.get()).docs).map((d) => d.data());
      expect(grantMap[0]?.retainUntil).toBeDefined();
      expect(Date.parse(grantMap[0].retainUntil)).toBeGreaterThan(Date.now() + 1000 * 86400 * 1090);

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

      await authRepo.recordLoginTimestamp('uid_repo_1', '2026-11-24T10:00:00.000Z');
      const updatedPrefs = await authRepo.updateUserPreferences(
        'uid_repo_1',
        'en',
        'UTC',
        true,
      );
      expect(updatedPrefs.language).toBe('en');
      expect(updatedPrefs.onboardingCompleted).toBe(true);
      await authRepo.updateUserDisclaimerConsent('uid_repo_1', createConsent(2));
      await authRepo.updateUserStatus('uid_repo_1', 'ACTIVE');

      // Account repository search counter with quota-aligned local-midnight rollover, decrement & lot lookup
      const now = new Date();
      const sameDayLater = new Date(now.getTime() + 1_000);
      const nextDay = new Date(now.getTime() + 26 * 60 * 60 * 1000);
      await accountRepo.incrementDailySearchCount('uid_repo_1', now);
      expect((await accountRepo.getSubscriptionDocByUid('uid_repo_1'))?.todaysSearchCount).toBe(1);
      await accountRepo.incrementDailySearchCount('uid_repo_1', sameDayLater);
      expect((await accountRepo.getSubscriptionDocByUid('uid_repo_1'))?.todaysSearchCount).toBe(2);
      await accountRepo.incrementDailySearchCount('uid_repo_1', nextDay);
      expect((await accountRepo.getSubscriptionDocByUid('uid_repo_1'))?.todaysSearchCount).toBe(1);
      expect((await accountRepo.listActiveCreditLotsByUid('uid_repo_1'))).toHaveLength(1);
      const reservedTurn = await accountRepo.reserveTurnForSession('uid_repo_1', 'turn_repo_check');
      expect(reservedTurn.subscription.dailyRemainingTurns).toBe(2);
      expect(reservedTurn.todaysSearchCount).toBe(1);

      // Gallery repository excludes FAILED/PROCESSING/PENDING catalog assets
      await cols.images.doc('img_ready').set({
        url: 'assets/ready.webp',
        caption: 'Ready illustration',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-22T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
      await cols.images.doc('img_failed').set({
        url: 'assets/fail.webp',
        caption: 'Failed illustration',
        status: AssetStatus.FAILED,
        createdAt: '2026-11-22T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [],
      });
      await cols.images.doc('img_pending').set({
        url: 'assets/pend.webp',
        caption: 'Pending illustration',
        status: AssetStatus.PENDING,
        createdAt: '2026-11-22T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [],
      });

      const unlocked = await galleryRepo.unlockGalleryItem(
        'uid_repo_1',
        'img_ready',
        'assets/ready.webp',
        'uid_repo_1',
      );
      expect(unlocked?.unlocked).toBe(true);
      // Idempotent unlock
      expect(
        (await galleryRepo.unlockGalleryItem('uid_repo_1', 'img_ready', 'assets/ready.webp', 'uid_repo_1'))?.id,
      ).toBe(unlocked?.id);

      const listRes = await galleryRepo.listGalleryByUid('uid_repo_1', { page: 1, limit: 10 });
      expect(listRes.summary).toEqual({ unlockedCount: 1, totalCount: 1 });
      expect(listRes.data).toHaveLength(1);
      await expect(
        galleryRepo.listGalleryByUid('uid_repo_1', { cursor: 'missing_gallery_cursor' }),
      ).rejects.toMatchObject({ statusCode: 400 });

      // deleteUser retains lounge_users/{uid} if Firebase Auth deletion fails transiently, enabling retries
      authMock.deleteUser.mockRejectedValueOnce(new Error('transient auth outage'));
      await expect(authRepo.deleteUser('uid_repo_1')).rejects.toThrow(/Failed to delete/);
      expect((await cols.loungeUsers.doc('uid_repo_1').get()).exists).toBe(true);

      // deleteQueryInBatches across multiple chunks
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
      const deletedCount = await deleteQueryInBatches(
        firestore,
        cols.loungeQuotaLedger.where('uid', '==', 'uid_chunk_only'),
        2,
      );
      expect(deletedCount).toBe(5);

      // Cleanup repositories
      await galleryRepo.deleteAllUserGalleryItems('uid_repo_1');
      await accountRepo.deleteSubscription('uid_repo_1');
      await authRepo.revokeSession('uid_repo_1');
      await authRepo.deleteUser('uid_repo_1');

      // Tolerates auth/user-not-found on revoke/delete
      authMock.revokeRefreshTokens.mockRejectedValueOnce({ code: 'auth/user-not-found' });
      authMock.deleteUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });
      await authRepo.revokeSession('uid_missing');
      await authRepo.deleteUser('uid_missing');
    });

    it('handles session singleton, chronological cursor/page pagination, and vector + emulator RAG', async () => {
      const { firestore: prodFs } = createVectorCapableFirestore({ failFindNearest: false });
      const prodCols = getCollections(prodFs);
      const prodSessionRepo = new LoungeSessionRepository(prodFs, prodCols, false);

      expect(computeCosineSimilarity([], [])).toBe(0);
      expect(computeCosineSimilarity([0, 0], [1, 1])).toBe(0);
      expect(computeCosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);

      const session = await prodSessionRepo.getOrCreateSingletonSession(
        'uid_sess_1',
        '2026-11-24T00:00:00.000Z',
      );
      expect(session.id).toBe('uid_sess_1');
      expect((await prodSessionRepo.listMessages('uid_sess_1')).data).toEqual([]);

      await prodCols.loungeUsers.doc('uid_sess_1').set({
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
      await prodSessionRepo.appendMessagePair({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        userContent: 'First question',
        userEmotion: 'NEUTRAL',
        assistantContent: 'First answer',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 12, totalTokens: 22 },
      });
      await prodSessionRepo.appendMessagePair({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        userContent: 'Second question',
        userEmotion: 'THOUGHTFUL',
        assistantContent: 'Second answer',
        assistantEmotion: 'EXCITED',
        assistantTokenUsage: { promptTokens: 15, candidatesTokens: 14, totalTokens: 29 },
        imageAssetId: 'img_2',
        imageUrl: 'assets/img2.webp',
      });
      nowSpy.mockRestore();

      const pageLatest = await prodSessionRepo.listMessages('uid_sess_1', { limit: 2 });
      expect(pageLatest.meta.totalItems).toBe(4);
      expect(pageLatest.meta.hasMore).toBe(true);
      expect(pageLatest.data.map((m) => m.content)).toEqual(['Second question', 'Second answer']);

      const pageOlder = await prodSessionRepo.listMessages('uid_sess_1', {
        limit: 2,
        cursor: pageLatest.meta.nextCursor ?? undefined,
      });
      expect(pageOlder.data.map((m) => m.content)).toEqual(['First question', 'First answer']);

      const page2Offset = await prodSessionRepo.listMessages('uid_sess_1', { page: 2, limit: 2 });
      expect(page2Offset.data.map((m) => m.content)).toEqual(['First question', 'First answer']);
      await expect(
        prodSessionRepo.listMessages('uid_sess_1', { cursor: 'nonexistent_msg_id' }),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(await prodSessionRepo.findSessionByUid('uid_sess_1')).not.toBeNull();
      expect(await prodSessionRepo.findSessionByUid('uid_missing_session')).toBeNull();

      // Deleting/non-active user aborts appendMessagePair cleanly with 403 without writing turns
      await prodCols.loungeUsers.doc('uid_sess_1').set({
        ...(await prodCols.loungeUsers.doc('uid_sess_1').get()).data()!,
        status: 'DELETING',
      });
      await expect(
        prodSessionRepo.appendMessagePair({
          uid: 'uid_sess_1',
          sessionId: 'uid_sess_1',
          userContent: 'Should abort',
          userEmotion: 'NEUTRAL',
          assistantContent: 'Should not persist',
          assistantEmotion: 'NEUTRAL',
          assistantTokenUsage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
        }),
      ).rejects.toMatchObject({ statusCode: 403 });

      const recent = await prodSessionRepo.listRecentMessages('uid_sess_1', 2);
      expect(recent.map((m) => m.content)).toEqual(['Second question', 'Second answer']);

      // Index turn RAG & episodic buffer
      await prodSessionRepo.indexPrivateTurnMemory({
        uid: 'uid_sess_1',
        sessionId: 'uid_sess_1',
        category: 'EPISODE',
        summary: 'Loves pour-over coffee',
        embedding: [1, 0, 0],
        episodicEntries: [{ role: 'user', content: 'I love coffee', timestamp: '2026-11-24T00:01:00.000Z' }],
      });

      expect((await prodSessionRepo.searchPrivateRagMemoriesByVector('uid_sess_1', [], 2))).toHaveLength(1);
      expect((await prodSessionRepo.searchPrivateRagMemoriesByVector('uid_sess_1', [1, 0, 0], 2))).toHaveLength(1);

      // Emulator fallback cosine ranking path
      const { firestore: emuFs } = createVectorCapableFirestore({ failFindNearest: true });
      const emuCols = getCollections(emuFs);
      const emuRepo = new LoungeSessionRepository(emuFs, emuCols, true);
      await emuRepo.indexPrivateTurnMemory({
        uid: 'uid_emu_rag',
        sessionId: 'uid_emu_rag',
        category: 'PREFERENCE',
        summary: 'Matcha over espresso',
        embedding: [0, 1, 0],
        episodicEntries: [],
      });
      const fallbackHits = await emuRepo.searchPrivateRagMemoriesByVector('uid_emu_rag', [0, 1, 0], 3);
      expect(fallbackHits[0].summary).toBe('Matcha over espresso');

      // Non-emulator vector failure propagates error with cause
      const nonEmuBrokenRepo = new LoungeSessionRepository(emuFs, emuCols, false);
      await expect(
        nonEmuBrokenRepo.searchPrivateRagMemoriesByVector('uid_emu_rag', [0, 1, 0], 3),
      ).rejects.toThrow(/Private RAG vector query failed/);

      await prodSessionRepo.deleteAllUserSessionData('uid_sess_1');
      expect((await prodSessionRepo.listMessages('uid_sess_1')).data).toEqual([]);
    });

    it('enforces distributed UTC daily signup cap atomically across repository instances', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-26T23:59:59.000Z'));
        const { firestore } = createVectorCapableFirestore();
        const cols = getCollections(firestore);
        const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
        const authMock = {
          revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
          deleteUser: jest.fn().mockResolvedValue(undefined),
        };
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

        // Fail-fast on invalid cap values before touching Firestore
        await expect(repoA.createUserWithConsent(buildInput(0, -1))).rejects.toThrow(
          'globalDailySignupCap must be a non-negative safe integer',
        );
        await expect(repoA.createUserWithConsent(buildInput(0, 1.5))).rejects.toThrow(
          'globalDailySignupCap must be a non-negative safe integer',
        );
        await expect(
          repoA.createUserWithConsent(buildInput(0, Number.MAX_SAFE_INTEGER + 1)),
        ).rejects.toThrow('globalDailySignupCap must be a non-negative safe integer');
        expect((await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).exists).toBe(
          false,
        );

        // Cap boundary 0 rejects immediately without creating user or counter
        await expect(repoA.createUserWithConsent(buildInput(0, 0))).rejects.toMatchObject({
          statusCode: 429,
        });
        expect(await repoA.findUserByUid('uid_cap_0')).toBeNull();
        expect((await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).exists).toBe(
          false,
        );

        // Cross-instance cap=2: Repo A takes slot 1, Repo B takes slot 2
        await repoA.createUserWithConsent(buildInput(1, 2));
        expect(
          (await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()).data()?.count,
        ).toBe(1);

        // Rejected duplicate (409) and DISPUTE_BLOCKED (403) do NOT consume a signup slot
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

        // Repo B consumes slot 2; 3rd attempt via Repo A fails with 429 and leaves count at 2
        await repoB.createUserWithConsent(buildInput(2, 2));
        await expect(repoA.createUserWithConsent(buildInput(3, 2))).rejects.toMatchObject({
          statusCode: 429,
        });
        expect(await repoA.findUserByUid('uid_cap_3')).toBeNull();

        const day1Counter = (
          await cols.loungeSystemCounters.doc('daily_signups_2026-12-26').get()
        ).data();
        expect(day1Counter).toMatchObject({
          id: 'daily_signups_2026-12-26',
          dateUtc: '2026-12-26',
          count: 2,
          updatedAt: '2026-12-26T23:59:59.000Z',
        });
        expect(day1Counter?.expireAt).toBe('2027-01-25T23:59:59.000Z');

        // UTC midnight rollover resets counter under new day document
        jest.setSystemTime(new Date('2026-12-27T00:00:00.000Z'));
        await repoA.createUserWithConsent(buildInput(3, 1));
        await expect(repoB.createUserWithConsent(buildInput(4, 1))).rejects.toMatchObject({
          statusCode: 429,
        });
        const day2Counter = (
          await cols.loungeSystemCounters.doc('daily_signups_2026-12-27').get()
        ).data();
        expect(day2Counter).toMatchObject({
          id: 'daily_signups_2026-12-27',
          dateUtc: '2026-12-27',
          count: 1,
          updatedAt: '2026-12-27T00:00:00.000Z',
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
