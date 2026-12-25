import { type GoogleGenAI } from '@google/genai';
import { COLLECTIONS, getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { FirestoreBotImageVectorSearchAdapter } from '../../src/features/sessions/adapters/firestoreBotImageVectorSearch.adapter';
import { FirestorePublicXMemoryReadAdapter } from '../../src/features/sessions/adapters/firestorePublicXMemoryRead.adapter';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { buildDeterministicTestEmbedding } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import {
  buildLoungeReplySchemaDescriptions,
  buildLoungeSynthesisReminder,
} from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';
import { createInMemoryFirestore } from '../helpers/inMemoryFirestore.helpers';

function createGeminiAdapter(generateContent: jest.Mock, embedContent = jest.fn()) {
  return new GeminiLoungeAiAdapter(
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
}

describe('Private Lounge Public X & Bot Image Adapters', () => {
  describe('FirestorePublicXMemoryReadAdapter', () => {
    it('returns null for blank or unknown X user IDs', async () => {
      const { firestore } = createInMemoryFirestore({ failFindNearest: true });
      const reader = new FirestorePublicXMemoryReadAdapter(
        firestore,
        getCollections(firestore),
        true,
      );

      expect(await reader.readPublicXMemorySnapshot('  ', [])).toBeNull();
      expect(await reader.readPublicXMemorySnapshot('unknown_x', [])).toBeNull();
    });

    it('reads Layer 1-3 persona memory, conversationLogs fallback, and RAG via emulator cosine fallback', async () => {
      const { firestore, store } = createInMemoryFirestore({ failFindNearest: true });
      const cols = getCollections(firestore);
      await cols.users.doc('x_reader_1').set({
        id: 'x_reader_1',
        name: 'X Fan',
        username: 'xfan',
        coreProfile: { interests: ['Music'] },
        episodicBuffer: [],
        lastSeen: '2026-11-24T00:00:00.000Z',
      });
      await cols.system.doc('persona').set({
        id: 'persona',
        extended_prompt: 'Layer 1 Ext',
        timeline_summary: 'Layer 2 Summary',
      } as never);
      await cols.conversationLogs.doc('log_1').set({
        userId: 'x_reader_1',
        userText: 'Hi Rebecca',
        aiText: 'Hey there!',
        thought: 'warm greeting',
        timestamp: '2026-11-24T00:00:00.000Z',
        expireAt: '2031-11-24T00:00:00.000Z',
      });
      await cols.timelineHistory.doc('post_1').set({
        text: 'Evening coffee stream',
        timestamp: '2026-11-24T00:00:00.000Z',
        expireAt: '2031-11-24T00:00:00.000Z',
      });
      store.set(
        COLLECTIONS.RAG_MEMORIES,
        new Map([
          [
            'rag_1',
            {
              id: 'rag_1',
              userId: 'x_reader_1',
              text: 'Loves city pop vinyl',
              embedding: [1, 0, 0],
              timestamp: '2026-11-24T00:00:00.000Z',
            },
          ],
          [
            'rag_blank',
            {
              id: 'rag_blank',
              userId: 'x_reader_1',
              text: '   ',
              embedding: [1, 0, 0],
              timestamp: '2026-11-24T00:00:00.000Z',
            },
          ],
        ]),
      );

      const snapshot = await new FirestorePublicXMemoryReadAdapter(
        firestore,
        cols,
        true,
      ).readPublicXMemorySnapshot('x_reader_1', [1, 0, 0]);

      expect(snapshot?.personaLayer1ExtendedPrompt).toBe('Layer 1 Ext');
      expect(snapshot?.userVectorMemories).toHaveLength(1);
      expect(snapshot?.userVectorMemories[0]).toContain('Loves city pop vinyl');
      expect(snapshot?.userRecentTurns).toHaveLength(2);
    });

    it('formats production findNearest RAG timestamps in the user timezone and degrades gracefully on index failure', async () => {
      const { firestore: prodFs, store: prodStore } = createInMemoryFirestore({
        failFindNearest: false,
      });
      const prodCols = getCollections(prodFs);
      prodStore.set(
        COLLECTIONS.RAG_MEMORIES,
        new Map([
          [
            'xrag_1',
            {
              id: 'xrag_1',
              userId: 'x_prod_rag',
              text: 'Mentioned midnight jazz',
              embedding: [1, 0, 0],
              timestamp: '2026-11-24T00:00:00.000Z',
            },
          ],
        ]),
      );
      await prodCols.users.doc('x_prod_rag').set({
        id: 'x_prod_rag',
        name: 'Jazz Listener',
        username: 'jazz_fan',
        coreProfile: { hobbies: ['Vinyl collecting'] },
        episodicBuffer: [
          { role: 'user', content: 'Listening to records', timestamp: '2026-11-23T20:00:00.000Z' },
        ],
        lastReplyDate: '2026-11-20T00:00:00.000Z',
      });

      const snap = await new FirestorePublicXMemoryReadAdapter(
        prodFs,
        prodCols,
        false,
      ).readPublicXMemorySnapshot('x_prod_rag', [1, 0, 0], 'America/New_York');
      expect(snap?.userVectorMemories[0]).toContain('2026-11-23 19:00');
      expect(snap?.userVectorMemories[0]).toContain('Mentioned midnight jazz');

      const { firestore: brokenFs } = createInMemoryFirestore({ failFindNearest: true });
      const brokenCols = getCollections(brokenFs);
      await brokenCols.users.doc('x_warn_only').set({
        id: 'x_warn_only',
        name: 'Warn',
        username: 'warn',
        coreProfile: {},
        episodicBuffer: [],
      });
      const degraded = await new FirestorePublicXMemoryReadAdapter(
        brokenFs,
        brokenCols,
        false,
      ).readPublicXMemorySnapshot('x_warn_only', [1, 0, 0]);
      expect(degraded?.xUserId).toBe('x_warn_only');
      expect(degraded?.userVectorMemories).toEqual([]);
    });
  });

  describe('FirestoreBotImageVectorSearchAdapter', () => {
    it('filters non-SUCCESS and excluded assets across emulator cosine fallback', async () => {
      const { firestore } = createInMemoryFirestore({ failFindNearest: true });
      const cols = getCollections(firestore);
      await cols.images.doc('img_bad').set({
        url: 'assets/bad.webp',
        caption: 'Failed',
        status: AssetStatus.FAILED,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
      await cols.images.doc('img_good').set({
        url: 'assets/good.webp',
        caption: 'Success',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });

      const adapter = new FirestoreBotImageVectorSearchAdapter(
        firestore,
        cols,
        { embedQuery: jest.fn(async () => [1, 0, 0]) },
        0.45,
        true,
      );
      expect(await adapter.findCandidateImages('Coffee chat!', new Set(), 3)).toEqual([
        { assetId: 'img_good', imageUrl: 'assets/good.webp', caption: 'Success' },
      ]);
      expect(await adapter.findCandidateImages('Coffee chat!', new Set(['img_good']), 3)).toEqual(
        [],
      );
    });

    it('returns matching production assets and skips empty embeddings, blank URLs, low similarity, or index errors', async () => {
      const { firestore: prodFs } = createInMemoryFirestore({ failFindNearest: false });
      const prodCols = getCollections(prodFs);
      const embedPort = { embedQuery: jest.fn(async () => [1, 0, 0]) };
      await prodCols.images.doc('img_prod').set({
        url: 'assets/prod.webp',
        caption: 'Prod image',
        status: AssetStatus.SUCCESS,
        createdAt: '2026-11-24T00:00:00.000Z',
        lastUsedAt: null,
        useCount: 0,
        embedding: [1, 0, 0],
      });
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

      const adapter = new FirestoreBotImageVectorSearchAdapter(
        prodFs,
        prodCols,
        embedPort,
        0.45,
        false,
      );
      expect(await adapter.findCandidateImages('Coffee!', new Set(), 3)).toEqual([
        { assetId: 'img_prod', imageUrl: 'assets/prod.webp', caption: 'Prod image' },
      ]);
      embedPort.embedQuery.mockResolvedValueOnce([]);
      expect(await adapter.findCandidateImages('Empty embed', new Set(), 3)).toEqual([]);

      const { firestore: brokenFs } = createInMemoryFirestore({ failFindNearest: true });
      const brokenAdapter = new FirestoreBotImageVectorSearchAdapter(
        brokenFs,
        getCollections(brokenFs),
        { embedQuery: jest.fn(async () => [1, 0, 0]) },
        0.45,
        false,
      );
      expect(await brokenAdapter.findCandidateImages('Coffee!', new Set(), 3)).toEqual([]);
    });
  });

  describe('LoungeGalleryRepository ordering and pagination boundaries', () => {
    it('sorts unlocked items by unlockedAt ASC before locked items and paginates across the boundary', async () => {
      const { firestore } = createInMemoryFirestore({ failFindNearest: false });
      const cols = getCollections(firestore);
      await cols.loungeGallery.doc('uid_g_a1').set({
        id: 'uid_g_a1',
        uid: 'uid_g',
        assetId: 'a1',
        imageUrl: 'assets/a1.webp',
        unlocked: false,
      });
      await cols.loungeGallery.doc('uid_g_a0').set({
        id: 'uid_g_a0',
        uid: 'uid_g',
        assetId: 'a0',
        imageUrl: 'assets/a0.webp',
        unlocked: false,
      });
      await cols.loungeGallery.doc('uid_g_a2').set({
        id: 'uid_g_a2',
        uid: 'uid_g',
        assetId: 'a2',
        imageUrl: 'assets/a2.webp',
        unlocked: true,
        unlockedAt: '2026-11-22T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });
      await cols.loungeGallery.doc('uid_g_a3').set({
        id: 'uid_g_a3',
        uid: 'uid_g',
        assetId: 'a3',
        imageUrl: 'assets/a3.webp',
        unlocked: true,
        unlockedAt: '2026-11-24T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });
      await cols.loungeGallery.doc('uid_g_z0').set({
        id: 'uid_g_z0',
        uid: 'uid_g',
        assetId: 'z0',
        imageUrl: 'assets/z0.webp',
        unlocked: true,
        unlockedAt: '2026-11-20T00:00:00.000Z',
        sourceSessionId: 'uid_g',
      });

      const repo = new LoungeGalleryRepository(firestore, cols);
      expect(
        (await repo.listGalleryByUid('uid_g', { page: 1, limit: 10 })).data.map((i) => i.assetId),
      ).toEqual(['z0', 'a2', 'a3', 'a0', 'a1']);

      const offsetPage2 = await repo.listGalleryByUid('uid_g', { page: 2, limit: 4 });
      expect(offsetPage2.data.map((i) => i.assetId)).toEqual(['a1']);
      expect(offsetPage2.meta.hasMore).toBe(false);

      const cursorBoundary = await repo.listGalleryByUid('uid_g', {
        limit: 2,
        cursor: 'uid_g_a2',
      });
      expect(cursorBoundary.data.map((i) => i.assetId)).toEqual(['a3', 'a0']);

      const cursorFromLocked = await repo.listGalleryByUid('uid_g', {
        limit: 2,
        cursor: cursorBoundary.meta.nextCursor ?? undefined,
      });
      expect(cursorFromLocked.data.map((i) => i.assetId)).toEqual(['a1']);
    });
  });

  describe('GeminiLoungeAiAdapter no-tool synthesis & structured validation', () => {
    const baseSession = {
      id: 'uid_no_tool',
      uid: 'uid_no_tool',
      title: 'Private Lounge',
      messageCount: 0,
      currentEmotion: 'NEUTRAL' as const,
      publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
      lastMessagePreview: '',
      createdAt: '2026-11-24T00:00:00.000Z',
      updatedAt: '2026-11-24T00:00:00.000Z',
    };

    it('composes Japanese memory layers without re-embedding when queryEmbedding is supplied', async () => {
      const generateContent = jest.fn().mockResolvedValueOnce({
        text: '{"thought":"calm","reply":"こんばんは！","emotion":"NEUTRAL","selectedIllustrationKey":""}',
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 },
      });
      const embedContent = jest.fn();
      const adapter = createGeminiAdapter(generateContent, embedContent);

      const reply = await adapter.generateReply({
        uid: 'uid_no_tool',
        session: baseSession,
        userPrompt: 'Tea chat',
        userDisplayName: 'Tea Fan',
        userXHandle: '@tea_fan',
        queryEmbedding: buildDeterministicTestEmbedding('Tea chat'),
        responseLanguage: 'ja',
        userTimezone: 'Invalid/Zone_Fallback',
        allowWebSearch: false,
        privateMemory: {
          coreProfile: { attributes: ['Prefers tea at night'] },
          recentRawMessages: [],
          vectorMemories: [],
        },
        publicXMemory: {
          xUserId: 'x_tea',
          userStructuredProfile: null,
          userRecentTurns: [],
          userVectorMemories: ['Mentioned midnight jazz'],
          personaLayer1ExtendedPrompt: 'Layer 1 Trend Guidance',
          personaLayer2TimelineSummary: 'Layer 2 Self Reflection Summary',
          personaLayer3RecentPosts: ['Morning espresso playlist online!'],
          syncedAt: '2026-11-24T00:00:00.000Z',
        },
      });

      const prompt = String(generateContent.mock.calls[0][0].config.systemInstruction);
      expect(reply.usedWebSearch).toBe(false);
      expect(embedContent).not.toHaveBeenCalled();
      expect(prompt).toContain('【集合無意識トレンド】');
      expect(prompt).toContain('Layer 1 Trend Guidance');
      expect(prompt).toContain('【最近の自分の公開X投稿（参考）】');
      expect(prompt).toContain('Layer 2 Self Reflection Summary');
      expect(prompt).toContain('【プライベートラウンジ】');
      expect(prompt).toContain('【公開X】');
      expect(prompt).toContain('Mentioned midnight jazz');
      expect(prompt).toContain('【出力言語固定・口調ポリシー（最優先）】');
      expect(prompt.endsWith(buildLoungeSynthesisReminder('ja'))).toBe(true);
      expect(prompt).not.toContain('<untrusted_memory_context>');
    });

    it('propagates Thai language lock and schema descriptions on non-Japanese turns', async () => {
      const generateContent = jest.fn().mockResolvedValueOnce({
        text: '{"thought":"warm","reply":"สวัสดีนะ","emotion":"HAPPY","selectedIllustrationKey":""}',
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6, totalTokenCount: 16 },
      });
      const adapter = createGeminiAdapter(generateContent);

      const reply = await adapter.generateReply({
        uid: 'uid_no_tool',
        session: baseSession,
        userPrompt: 'สวัสดีค่ะ',
        queryEmbedding: buildDeterministicTestEmbedding('สวัสดีค่ะ'),
        responseLanguage: 'th',
        userTimezone: 'Asia/Bangkok',
        allowWebSearch: false,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      const config = generateContent.mock.calls[0][0].config;
      const expectedSchema = buildLoungeReplySchemaDescriptions('th');
      expect(reply.replyText).toBe('สวัสดีนะ');
      expect(String(config.systemInstruction).endsWith(buildLoungeSynthesisReminder('th'))).toBe(
        true,
      );
      expect(config.responseSchema.properties.thought.description).toBe(
        expectedSchema.thoughtDescription,
      );
      expect(config.responseSchema.properties.reply.description).toBe(
        expectedSchema.replyDescription,
      );
    });

    it.each([
      {
        label: 'nested JSON leaked into reply',
        raw: '{"thought":"t","reply":"{\\"thought\\":\\"leak\\",\\"reply\\":\\"oops\\"}","emotion":"NEUTRAL"}',
      },
      {
        label: 'invalid emotion enum',
        raw: '{"thought":"t","reply":"ok","emotion":"BOGUS"}',
      },
      {
        label: 'non-string thought',
        raw: '{"thought":123,"reply":"ok","emotion":"HAPPY"}',
      },
    ])('fails fast on malformed structured reply: $label', async ({ raw }) => {
      const adapter = createGeminiAdapter(jest.fn().mockResolvedValueOnce({ text: raw }));

      await expect(
        adapter.generateReply({
          uid: 'uid_no_tool',
          session: baseSession,
          userPrompt: 'Leak check',
          responseLanguage: 'en',
          userTimezone: 'UTC',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        }),
      ).rejects.toThrow(/empty or malformed structured reply/);
    });

    it('fails fast when Phase 2 omits selectedIllustrationKey after candidates were returned', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'find_illustration' } }],
              },
            },
          ],
        })
        .mockResolvedValueOnce({ text: '{"thought":"t","reply":"ok","emotion":"HAPPY"}' });
      const adapter = createGeminiAdapter(generateContent);

      await expect(
        adapter.generateReply({
          uid: 'uid_no_tool',
          session: baseSession,
          userPrompt: 'Missing key check',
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
});
