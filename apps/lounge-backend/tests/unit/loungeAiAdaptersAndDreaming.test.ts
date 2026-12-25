import { ApiError, FinishReason, ThinkingLevel, type GoogleGenAI } from '@google/genai';
import express from 'express';
import request from 'supertest';
import { COLLECTIONS, getCollections } from '@rebecca/db';
import { AssetStatus } from '@rebecca/types';
import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import {
  createLoungeBatchRouter,
  FirestoreLoungeDreamingStore,
  LoungeDreamingBatchService,
} from '../../src/features/dreaming/loungeDreaming.service';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { FirestoreBotImageVectorSearchAdapter } from '../../src/features/sessions/adapters/firestoreBotImageVectorSearch.adapter';
import { FirestorePublicXMemoryReadAdapter } from '../../src/features/sessions/adapters/firestorePublicXMemoryRead.adapter';
import {
  GeminiLoungeAiAdapter,
  parseAndNormalizeCoreProfile,
} from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { executeWithGeminiRetry } from '../../src/features/sessions/adapters/geminiRetry.helpers';
import {
  buildDeterministicTestEmbedding,
  LocalEmulatorLoungeAiAdapter,
} from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import {
  buildLoungeEmotionSchemaDescription,
  buildLoungeReplySchemaDescriptions,
  buildLoungeSelectedIllustrationKeySchemaDescription,
  buildLoungeSynthesisReminder,
} from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';
import { LoungeSessionRepository } from '../../src/features/sessions/repositories/loungeSession.repository';
import { createLoungeBatchAuthMiddleware } from '../../src/middleware/loungeBatchAuth';
import { LoungeUpstreamUnavailableError } from '../../src/utils/errors';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

const createVectorCapableFirestore = createInMemoryFirestore;
const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

