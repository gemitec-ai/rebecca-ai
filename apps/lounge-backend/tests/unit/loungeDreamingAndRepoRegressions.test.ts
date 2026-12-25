import { type GoogleGenAI } from '@google/genai';

import { getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';

import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { FirestoreLoungeDreamingStore } from '../../src/features/dreaming/loungeDreaming.service';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';

import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';

import { LoungeSessionRepository } from '../../src/features/sessions/repositories/loungeSession.repository';

import { createInMemoryFirestore, createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';

const createVectorCapableFirestore = createInMemoryFirestore;
const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

describe('Private Lounge Dreaming Batch & Repository Regressions', () => {
    it('enforces Batch B regressions: cursor pagination, active guards, dreaming starvation/merge, and token metering', async () => {
      const { firestore } = createVectorCapableFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authMock = {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      };
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, authMock);
      const galleryRepo = new LoungeGalleryRepository(firestore, cols);
      const sessionRepo = new LoungeSessionRepository(firestore, cols);

      // recordLoginTimestamp rejects SUSPENDED account & preserves concurrent fields
      await authRepo.createUserWithConsent({
        uid: 'uid_b_1',
        xUserId: 'x_b_1',
        xHandle: '@b1',
        displayName: 'B1 User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 100,
      });
      await authRepo.updateUserStatus('uid_b_1', 'SUSPENDED');
      await expect(
        authRepo.recordLoginTimestamp('uid_b_1', '2026-11-25T00:00:00.000Z'),
      ).rejects.toMatchObject({ statusCode: 403 });

      // unlockGalleryItem returns null without writing when owner is SUSPENDED/DELETING or missing
      expect(
        await galleryRepo.unlockGalleryItem('uid_b_1', 'img_s', 'assets/s.webp', 'uid_b_1'),
      ).toBeNull();
      expect(
        await galleryRepo.unlockGalleryItem('uid_missing', 'img_s', 'assets/s.webp', 'uid_missing'),
      ).toBeNull();

      // Gallery cursor pagination, AssetStatus.SUCCESS allowlist, and write-time TOCTOU guards
      await authRepo.updateUserStatus('uid_b_1', 'ACTIVE');
      await cols.images.doc('img_1').set({
        url: 'assets/1.webp',
        caption: 'ok 1',
        status: AssetStatus.SUCCESS,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });
      await cols.images.doc('img_2').set({
        url: 'assets/2.webp',
        caption: 'ok 2',
        status: AssetStatus.SUCCESS,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });
      await cols.images.doc('img_unknown_status').set({
        url: 'assets/unknown.webp',
        caption: 'unknown',
        status: 'ARCHIVED' as unknown as AssetStatus,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });

      // TOCTOU guard: unlocking a deleted or non-SUCCESS asset must return null without persisting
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

      // TOCTOU guard: appendMessagePair strips image attachment if asset was concurrently deleted
      const strippedTurn = await sessionRepo.appendMessagePair({
        uid: 'uid_b_1',
        sessionId: 'uid_b_1',
        userContent: 'Show me a deleted pic',
        userEmotion: 'NEUTRAL',
        assistantContent: 'Here is my text reply anyway',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
        imageAssetId: 'img_deleted',
        imageUrl: 'assets/del.webp',
      });
      expect(strippedTurn.assistantMessage.content).toBe('Here is my text reply anyway');
      expect(strippedTurn.assistantMessage.imageAssetId).toBeUndefined();
      expect(strippedTurn.assistantMessage.imageUrl).toBeUndefined();

      // Valid SUCCESS asset is attached cleanly on appendMessagePair
      const attachedTurn = await sessionRepo.appendMessagePair({
        uid: 'uid_b_1',
        sessionId: 'uid_b_1',
        userContent: 'Show me an active pic',
        userEmotion: 'NEUTRAL',
        assistantContent: 'Here you go!',
        assistantEmotion: 'HAPPY',
        assistantTokenUsage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
        imageAssetId: 'img_1',
        imageUrl: 'assets/1.webp',
      });
      expect(attachedTurn.assistantMessage.imageAssetId).toBe('img_1');
      expect(attachedTurn.assistantMessage.imageUrl).toBe('assets/1.webp');
      expect('imageCaption' in attachedTurn.assistantMessage).toBe(false);
      const persistedAttachedSnap = await cols.loungeMessages
        .doc(attachedTurn.assistantMessage.id)
        .get();
      expect(persistedAttachedSnap.data()?.imageCaption).toBe('ok 1');
      const persistedStrippedSnap = await cols.loungeMessages
        .doc(strippedTurn.assistantMessage.id)
        .get();
      expect(persistedStrippedSnap.data()?.imageCaption).toBeUndefined();

      await galleryRepo.unlockGalleryItem('uid_b_1', 'img_1', 'assets/1.webp', 'uid_b_1');
      await galleryRepo.unlockGalleryItem('uid_b_1', 'img_2', 'assets/2.webp', 'uid_b_1');
      const gPage1 = await galleryRepo.listGalleryByUid('uid_b_1', { limit: 1 });
      expect(gPage1.meta.hasMore).toBe(true);
      expect(gPage1.summary.totalCount).toBe(2);
      expect(gPage1.data[0].assetId).toBe('img_1');
      const gPage2 = await galleryRepo.listGalleryByUid('uid_b_1', {
        limit: 1,
        cursor: gPage1.meta.nextCursor ?? undefined,
      });
      expect(gPage2.data).toHaveLength(1);
      expect(gPage2.data[0].assetId).toBe('img_2');
      expect(gPage2.data[0].id).not.toBe(gPage1.data[0].id);

      // Locked catalog placeholder synthesis when readyCatalogCount > unlockedCount
      for (const id of ['img_ok_3', 'img_ok_4', 'img_ok_5']) {
        await cols.images.doc(id).set({
          url: `assets/${id}.webp`,
          caption: id,
          status: AssetStatus.SUCCESS,
          embedding: [1, 0, 0],
          lastUsedAt: null,
          useCount: 0,
        });
      }
      const catalogPage1 = await galleryRepo.listGalleryByUid('uid_b_1', { page: 1, limit: 3 });
      expect(catalogPage1.summary).toEqual({ unlockedCount: 2, totalCount: 5 });
      expect(catalogPage1.meta).toEqual({
        totalItems: 5,
        totalPages: 2,
        currentPage: 1,
        limit: 3,
        nextCursor: null,
        hasMore: true,
      });
      expect(catalogPage1.data.filter((item) => item.unlocked)).toHaveLength(2);
      expect(catalogPage1.data[2]).toEqual({
        id: 'uid_b_1_locked_3',
        uid: 'uid_b_1',
        assetId: 'locked_3',
        imageUrl: '',
        unlocked: false,
      });

      const catalogPage2 = await galleryRepo.listGalleryByUid('uid_b_1', { page: 2, limit: 3 });
      expect(catalogPage2.meta).toEqual({
        totalItems: 5,
        totalPages: 2,
        currentPage: 2,
        limit: 3,
        nextCursor: null,
        hasMore: false,
      });
      expect(catalogPage2.data).toEqual([
        {
          id: 'uid_b_1_locked_4',
          uid: 'uid_b_1',
          assetId: 'locked_4',
          imageUrl: '',
          unlocked: false,
        },
        {
          id: 'uid_b_1_locked_5',
          uid: 'uid_b_1',
          assetId: 'locked_5',
          imageUrl: '',
          unlocked: false,
        },
      ]);

      const clampedCatalogPage = await galleryRepo.listGalleryByUid('uid_b_1', {
        page: 99,
        limit: 3,
      });
      expect(clampedCatalogPage.meta.currentPage).toBe(2);
      expect(clampedCatalogPage.data).toHaveLength(2);

      // Dreaming cursor scan skips already-dreamed users (>pageSize) and merges concurrent buffer appends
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
          lastDreamedAt: id === 'u_03_pending' ? '2026-11-20T00:00:00.000Z' : '2026-11-25T00:00:00.000Z',
          disclaimerConsent: createConsent(1),
          createdAt: '2026-11-20T00:00:00.000Z',
          updatedAt: id === 'u_03_pending' ? '2026-11-24T02:00:00.000Z' : '2026-11-24T01:00:00.000Z',
          lastLoginAt: '2026-11-24T01:00:00.000Z',
        });
      }
      const pagedStore = new FirestoreLoungeDreamingStore(firestore, cols, 5, 2);
      const candidates = await pagedStore.listConsolidationCandidates();
      expect(candidates.map((c) => c.id)).toEqual(['u_03_pending']);

      const existingPending = (await cols.loungeUsers.doc('u_03_pending').get()).data()!;
      await cols.loungeUsers.doc('u_03_pending').set({
        ...existingPending,
        episodicBuffer: [
          ...(existingPending.episodicBuffer ?? []),
          { role: 'user', content: 'Concurrent turn!', timestamp: '2026-11-24T03:00:00.000Z' },
        ],
        updatedAt: '2026-11-24T03:00:00.000Z',
      });
      await pagedStore.updateCoreProfile(
        'u_03_pending',
        { attributes: ['Merged'], preferences: [], concerns: [], important_memories: [] },
        existingPending.episodicBuffer ?? [],
        '2026-11-24T04:00:00.000Z',
      );
      const mergedUser = (await cols.loungeUsers.doc('u_03_pending').get()).data()!;
      expect(mergedUser.episodicBuffer?.some((e) => e.content === 'Concurrent turn!')).toBe(true);
      expect(Date.parse(mergedUser.updatedAt)).toBeGreaterThan(Date.parse(mergedUser.lastDreamedAt!));

      // Auxiliary token metering + failed search_web does NOT consume quota
      const searchFailGenAi = {
        models: {
          embedContent: jest.fn(),
          generateContent: jest
            .fn()
            .mockResolvedValueOnce({
              functionCalls: [{ name: 'search_web', args: { query: 'news' } }],
              candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'search_web' } }] } }],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
            })
            .mockRejectedValueOnce(new Error('Google Search timeout'))
            .mockResolvedValueOnce({
              text: '{"thought":"fallback cleanly","reply":"Looks like search is unavailable right now!","emotion":"THOUGHTFUL","selectedIllustrationKey":""}',
              usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 6, totalTokenCount: 20 },
            }),
        },
      } as unknown as GoogleGenAI;
      const adapterB = new GeminiLoungeAiAdapter(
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
      const searchFailReply = await adapterB.generateReply({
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
      expect(searchFailReply.usedWebSearch).toBe(false);
      expect(searchFailReply.emotion).toBe('THOUGHTFUL');
      expect(searchFailReply.tokenUsage.totalTokens).toBe(32);
    });

});
