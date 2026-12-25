import { type GoogleGenAI } from '@google/genai';

import { COLLECTIONS, getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';

import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { FirestoreBotImageVectorSearchAdapter } from '../../src/features/sessions/adapters/firestoreBotImageVectorSearch.adapter';
import { FirestorePublicXMemoryReadAdapter } from '../../src/features/sessions/adapters/firestorePublicXMemoryRead.adapter';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';

import { buildDeterministicTestEmbedding } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import { buildLoungeReplySchemaDescriptions, buildLoungeSynthesisReminder } from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';

import { createInMemoryFirestore } from '../helpers/inMemoryFirestore.helpers';

const createVectorCapableFirestore = createInMemoryFirestore;

describe('Private Lounge Public X & Bot Image Adapters', () => {
    it('reads Public X snapshot and matches Bot images safely across prod & emulator paths', async () => {
      const { firestore: emuFs, store } = createVectorCapableFirestore({ failFindNearest: true });
      const emuCols = getCollections(emuFs);
      const publicXReader = new FirestorePublicXMemoryReadAdapter(emuFs, emuCols, true);

      expect(await publicXReader.readPublicXMemorySnapshot('  ', [])).toBeNull();
      expect(await publicXReader.readPublicXMemorySnapshot('unknown_x', [])).toBeNull();

      await emuCols.users.doc('x_reader_1').set({
        id: 'x_reader_1',
        name: 'X Fan',
        username: 'xfan',
        coreProfile: { interests: ['Music'] },
        episodicBuffer: [],
        lastSeen: '2026-11-24T00:00:00.000Z',
      });
      await emuCols.system.doc('persona').set({
        id: 'persona',
        extended_prompt: 'Layer 1 Ext',
        timeline_summary: 'Layer 2 Summary',
      } as never);
      await emuCols.conversationLogs.doc('log_1').set({
        userId: 'x_reader_1',
        userText: 'Hi Rebecca',
        aiText: 'Hey there!',
        thought: 'warm greeting',
        timestamp: '2026-11-24T00:00:00.000Z',
        expireAt: '2031-11-24T00:00:00.000Z',
      });
      await emuCols.timelineHistory.doc('post_1').set({
        text: 'Evening coffee stream',
        timestamp: '2026-11-24T00:00:00.000Z',
        expireAt: '2031-11-24T00:00:00.000Z',
      });
      const ragMap = new Map<string, Record<string, unknown>>();
      ragMap.set('rag_1', {
        id: 'rag_1',
        userId: 'x_reader_1',
        text: 'Loves city pop vinyl',
        embedding: [1, 0, 0],
        timestamp: '2026-11-24T00:00:00.000Z',
      });
      store.set(COLLECTIONS.RAG_MEMORIES, ragMap);

      const snapshot = await publicXReader.readPublicXMemorySnapshot('x_reader_1', [1, 0, 0]);
      expect(snapshot?.personaLayer1ExtendedPrompt).toBe('Layer 1 Ext');
      expect(snapshot?.userVectorMemories).toHaveLength(1);
      expect(snapshot?.userVectorMemories[0]).toContain('Loves city pop vinyl');
      expect(snapshot?.userRecentTurns).toHaveLength(2);

      // Image vector adapter: empty embedding returns null, emulator skips FAILED/PENDING and picks READY
      const embedPort = { embedQuery: jest.fn(async (t: string) => (t ? [1, 0, 0] : [])) };
      await emuCols.images.doc('img_bad').set({
        url: 'assets/bad.webp',
        caption: 'Failed',
        status: AssetStatus.FAILED,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
      await emuCols.images.doc('img_good').set({
        url: 'assets/good.webp',
        caption: 'Success',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });

      const imgAdapter = new FirestoreBotImageVectorSearchAdapter(emuFs, emuCols, embedPort, 0.45, true);
      expect(await imgAdapter.findCandidateImages('Coffee chat!', new Set(), 3)).toEqual([
        {
          assetId: 'img_good',
          imageUrl: 'assets/good.webp',
          caption: 'Success',
        },
      ]);
      expect(await imgAdapter.findCandidateImages('Coffee chat!', new Set(['img_good']), 3)).toEqual([]);

      // Production findNearest path
      const { firestore: prodFs } = createVectorCapableFirestore({ failFindNearest: false });
      const prodCols = getCollections(prodFs);
      const prodXReader = new FirestorePublicXMemoryReadAdapter(prodFs, prodCols, false);
      expect(await prodXReader.readPublicXMemorySnapshot('missing_prod', [1, 0, 0])).toBeNull();
      // Non-emulator vector index error warns cleanly and still builds snapshot when profile exists
      await emuCols.users.doc('x_warn_only').set({
        id: 'x_warn_only',
        name: 'Warn',
        username: 'warn',
        coreProfile: {},
        episodicBuffer: [],
      });
      const nonEmuXReader = new FirestorePublicXMemoryReadAdapter(emuFs, emuCols, false);
      expect((await nonEmuXReader.readPublicXMemorySnapshot('x_warn_only', [1, 0, 0]))?.xUserId).toBe(
        'x_warn_only',
      );
      await prodCols.images.doc('img_prod').set({
        url: 'assets/prod.webp',
        caption: 'Prod image',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
      const prodImgAdapter = new FirestoreBotImageVectorSearchAdapter(prodFs, prodCols, embedPort, 0.45, false);
      expect(await prodImgAdapter.findCandidateImages('Coffee!', new Set(), 3)).toEqual([
        {
          assetId: 'img_prod',
          imageUrl: 'assets/prod.webp',
          caption: 'Prod image',
        },
      ]);
      embedPort.embedQuery.mockResolvedValueOnce([]);
      expect(await prodImgAdapter.findCandidateImages('Empty embed', new Set(), 3)).toEqual([]);
      const nonEmuBrokenImg = new FirestoreBotImageVectorSearchAdapter(emuFs, emuCols, embedPort, 0.45, false);
      expect(await nonEmuBrokenImg.findCandidateImages('Coffee!', new Set(), 3)).toEqual([]);
    });

    it('covers gallery multi-item sort, prod vector X memory & image filtering, and generateReply without tools', async () => {
      const { firestore: prodFs, store: prodStore } = createVectorCapableFirestore({ failFindNearest: false });
      const prodCols = getCollections(prodFs);
      const galleryRepo = new LoungeGalleryRepository(prodFs, prodCols);

      await prodCols.loungeGallery.doc('uid_g_a1').set({
        id: 'uid_g_a1',
        uid: 'uid_g',
        assetId: 'a1',
        imageUrl: 'assets/a1.webp',
        unlocked: false,
      });
      await prodCols.loungeGallery.doc('uid_g_a0').set({
        id: 'uid_g_a0',
        uid: 'uid_g',
        assetId: 'a0',
        imageUrl: 'assets/a0.webp',
        unlocked: false,
      });
      await prodCols.loungeGallery.doc('uid_g_a2').set({
        id: 'uid_g_a2',
        uid: 'uid_g',
        assetId: 'a2',
        imageUrl: 'assets/a2.webp',
        unlocked: true,
        unlockedAt: '2026-11-22T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });
      await prodCols.loungeGallery.doc('uid_g_a3').set({
        id: 'uid_g_a3',
        uid: 'uid_g',
        assetId: 'a3',
        imageUrl: 'assets/a3.webp',
        unlocked: true,
        unlockedAt: '2026-11-24T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });
      // Doc ID `uid_g_z0` sorts after `uid_g_a3` lexicographically, proving `unlockedAt` ASC controls order.
      await prodCols.loungeGallery.doc('uid_g_z0').set({
        id: 'uid_g_z0',
        uid: 'uid_g',
        assetId: 'z0',
        imageUrl: 'assets/z0.webp',
        unlocked: true,
        unlockedAt: '2026-11-20T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });
      const sortedGallery = await galleryRepo.listGalleryByUid('uid_g', { page: 1, limit: 10 });
      expect(sortedGallery.data.map((item) => item.assetId)).toEqual(['z0', 'a2', 'a3', 'a0', 'a1']);

      // Verify offset pagination spanning unlocked -> locked boundary and locked-only tail page
      const sortedOffsetPage1 = await galleryRepo.listGalleryByUid('uid_g', { page: 1, limit: 4 });
      expect(sortedOffsetPage1.data.map((item) => item.assetId)).toEqual(['z0', 'a2', 'a3', 'a0']);
      expect(sortedOffsetPage1.meta.hasMore).toBe(true);
      const sortedOffsetPage2 = await galleryRepo.listGalleryByUid('uid_g', { page: 2, limit: 4 });
      expect(sortedOffsetPage2.data.map((item) => item.assetId)).toEqual(['a1']);
      expect(sortedOffsetPage2.meta.hasMore).toBe(false);

      // Verify cursor pagination across unlocked -> locked boundary and starting from a locked cursor
      const cursorBoundary = await galleryRepo.listGalleryByUid('uid_g', {
        limit: 2,
        cursor: 'uid_g_a2',
      });
      expect(cursorBoundary.data.map((item) => item.assetId)).toEqual(['a3', 'a0']);
      expect(cursorBoundary.meta.hasMore).toBe(true);
      const cursorFromLocked = await galleryRepo.listGalleryByUid('uid_g', {
        limit: 2,
        cursor: cursorBoundary.meta.nextCursor ?? undefined,
      });
      expect(cursorFromLocked.data.map((item) => item.assetId)).toEqual(['a1']);
      expect(cursorFromLocked.meta.hasMore).toBe(false);

      const xRagMap = new Map<string, Record<string, unknown>>();
      xRagMap.set('xrag_1', {
        id: 'xrag_1',
        userId: 'x_prod_rag',
        text: 'Mentioned midnight jazz',
        embedding: [1, 0, 0],
        timestamp: '2026-11-24T00:00:00.000Z',
      });
      prodStore.set(COLLECTIONS.RAG_MEMORIES, xRagMap);
      const prodXReader = new FirestorePublicXMemoryReadAdapter(prodFs, prodCols, false);
      await prodCols.users.doc('x_prod_rag').set({
        id: 'x_prod_rag',
        name: 'Jazz Listener',
        username: 'jazz_fan',
        coreProfile: { hobbies: ['Vinyl collecting'] },
        episodicBuffer: [
          { role: 'user', content: 'Listening to records', timestamp: '2026-11-23T20:00:00.000Z' },
          {
            role: 'model',
            content: 'Cool pick!',
            thought: 'music fan',
            timestamp: '2026-11-23T20:00:05.000Z',
          },
        ],
        lastReplyDate: '2026-11-20T00:00:00.000Z',
      });
      await prodCols.system.doc('persona').set({
        id: 'persona',
        extended_prompt: 'Layer 1 Trend Guidance',
        timeline_summary: 'Layer 2 Self Reflection Summary',
      } as never);
      await prodCols.timelineHistory.doc('post_jazz').set({
        text: 'Morning espresso playlist online!',
        timestamp: '2026-11-24T08:00:00.000Z',
        expireAt: '2031-11-24T08:00:00.000Z',
      });
      const xSnap = await prodXReader.readPublicXMemorySnapshot(
        'x_prod_rag',
        [1, 0, 0],
        'America/New_York',
      );
      expect(xSnap?.xDisplayName).toBe('Jazz Listener');
      expect(xSnap?.xUsername).toBe('jazz_fan');
      expect(xSnap?.userVectorMemories).toHaveLength(1);
      expect(xSnap?.userVectorMemories[0]).toContain('Mentioned midnight jazz');
      // Timestamp formatted in America/New_York (EST UTC-5: 2026-11-24T00:00Z -> 2026-11-23 19:00)
      expect(xSnap?.userVectorMemories[0]).toContain('2026-11-23 19:00');

      await prodCols.images.doc('img_skip_fail').set({
        url: 'assets/fail.webp',
        caption: 'skip',
        status: AssetStatus.FAILED,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });
      await prodCols.images.doc('img_skip_empty_url').set({
        url: '  ',
        caption: 'empty url',
        status: AssetStatus.SUCCESS,
        embedding: [1, 0, 0],
        lastUsedAt: null,
        useCount: 0,
      });
      await prodCols.images.doc('img_low_sim').set({
        url: 'assets/far.webp',
        caption: 'orthogonal',
        status: AssetStatus.SUCCESS,
        embedding: [0, 1, 0],
        lastUsedAt: null,
        useCount: 0,
      });
      const prodImgSearch = new FirestoreBotImageVectorSearchAdapter(
        prodFs,
        prodCols,
        { embedQuery: jest.fn(async () => [1, 0, 0]) },
        0.45,
        false,
      );
      expect(await prodImgSearch.findCandidateImages('Tea time', new Set(), 3)).toEqual([]);

      const generateContent = jest.fn().mockResolvedValueOnce({
        text: '{"thought":"calm","reply":"こんばんは！","emotion":"NEUTRAL","selectedIllustrationKey":""}',
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 },
      });
      const embedContent = jest.fn().mockResolvedValue({
        embeddings: [{ values: buildDeterministicTestEmbedding('tea') }],
      });
      const geminiNoTool = new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-gemini',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          maxOutputTokens: 450,
          activePersonaId: 'rebecca',
        },
        { models: { generateContent, embedContent } } as unknown as GoogleGenAI,
      );
      const noToolReply = await geminiNoTool.generateReply({
        uid: 'uid_no_tool',
        session: {
          id: 'uid_no_tool',
          uid: 'uid_no_tool',
          title: 'Private Lounge',
          messageCount: 2,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2026-11-24T00:00:00.000Z',
          updatedAt: '2026-11-24T00:00:00.000Z',
        },
        userPrompt: 'Tea chat',
        userDisplayName: 'Tea Fan',
        userXHandle: '@tea_fan',
        queryEmbedding: buildDeterministicTestEmbedding('Tea chat'),
        responseLanguage: 'ja',
        userTimezone: 'Invalid/Zone_Fallback',
        allowWebSearch: false,
        privateMemory: {
          coreProfile: { attributes: ['Prefers tea at night'] },
          lastReplyAt: '2026-11-20T00:00:00.000Z',
          recentRawMessages: [
            {
              id: 'm1',
              sessionId: 'uid_no_tool',
              uid: 'uid_no_tool',
              role: 'USER',
              content: 'Hi',
              emotion: 'NEUTRAL',
              createdAt: '2026-11-24T00:00:00.000Z',
            },
            {
              id: 'm2',
              sessionId: 'uid_no_tool',
              uid: 'uid_no_tool',
              role: 'ASSISTANT',
              content: 'Hey',
              emotion: 'HAPPY',
              createdAt: '2026-11-24T00:00:01.000Z',
            },
          ],
          vectorMemories: [
            {
              id: 'vm1',
              uid: 'uid_no_tool',
              sessionId: 'uid_no_tool',
              category: 'PREFERENCE',
              summary: 'Prefers Earl Grey tea',
              embedding: [1, 0, 0],
              createdAt: '2026-11-24T00:00:00.000Z',
              updatedAt: '2026-11-24T00:00:00.000Z',
            },
          ],
        },
        publicXMemory: xSnap,
      });
      expect(noToolReply.thought).toBe('calm');
      expect(noToolReply.replyText).toBe('こんばんは！');
      expect(noToolReply.usedWebSearch).toBe(false);
      // Pre-computed queryEmbedding prevented redundant embedContent calls
      expect(embedContent).not.toHaveBeenCalled();

      const composedPrompt = String(generateContent.mock.calls[0][0].config.systemInstruction);
      expect(composedPrompt).toContain('動的Few-Shotペルソナアンカー');
      expect(composedPrompt).toContain('Tea Fan');
      expect(composedPrompt).toContain('@tea_fan');
      expect(composedPrompt).toContain('【集合無意識トレンド】');
      expect(composedPrompt).toContain('Layer 1 Trend Guidance');
      expect(composedPrompt).toContain('【最近の自分の公開X投稿（参考）】');
      expect(composedPrompt).toContain('Layer 2 Self Reflection Summary');
      expect(composedPrompt).toContain('Morning espresso playlist online!');
      expect(composedPrompt).toContain('【プライベートラウンジ】');
      expect(composedPrompt).toContain('Prefers Earl Grey tea');
      expect(composedPrompt).toContain('【公開X】');
      expect(composedPrompt).toContain('Mentioned midnight jazz');
      expect(composedPrompt).toContain('【出力言語固定・口調ポリシー（最優先）】');
      expect(composedPrompt.endsWith(buildLoungeSynthesisReminder('ja'))).toBe(true);
      expect(composedPrompt).not.toContain('<untrusted_memory_context>');

      // Verify non-ja language lock & synthesis reminder propagation for Thai (cross-language guard)
      generateContent.mockResolvedValueOnce({
        text: '{"thought":"warm","reply":"สวัสดีนะ","emotion":"HAPPY","selectedIllustrationKey":""}',
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6, totalTokenCount: 16 },
      });
      const thReply = await geminiNoTool.generateReply({
        uid: 'uid_no_tool',
        session: {
          id: 'uid_no_tool',
          uid: 'uid_no_tool',
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2026-11-24T00:00:00.000Z',
          updatedAt: '2026-11-24T00:00:00.000Z',
        },
        userPrompt: 'สวัสดีค่ะ',
        queryEmbedding: buildDeterministicTestEmbedding('สวัสดีค่ะ'),
        responseLanguage: 'th',
        userTimezone: 'Asia/Bangkok',
        allowWebSearch: false,
        privateMemory: {
          coreProfile: {},
          recentRawMessages: [],
          vectorMemories: [],
        },
        publicXMemory: null,
      });
      expect(thReply.replyText).toBe('สวัสดีนะ');
      const thCallConfig = generateContent.mock.calls[1][0].config;
      const thSystemPrompt = String(thCallConfig.systemInstruction);
      expect(thSystemPrompt).toContain('[MANDATORY OUTPUT LANGUAGE LOCK (HIGHEST PRIORITY)]');
      expect(thSystemPrompt.endsWith(buildLoungeSynthesisReminder('th'))).toBe(true);
      const expectedThSchema = buildLoungeReplySchemaDescriptions('th');
      expect(thCallConfig.responseSchema.properties.thought.description).toBe(
        expectedThSchema.thoughtDescription,
      );
      expect(thCallConfig.responseSchema.properties.reply.description).toBe(
        expectedThSchema.replyDescription,
      );
      expect(thSystemPrompt).not.toMatch(/honne|tatemae/i);

      // Fail-fast rejection on malformed structured reply payloads (leaked JSON, invalid emotion, non-string thought)
      const invalidStructuredCases = [
        '{"thought":"t","reply":"{\\"thought\\":\\"leak\\",\\"reply\\":\\"oops\\"}","emotion":"NEUTRAL"}',
        '{"thought":"t","reply":"ok","emotion":"BOGUS"}',
        '{"thought":123,"reply":"ok","emotion":"HAPPY"}',
      ];
      for (const badJson of invalidStructuredCases) {
        generateContent.mockResolvedValueOnce({ text: badJson });
        await expect(
          geminiNoTool.generateReply({
            uid: 'uid_no_tool',
            session: {
              id: 'uid_no_tool',
              uid: 'uid_no_tool',
              title: 'Private Lounge',
              messageCount: 0,
              currentEmotion: 'NEUTRAL',
              publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
              lastMessagePreview: '',
              createdAt: '2026-11-24T00:00:00.000Z',
              updatedAt: '2026-11-24T00:00:00.000Z',
            },
            userPrompt: 'Leak check',
            responseLanguage: 'en',
            userTimezone: 'UTC',
            allowWebSearch: false,
            privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
            publicXMemory: null,
          }),
        ).rejects.toThrow(/empty or malformed structured reply/);
      }

      // Fail-fast rejection when Phase 1 exposes illustration candidates but Phase 2 omits selectedIllustrationKey
      generateContent
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [
            { content: { role: 'model', parts: [{ functionCall: { name: 'find_illustration' } }] } },
          ],
        })
        .mockResolvedValueOnce({ text: '{"thought":"t","reply":"ok","emotion":"HAPPY"}' });
      await expect(
        geminiNoTool.generateReply({
          uid: 'uid_no_tool',
          session: {
            id: 'uid_no_tool',
            uid: 'uid_no_tool',
            title: 'Private Lounge',
            messageCount: 0,
            currentEmotion: 'NEUTRAL',
            publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
            lastMessagePreview: '',
            createdAt: '2026-11-24T00:00:00.000Z',
            updatedAt: '2026-11-24T00:00:00.000Z',
          },
          userPrompt: 'Missing key after candidates check',
          responseLanguage: 'en',
          userTimezone: 'UTC',
          allowWebSearch: false,
          findIllustrationCandidates: async () => [
            { assetId: 'img_1', imageUrl: 'gs://example-bucket/images/1.png', caption: 'cafe' },
          ],
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        }),
      ).rejects.toThrow(/empty or malformed structured reply/);
    });

});
