import { type GoogleGenAI } from '@google/genai';
import { getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { FirestoreLoungeDreamingStore } from '../../src/features/dreaming/loungeDreaming.service';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { LoungeSessionRepository } from '../../src/features/sessions/repositories/loungeSession.repository';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

async function seedActiveUser(
  firestore: ReturnType<typeof createInMemoryFirestore>['firestore'],
  uid: string,
) {
  const cols = getCollections(firestore);
  const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
  const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
  });
  await authRepo.createUserWithConsent({
    uid,
    xUserId: `x_${uid}`,
    xHandle: `@${uid}`,
    displayName: uid,
    avatarUrl: 'assets/gemitec_icon.svg',
    disclaimerConsent: createConsent(1),
    onboardingCompleted: true,
    globalDailySignupCap: 100,
  });
  return { cols, authRepo };
}

describe('Private Lounge Dreaming Batch & Repository Regressions', () => {
  describe('active account and TOCTOU write guards', () => {
    it('allows recordLoginTimestamp for SUSPENDED, rejects DELETING, and skips unlockGalleryItem for suspended or missing accounts', async () => {
      const { firestore } = createInMemoryFirestore();
      const { cols, authRepo } = await seedActiveUser(firestore, 'uid_b_1');
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);

      await expect(
        authRepo.recordLoginTimestamp('uid_missing', '2026-11-25T00:00:00.000Z'),
      ).rejects.toMatchObject({ statusCode: 404 });

      await authRepo.updateUserStatus('uid_b_1', 'SUSPENDED');
      await expect(
        authRepo.recordLoginTimestamp('uid_b_1', '2026-11-25T00:00:00.000Z'),
      ).resolves.toBeUndefined();
      expect(
        await galleryRepo.unlockGalleryItem('uid_b_1', 'img_s', 'assets/s.webp', 'uid_b_1'),
      ).toBeNull();
      expect(
        await galleryRepo.unlockGalleryItem('uid_missing', 'img_s', 'assets/s.webp', 'uid_missing'),
      ).toBeNull();

      await authRepo.updateUserStatus('uid_b_1', 'DELETING');
      await expect(
        authRepo.recordLoginTimestamp('uid_b_1', '2026-11-25T00:00:00.000Z'),
      ).rejects.toMatchObject({ statusCode: 403, code: 'ACCOUNT_DELETING' });
    });

    it('returns null from unlockGalleryItem for deleted or non-SUCCESS catalog assets', async () => {
      const { firestore } = createInMemoryFirestore();
      const { cols } = await seedActiveUser(firestore, 'uid_b_1');
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);

      await cols.images.doc('img_unknown_status').set({
        url: 'assets/unknown.webp',
        caption: 'unknown',
        status: 'ARCHIVED' as unknown as AssetStatus,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });

      expect(
        await galleryRepo.unlockGalleryItem('uid_b_1', 'img_deleted', 'assets/del.webp', 'uid_b_1'),
      ).toBeNull();
      expect(
        await galleryRepo.unlockGalleryItem(
          'uid_b_1',
          'img_unknown_status',
          'assets/unknown.webp',
          'uid_b_1',
        ),
      ).toBeNull();
    });

    it('strips deleted image attachments on appendMessagePair while attaching valid SUCCESS assets cleanly', async () => {
      const { firestore } = createInMemoryFirestore();
      const { cols } = await seedActiveUser(firestore, 'uid_b_1');
      const sessionRepo = new LoungeSessionRepository(firestore, cols);

      await cols.images.doc('img_1').set({
        url: 'assets/1.webp',
        caption: 'ok 1',
        status: AssetStatus.SUCCESS,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });

      const stripped = await sessionRepo.appendMessagePair({
        uid: 'uid_b_1',
        sessionId: 'uid_b_1',
        userContent: 'Show me a deleted pic',
        userEmotion: 'NEUTRAL',
        assistantContent: 'Here is my text reply anyway',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
        safetySignal: 'NONE',
        imageAssetId: 'img_deleted',
        imageUrl: 'assets/del.webp',
      });
      expect(stripped.assistantMessage.imageAssetId).toBeUndefined();
      expect(stripped.assistantMessage.imageUrl).toBeUndefined();
      expect((await cols.loungeMessages.doc(stripped.assistantMessage.id).get()).data()?.imageCaption).toBeUndefined();

      const attached = await sessionRepo.appendMessagePair({
        uid: 'uid_b_1',
        sessionId: 'uid_b_1',
        userContent: 'Show me an active pic',
        userEmotion: 'NEUTRAL',
        assistantContent: 'Here you go!',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
        safetySignal: 'NONE',
        imageAssetId: 'img_1',
        imageUrl: 'assets/1.webp',
      });
      expect(attached.assistantMessage.imageAssetId).toBe('img_1');
      expect('imageCaption' in attached.assistantMessage).toBe(false);
      expect((await cols.loungeMessages.doc(attached.assistantMessage.id).get()).data()?.imageCaption).toBe('ok 1');
    });
  });

  describe('gallery cursor pagination and locked catalog placeholders', () => {
    it('paginates unlocked items via cursor without duplicating entries', async () => {
      const { firestore } = createInMemoryFirestore();
      const { cols } = await seedActiveUser(firestore, 'uid_b_1');
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);

      for (const id of ['img_1', 'img_2']) {
        await cols.images.doc(id).set({
          url: `assets/${id}.webp`,
          caption: id,
          status: AssetStatus.SUCCESS,
          embedding: [1, 0, 0],
          lastUsedAt: null,
          useCount: 0,
        });
        await galleryRepo.unlockGalleryItem('uid_b_1', id, `assets/${id}.webp`, 'uid_b_1');
      }

      const page1 = await galleryRepo.listGalleryByUid('uid_b_1', { limit: 1 });
      const page2 = await galleryRepo.listGalleryByUid('uid_b_1', {
        limit: 1,
        cursor: page1.meta.nextCursor ?? undefined,
      });

      expect(page1.meta.hasMore).toBe(true);
      expect(page1.data[0].assetId).toBe('img_1');
      expect(page2.data).toHaveLength(1);
      expect(page2.data[0].assetId).toBe('img_2');
      expect(page2.data[0].id).not.toBe(page1.data[0].id);
    });

    it('synthesizes locked catalog placeholders and clamps out-of-range page numbers', async () => {
      const { firestore } = createInMemoryFirestore();
      const { cols } = await seedActiveUser(firestore, 'uid_b_1');
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);

      for (const id of ['img_1', 'img_2', 'img_3', 'img_4', 'img_5']) {
        await cols.images.doc(id).set({
          url: `assets/${id}.webp`,
          caption: id,
          status: AssetStatus.SUCCESS,
          embedding: [1, 0, 0],
          lastUsedAt: null,
          useCount: 0,
        });
      }
      await galleryRepo.unlockGalleryItem('uid_b_1', 'img_1', 'assets/img_1.webp', 'uid_b_1');
      await galleryRepo.unlockGalleryItem('uid_b_1', 'img_2', 'assets/img_2.webp', 'uid_b_1');

      const page1 = await galleryRepo.listGalleryByUid('uid_b_1', { page: 1, limit: 3 });
      expect(page1.summary).toEqual({ unlockedCount: 2, totalCount: 5 });
      expect(page1.data[2]).toEqual({
        id: 'uid_b_1_locked_3',
        uid: 'uid_b_1',
        assetId: 'locked_3',
        imageUrl: '',
        unlocked: false,
      });

      const page2 = await galleryRepo.listGalleryByUid('uid_b_1', { page: 2, limit: 3 });
      expect(page2.meta.hasMore).toBe(false);
      expect(page2.data.map((i) => i.assetId)).toEqual(['locked_4', 'locked_5']);

      const clamped = await galleryRepo.listGalleryByUid('uid_b_1', { page: 99, limit: 3 });
      expect(clamped.meta.currentPage).toBe(2);
      expect(clamped.data).toHaveLength(2);
    });
  });

  describe('FirestoreLoungeDreamingStore', () => {
    it('scans past already-dreamed users via cursor pagination and preserves concurrent buffer appends', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      for (const id of ['u_01_done', 'u_02_done', 'u_03_pending']) {
        await cols.loungeUsers.doc(id).set({
          uid: id,
          xUserId: `x_${id}`,
          xHandle: `@${id}`,
          displayName: id,
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'ACTIVE',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          coreProfile: { attributes: [] },
          episodicBuffer: [
            { role: 'user', content: `Turn for ${id}`, timestamp: '2026-11-24T01:00:00.000Z' },
          ],
          lastDreamedAt:
            id === 'u_03_pending' ? '2026-11-20T00:00:00.000Z' : '2026-11-25T00:00:00.000Z',
          disclaimerConsent: createConsent(1),
          createdAt: '2026-11-20T00:00:00.000Z',
          updatedAt:
            id === 'u_03_pending' ? '2026-11-24T02:00:00.000Z' : '2026-11-24T01:00:00.000Z',
          lastLoginAt: '2026-11-24T01:00:00.000Z',
        });
      }

      const pagedStore = new FirestoreLoungeDreamingStore(firestore, cols, 5, 2);
      const candidates = await pagedStore.listConsolidationCandidates();
      expect(candidates.map((c) => c.id)).toEqual(['u_03_pending']);

      const pending = (await cols.loungeUsers.doc('u_03_pending').get()).data()!;
      await cols.loungeUsers.doc('u_03_pending').set({
        ...pending,
        episodicBuffer: [
          ...(pending.episodicBuffer ?? []),
          { role: 'user', content: 'Concurrent turn!', timestamp: '2026-11-24T03:00:00.000Z' },
        ],
        updatedAt: '2026-11-24T03:00:00.000Z',
      });
      await pagedStore.updateCoreProfile(
        'u_03_pending',
        { attributes: ['Merged'], preferences: [], concerns: [], important_memories: [] },
        pending.episodicBuffer ?? [],
        '2026-11-24T04:00:00.000Z',
      );

      const merged = (await cols.loungeUsers.doc('u_03_pending').get()).data()!;
      expect(merged.episodicBuffer?.some((e) => e.content === 'Concurrent turn!')).toBe(true);
      expect(Date.parse(merged.updatedAt)).toBeGreaterThan(Date.parse(merged.lastDreamedAt!));
    });

    it('falls back to timestamp comparison when marker entry disappears and skips non-ACTIVE users on write', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const store = new FirestoreLoungeDreamingStore(firestore, cols, 5, 2);
      expect(await store.listConsolidationCandidates()).toEqual([]);

      await cols.loungeUsers.doc('u_ts_fallback').set({
        uid: 'u_ts_fallback',
        xUserId: 'x_ts',
        xHandle: '@ts',
        displayName: 'TS',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        coreProfile: { attributes: [] },
        episodicBuffer: [
          { role: 'user', content: 'Old', timestamp: '2026-11-24T01:00:00.000Z' },
        ],
        lastDreamedAt: '2026-11-20T00:00:00.000Z',
        disclaimerConsent: createConsent(1),
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-24T01:30:00.000Z',
        lastLoginAt: '2026-11-24T01:00:00.000Z',
      });
      await store.listConsolidationCandidates();

      const existing = (await cols.loungeUsers.doc('u_ts_fallback').get()).data()!;
      await cols.loungeUsers.doc('u_ts_fallback').set({
        ...existing,
        episodicBuffer: [
          { role: 'user', content: 'Newer replaced', timestamp: '2026-11-24T02:00:00.000Z' },
        ],
      });
      await store.updateCoreProfile(
        'u_ts_fallback',
        { attributes: ['A'], preferences: [], concerns: [], important_memories: [] },
        [],
        '2026-11-24T03:00:00.000Z',
      );
      expect(
        (await cols.loungeUsers.doc('u_ts_fallback').get()).data()?.episodicBuffer?.[0]?.content,
      ).toBe('Newer replaced');

      await cols.loungeUsers.doc('u_ts_fallback').set({ ...existing, status: 'SUSPENDED' });
      await store.updateCoreProfile(
        'u_ts_fallback',
        { attributes: ['ShouldSkip'], preferences: [], concerns: [], important_memories: [] },
        [],
        '2026-11-24T04:00:00.000Z',
      );
      expect((await cols.loungeUsers.doc('u_ts_fallback').get()).data()?.coreProfile?.attributes).toEqual([]);
    });
  });

  describe('failed search_web metering', () => {
    it('does not mark usedWebSearch when grounding fails while still totaling auxiliary tokens', async () => {
      const searchFailGenAi = {
        models: {
          embedContent: jest.fn(),
          generateContent: jest
            .fn()
            .mockResolvedValueOnce({
              functionCalls: [{ name: 'search_web', args: { query: 'news' } }],
              candidates: [
                { content: { role: 'model', parts: [{ functionCall: { name: 'search_web' } }] } },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
            })
            .mockRejectedValueOnce(new Error('Google Search timeout'))
            .mockResolvedValueOnce({
              text: '{"thought":"fallback cleanly","reply":"Looks like search is unavailable right now!","emotion":"THOUGHTFUL","selectedIllustrationKey":""}',
              usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 6, totalTokenCount: 20 },
            }),
        },
      } as unknown as GoogleGenAI;

      const adapter = new GeminiLoungeAiAdapter(
        {
          apiKey: 'k',
          chatModel: 'm',
          searchModel: 'm',
          dreamingModel: 'd',
          embeddingModel: 'e',
          maxOutputTokens: 450,
          activePersonaId: 'rebecca',
        },
        searchFailGenAi,
      );

      const reply = await adapter.generateReply({
        uid: 'uid_b_1',
        session: {
          id: 'uid_b_1',
          uid: 'uid_b_1',
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2026-11-24T00:00:00.000Z',
          updatedAt: '2026-11-24T00:00:00.000Z',
        },
        userPrompt: 'Latest news?',
        responseLanguage: 'en',
        userTimezone: 'UTC',
        allowWebSearch: true,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      expect(reply.usedWebSearch).toBe(false);
      expect(reply.emotion).toBe('THOUGHTFUL');
      expect(reply.tokenUsage.totalTokens).toBe(32);
    });
  });
});