describe('Private Lounge AI Adapters & Nightly Dreaming Batch', () => {
  describe('AI Adapters (Public X Read, Image Vector Match, Gemini Tool Loop) & Nightly Dreaming Batch', () => {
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

    it('invokes Gemini Flash-Lite ReAct search_web & find_illustration tool loops with opaque-key resolution, MAX_TOKENS fail-fast, retry guards, LocalEmulator adapter & Dreaming endpoint', async () => {
      const embedContent = jest.fn().mockResolvedValue({
        embeddings: [{ values: buildDeterministicTestEmbedding('coffee') }],
      });
      const generateContent = jest
        .fn()
        // 1) Single-round parallel Phase 1 dispatches both search_web and find_illustration together
        .mockResolvedValueOnce({
          functionCalls: [
            { name: 'search_web', args: { query: 'Tokyo weather' } },
            { name: 'find_illustration', args: { sceneQuery: '晴れの屋外カフェで微笑む' } },
          ],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { functionCall: { name: 'search_web' } },
                  { functionCall: { name: 'find_illustration' } },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 11, totalTokenCount: 31 },
        })
        // 2) executeWebSearch Google Search grounding call (runs concurrently with find_illustration)
        .mockResolvedValueOnce({ text: 'Clear skies 18C in Tokyo.' })
        // 3) Phase 2 full-context synthesis structured JSON reply including emotion & selectedIllustrationKey
        .mockResolvedValueOnce({
          text: '{"thought":"warm reply after checking forecast and illustration","reply":"東京は18℃で晴れみたいだよ！","emotion":"EXCITED","selectedIllustrationKey":"cand_1"}',
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 15, totalTokenCount: 45 },
        })
        // 4) Dreaming synthesis JSON response
        .mockResolvedValueOnce({
          text: '{"attributes":["Tokyo"],"preferences":["City Pop","Weather"],"concerns":[],"important_memories":[]}',
        });

      const fakeGenAi = { models: { embedContent, generateContent } } as unknown as GoogleGenAI;
      const sleepStub = jest.fn<Promise<void>, [number]>(async () => undefined);
      const geminiAdapter = new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-gemini-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          thinkingLevel: 'MEDIUM',
          maxOutputTokens: 2048,
          activePersonaId: 'rebecca',
          retryDelaysMs: [10, 20],
          sleep: sleepStub,
        },
        fakeGenAi,
      );

      const mockSession = {
        id: 'uid_ai_1',
        uid: 'uid_ai_1',
        title: 'Private Lounge',
        messageCount: 0,
        currentEmotion: 'NEUTRAL' as const,
        publicXMemorySyncedAt: '2026-11-24T00:00:00.000Z',
        lastMessagePreview: '',
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
      };
      const illustrationLookup = jest.fn(async () => [
        {
          assetId: 'img_blank_caption',
          imageUrl: 'gs://example-bucket/images/blank.png',
          caption: '   ',
        },
        {
          assetId: 'img_sunny_cafe',
          imageUrl: 'gs://example-bucket/images/sunny.png',
          caption: '晴れの屋外カフェで微笑む',
        },
      ]);

      const reply = await geminiAdapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: '今日の東京の天気教えて！',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        findIllustrationCandidates: illustrationLookup,
        privateMemory: {
          coreProfile: { attributes: ['Espresso lover'] },
          recentRawMessages: [],
          vectorMemories: [],
        },
        publicXMemory: null,
      });
      expect(reply.usedWebSearch).toBe(true);
      expect(reply.thought).toBe('warm reply after checking forecast and illustration');
      expect(reply.replyText).toBe('東京は18℃で晴れみたいだよ！');
      expect(reply.emotion).toBe('EXCITED');
      expect(reply.matchedIllustration).toEqual({
        assetId: 'img_sunny_cafe',
        imageUrl: 'gs://example-bucket/images/sunny.png',
        caption: '晴れの屋外カフェで微笑む',
      });
      expect(reply.tokenUsage.totalTokens).toBe(76);
      expect(illustrationLookup).toHaveBeenCalledWith('晴れの屋外カフェで微笑む');

      // Verify compact single-round parallel Phase 1 + full-context Phase 2 synthesis (no wasted Round 2)
      const toolRoundCallConfig = generateContent.mock.calls[0][0].config;
      expect(generateContent.mock.calls[0][0].model).toBe('gemini-3.5-flash-lite');
      expect(generateContent.mock.calls[1][0].model).toBe('gemini-3.1-flash-lite');
      expect(toolRoundCallConfig.tools).toBeDefined();
      expect(toolRoundCallConfig.responseSchema).toBeUndefined();
      expect(toolRoundCallConfig.responseMimeType).toBeUndefined();
      expect(toolRoundCallConfig.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MINIMAL });
      expect(toolRoundCallConfig.maxOutputTokens).toBe(256);
      expect(String(toolRoundCallConfig.systemInstruction)).toContain('[Tool Dispatch Phase]');
      expect(String(toolRoundCallConfig.systemInstruction)).not.toContain('Espresso lover');
      expect(String(toolRoundCallConfig.systemInstruction)).not.toContain('Dynamic Few-Shot');
      const synthesisCallConfig = generateContent.mock.calls[2][0].config;
      expect(synthesisCallConfig.responseMimeType).toBe('application/json');
      expect(synthesisCallConfig.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MEDIUM });
      expect(String(synthesisCallConfig.systemInstruction)).toContain('Espresso lover');
      expect(synthesisCallConfig.responseSchema.properties.emotion.description).toBe(
        buildLoungeEmotionSchemaDescription(),
      );
      expect(synthesisCallConfig.responseSchema.properties.selectedIllustrationKey.description).toBe(
        buildLoungeSelectedIllustrationKeySchemaDescription(),
      );
      expect(synthesisCallConfig.responseSchema.properties.selectedIllustrationKey.enum).toEqual([
        'NONE',
        'cand_1',
      ]);
      expect(synthesisCallConfig.responseSchema.required).toEqual([
        'thought',
        'reply',
        'emotion',
        'selectedIllustrationKey',
      ]);

      // Verify compact Phase 1 strips thought/imageCaption & injects cooldown while Phase 2 keeps full history
      const pacingGenerateContent = jest
        .fn()
        .mockResolvedValueOnce({
          text: 'NO_TOOL',
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 2, totalTokenCount: 17 },
        })
        .mockResolvedValueOnce({
          text: '{"thought":"kept warm","reply":"いい写真ね！","emotion":"HAPPY","imageSummary":"展示会場の看板写真。"}',
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
        });
      const pacingAdapter = new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-gemini-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          thinkingLevel: 'MEDIUM',
          maxOutputTokens: 2048,
          activePersonaId: 'rebecca',
        },
        { models: { embedContent, generateContent: pacingGenerateContent } } as unknown as GoogleGenAI,
      );
      await pacingAdapter.generateReply({
        uid: 'uid_pacing_1',
        session: mockSession,
        userPrompt: 'どうかな？',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: false,
        findIllustrationCandidates: illustrationLookup,
        attachedImage: { base64: 'dGVzdA==', mimeType: 'image/webp' },
        privateMemory: {
          coreProfile: {},
          recentRawMessages: [
            {
              id: 'pm_1',
              sessionId: 'uid_pacing_1',
              uid: 'uid_pacing_1',
              role: 'USER',
              content: '前回の質問',
              emotion: 'NEUTRAL',
              createdAt: '2026-11-24T00:00:00.000Z',
            },
            {
              id: 'pm_2',
              sessionId: 'uid_pacing_1',
              uid: 'uid_pacing_1',
              role: 'ASSISTANT',
              content: '前回の返答',
              thought: 'SECRET_INNER_THOUGHT_FOR_SYNTHESIS',
              emotion: 'HAPPY',
              imageAssetId: 'img_recent_1',
              imageCaption: 'ARCHIVAL_CAPTION_FOR_SYNTHESIS',
              createdAt: '2026-11-24T00:00:01.000Z',
            },
          ],
          vectorMemories: [],
        },
        publicXMemory: null,
      });
      const toolDispatchCall = pacingGenerateContent.mock.calls[0][0];
      const synthesisCall = pacingGenerateContent.mock.calls[1][0];
      expect(String(toolDispatchCall.config.systemInstruction)).toContain(
        'SUPPRESSED this turn because the user shared an image',
      );
      const toolDispatchSerialized = JSON.stringify(toolDispatchCall.contents);
      const synthesisSerialized = JSON.stringify(synthesisCall.contents);
      expect(toolDispatchSerialized).not.toContain('SECRET_INNER_THOUGHT_FOR_SYNTHESIS');
      expect(toolDispatchSerialized).not.toContain('ARCHIVAL_CAPTION_FOR_SYNTHESIS');
      expect(toolDispatchSerialized).not.toContain('dGVzdA==');
      expect(synthesisSerialized).toContain('SECRET_INNER_THOUGHT_FOR_SYNTHESIS');
      expect(synthesisSerialized).toContain('ARCHIVAL_CAPTION_FOR_SYNTHESIS');
      expect(synthesisSerialized).toContain('dGVzdA==');

      // When allowWebSearch=true, attachedImage IS retained in Phase 1 so search_web can inspect it.
      pacingGenerateContent
        .mockResolvedValueOnce({
          text: 'NO_TOOL',
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 2, totalTokenCount: 17 },
        })
        .mockResolvedValueOnce({
          text: '{"thought":"checked photo","reply":"素敵ね！","emotion":"HAPPY","imageSummary":"展示会場の写真。"}',
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
        });
      await pacingAdapter.generateReply({
        uid: 'uid_pacing_2',
        session: mockSession,
        userPrompt: 'これ何の展示会？',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        findIllustrationCandidates: illustrationLookup,
        attachedImage: { base64: 'dGVzdA==', mimeType: 'image/webp' },
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      expect(JSON.stringify(pacingGenerateContent.mock.calls[2][0].contents)).toContain('dGVzdA==');

      // LocalEmulatorLoungeAiAdapter: neutral, character-agnostic, no regex heuristics
      const localAi = new LocalEmulatorLoungeAiAdapter();
      expect(await localAi.embedQuery('')).toEqual([]);
      expect((await localAi.embedQuery('hello')).length).toBe(768);
      const localReply = await localAi.generateReply({
        uid: 'uid_emu',
        session: { ...mockSession, id: 'uid_emu', uid: 'uid_emu' },
        userPrompt: '今日の天気検索して',
        responseLanguage: 'en',
        userTimezone: 'UTC',
        allowWebSearch: true,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      expect(localReply.usedWebSearch).toBe(false);
      expect(localReply.emotion).toBe('NEUTRAL');
      expect(localReply.matchedIllustration).toBeUndefined();
      expect(localReply.replyText).toContain('[Emulator en]');

      // Nightly Batch Dreaming via HTTP /batch/lounge-dreaming route
      const { firestore } = createVectorCapableFirestore();
      const cols = getCollections(firestore);
      await cols.loungeUsers.doc('uid_dream_1').set({
        uid: 'uid_dream_1',
        xUserId: 'x_dream_1',
        xHandle: '@dream1',
        displayName: 'Dream User',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        coreProfile: { interests: [] },
        episodicBuffer: [
          { role: 'user', content: 'I started learning piano!', timestamp: '2026-11-24T00:00:00.000Z' },
        ],
        lastDreamedAt: '2026-11-20T00:00:00.000Z',
        disclaimerConsent: createConsent(1),
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-24T01:00:00.000Z',
        lastLoginAt: '2026-11-24T01:00:00.000Z',
      });

      const store = new FirestoreLoungeDreamingStore(firestore, cols);
      const dreamingService = new LoungeDreamingBatchService(store, geminiAdapter, 'rebecca', 0);
      const batchApp = express();
      batchApp.use(
        '/api/v1/lounge/batch',
        createLoungeBatchRouter(
          dreamingService,
          createLoungeBatchAuthMiddleware({ nodeEnv: 'test', batchSecretKey: 'sec-1' }),
        ),
      );

      const batchRes = await request(batchApp)
        .post('/api/v1/lounge/batch/lounge-dreaming')
        .set('x-batch-secret', 'sec-1');
      expect(batchRes.status).toBe(200);
      expect(batchRes.body.succeeded).toBe(1);
      expect(batchRes.body.processedUsers).toBe(1);
      const updatedUser = (await cols.loungeUsers.doc('uid_dream_1').get()).data()!;
      expect((updatedUser.coreProfile as { preferences?: string[] })?.preferences).toContain('City Pop');
      expect(generateContent.mock.calls[3][0].model).toBe('gemini-3.1-flash-lite');

      // Phase 1 NO_TOOL transitions cleanly to Phase 2 synthesis without selectedIllustrationKey; Dreaming fail-fast throws on malformed JSON
      generateContent
        .mockResolvedValueOnce({
          text: 'NO_TOOL',
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
        })
        .mockResolvedValueOnce({
          text: '{"thought":"direct answer","reply":"すぐ答えるよ！","emotion":"HAPPY"}',
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 },
        })
        .mockResolvedValueOnce({ text: 'invalid-dreaming-json' });

      const directReply = await geminiAdapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: 'Direct reply check',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      expect(directReply.replyText).toBe('すぐ答えるよ！');
      expect(directReply.emotion).toBe('HAPPY');
      expect(directReply.matchedIllustration).toBeUndefined();
      await expect(
        geminiAdapter.generateDreaming('Prompt', [], { preserved: true }),
      ).rejects.toThrow(/empty or malformed JSON/);
      expect(generateContent).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: 'gemini-3.1-flash-lite' }),
      );

      // Unrecognized selectedIllustrationKey is safely ignored even after find_illustration populates candidateMap
      generateContent
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'find_illustration' } }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
        })
        .mockResolvedValueOnce({
          text: '{"thought":"oops","reply":"こっちよ！","emotion":"HAPPY","selectedIllustrationKey":"cand_99"}',
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 },
        });
      const ignoredKeyReply = await geminiAdapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: 'Forged key check',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: false,
        findIllustrationCandidates: async () => [
          { assetId: 'img_real', imageUrl: 'gs://example-bucket/images/real.png', caption: 'cafe scene' },
        ],
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      expect(ignoredKeyReply.matchedIllustration).toBeUndefined();

      // MAX_TOKENS fail-fast guard on generateReply (round 1 & after tool execution) and generateDreaming
      generateContent
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'find_illustration' } }] } }],
        })
        .mockResolvedValueOnce({
          text: '{"thought":"cut after tool',
          candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
          usageMetadata: { thoughtsTokenCount: 500, candidatesTokenCount: 20 },
        });
      await expect(
        geminiAdapter.generateReply({
          uid: 'uid_ai_1',
          session: mockSession,
          userPrompt: 'Truncated after tool check',
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
          allowWebSearch: false,
          findIllustrationCandidates: async () => [
            { assetId: 'img_1', imageUrl: 'gs://example-bucket/images/1.png', caption: 'cafe' },
          ],
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        }),
      ).rejects.toThrow(/after tool execution \(finishReason=MAX_TOKENS\)/);
      generateContent.mockResolvedValueOnce({
        text: '{"thought":"cut',
        candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
        usageMetadata: { thoughtsTokenCount: 300, candidatesTokenCount: 10 },
      });
      await expect(
        geminiAdapter.generateReply({
          uid: 'uid_ai_1',
          session: mockSession,
          userPrompt: 'Truncated check',
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        }),
      ).rejects.toThrow(/finishReason=MAX_TOKENS/);

      generateContent.mockResolvedValueOnce({
        text: '{"attributes":[',
        candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
      });
      await expect(
        geminiAdapter.generateDreaming('Prompt', [], {}),
      ).rejects.toThrow(/finishReason=MAX_TOKENS/);

      const failingBatchApp = express();
      failingBatchApp.use(
        '/api/v1/lounge/batch',
        createLoungeBatchRouter(
          {
            runNightlyConsolidation: async () => {
              throw new Error('Sensitive DB error');
            },
          } as unknown as LoungeDreamingBatchService,
          createLoungeBatchAuthMiddleware({ nodeEnv: 'test', batchSecretKey: 'sec-1' }),
        ),
      );
      const errBatchRes = await request(failingBatchApp)
        .post('/api/v1/lounge/batch/lounge-dreaming')
        .set('x-batch-secret', 'sec-1');
      expect(errBatchRes.status).toBe(500);
      expect(errBatchRes.body).toEqual({ error: 'Internal server error' });

      // Fail-fast embedding edge check
      expect(await geminiAdapter.embedQuery('   ')).toEqual([]);

      // Bounded 503 retry succeeds on attempt 3; 429 fails fast on attempt 1 with LoungeUpstreamUnavailableError
      const retrySleep = jest.fn<Promise<void>, [number]>(async () => undefined);
      const retryRun = jest
        .fn<Promise<string>, []>()
        .mockRejectedValueOnce(new ApiError({ message: 'overload 1', status: 503 }))
        .mockRejectedValueOnce(new ApiError({ message: 'overload 2', status: 503 }))
        .mockResolvedValueOnce('recovered');
      await expect(
        executeWithGeminiRetry({
          operation: 'testOp',
          run: retryRun,
          retryDelaysMs: [10, 20],
          sleep: retrySleep,
        }),
      ).resolves.toBe('recovered');
      expect(retryRun).toHaveBeenCalledTimes(3);
      expect(retrySleep).toHaveBeenCalledTimes(2);

      const exhaustedRun = jest
        .fn<Promise<string>, []>()
        .mockRejectedValue(new ApiError({ message: 'persistent overload', status: 503 }));
      await expect(
        executeWithGeminiRetry({
          operation: 'testOp',
          run: exhaustedRun,
          retryDelaysMs: [5],
          sleep: retrySleep,
        }),
      ).rejects.toThrow(LoungeUpstreamUnavailableError);
      expect(exhaustedRun).toHaveBeenCalledTimes(2);

      const rateLimitRun = jest
        .fn<Promise<string>, []>()
        .mockRejectedValueOnce(new ApiError({ message: '429 quota exceeded', status: 429 }));
      await expect(
        executeWithGeminiRetry({
          operation: 'testOp',
          run: rateLimitRun,
          retryDelaysMs: [5, 10],
          sleep: retrySleep,
        }),
      ).rejects.toThrow(LoungeUpstreamUnavailableError);
      expect(rateLimitRun).toHaveBeenCalledTimes(1);

      const badReqRun = jest
        .fn<Promise<string>, []>()
        .mockRejectedValueOnce(new ApiError({ message: 'invalid schema', status: 400 }));
      await expect(
        executeWithGeminiRetry({
          operation: 'testOp',
          run: badReqRun,
          retryDelaysMs: [5],
          sleep: retrySleep,
        }),
      ).rejects.toThrow(ApiError);
      expect(badReqRun).toHaveBeenCalledTimes(1);

      expect(await geminiAdapter.executeWebSearch('   ')).toContain('No search query');
      generateContent.mockRejectedValueOnce(new Error('search down'));
      expect(await geminiAdapter.executeWebSearch('Tokyo weather')).toContain('temporary search error');
      const emuDreamed = await localAi.generateDreaming(
        'sys',
        [{ role: 'user', content: 'Jazz bars' }],
        { preferences: ['vinyl'] },
      );
      expect(emuDreamed['preferences']).toEqual(['vinyl', 'Jazz bars']);
      expect(emuDreamed).not.toHaveProperty('recentTopics');
      expect(() => parseAndNormalizeCoreProfile('bad')).toThrow(/JSON object/);
      expect(() =>
        parseAndNormalizeCoreProfile({
          attributes: 'not-array',
          preferences: [],
          concerns: [],
          important_memories: [],
        }),
      ).toThrow(/array of strings/);

      // Auth & Account missing-user and error propagation paths
      const { firestore: edgeFs } = createVectorCapableFirestore();
      const edgeCols = getCollections(edgeFs);
      const edgeKeyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const edgeAuthMock = {
        revokeRefreshTokens: jest.fn().mockRejectedValue(new Error('firebase rpc fail')),
        deleteUser: jest.fn().mockRejectedValue(new Error('firebase delete fail')),
      };
      const edgeAuthRepo = new LoungeAuthRepository(edgeFs, edgeCols, edgeKeyring, edgeAuthMock);
      const edgeAccountRepo = new LoungeAccountRepository(edgeFs, edgeCols);

      expect(await edgeAuthRepo.findUserByUid('uid_none')).toBeNull();
      await expect(edgeAuthRepo.recordLoginTimestamp('uid_none', '2026-11-24T00:00:00.000Z')).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(edgeAuthRepo.updateUserPreferences('uid_none', 'ja')).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(edgeAuthRepo.updateUserDisclaimerConsent('uid_none', createConsent(1))).rejects.toMatchObject({
        statusCode: 404,
      });
      await edgeAuthRepo.updateUserStatus('uid_none', 'SUSPENDED');
      await expect(edgeAuthRepo.revokeSession('uid_err')).rejects.toThrow(/Failed to revoke/);
      await expect(edgeAuthRepo.deleteUser('uid_err')).rejects.toThrow(/Failed to delete/);
      expect(await edgeAccountRepo.getSubscriptionByUid('uid_none')).toBeNull();
      expect(await edgeAccountRepo.listActiveCreditLotsByUid('uid_none')).toEqual([]);
      await edgeAccountRepo.incrementDailySearchCount('uid_none', new Date('2026-11-24T00:00:00.000Z'));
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

    it('pins apiVersion v1beta when constructing the default GoogleGenAI client', () => {
      const genaiModule = jest.requireActual('@google/genai') as typeof import('@google/genai');
      const ctorSpy = jest
        .spyOn(genaiModule, 'GoogleGenAI')
        .mockImplementation(() => ({}) as unknown as GoogleGenAI);
      try {
        new GeminiLoungeAiAdapter({
          apiKey: 'test-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          maxOutputTokens: 450,
          activePersonaId: 'rebecca',
        });
        expect(ctorSpy).toHaveBeenCalledWith({
          apiKey: 'test-key',
          apiVersion: 'v1beta',
        });
      } finally {
        ctorSpy.mockRestore();
      }
    });
  });
});
