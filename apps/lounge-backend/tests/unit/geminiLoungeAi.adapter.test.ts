import {
  ApiError,
  FinishReason,
  ThinkingLevel,
  type GoogleGenAI,
} from '@google/genai';
import express from 'express';
import request from 'supertest';
import { getCollections } from '@rebecca/db';

import { loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import {
  createLoungeBatchRouter,
  FirestoreLoungeDreamingStore,
  LoungeDreamingBatchService,
} from '../../src/features/dreaming/loungeDreaming.service';

import { GeminiLoungeAiAdapter, parseAndNormalizeCoreProfile } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { executeWithGeminiRetry } from '../../src/features/sessions/adapters/geminiRetry.helpers';
import { buildDeterministicTestEmbedding, LocalEmulatorLoungeAiAdapter } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import {
  buildLoungeEmotionSchemaDescription,
  buildLoungeSelectedIllustrationKeySchemaDescription,
} from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';

import { createLoungeBatchAuthMiddleware } from '../../src/middleware/loungeBatchAuth';
import { LoungeUpstreamUnavailableError } from '../../src/utils/errors';
import { createInMemoryFirestore, createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';

const createVectorCapableFirestore = createInMemoryFirestore;
const createConsent = (version = 1) =>
  createValidLoungeConsent(version, { includeNonEeaEligibility: false });

describe('GeminiLoungeAiAdapter ReAct Loops & Client Config', () => {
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
