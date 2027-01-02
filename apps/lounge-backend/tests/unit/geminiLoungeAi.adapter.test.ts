import {
  ApiError,
  BlockedReason,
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
  buildLoungeSelectedIllustrationKeySchemaDescription,
} from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';
import { createLoungeBatchAuthMiddleware } from '../../src/middleware/loungeBatchAuth';
import { LoungeUpstreamUnavailableError } from '../../src/utils/errors';
import { loungeLogger } from '../../src/utils/logger';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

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

function createAdapter(generateContent: jest.Mock, embedContent = jest.fn()) {
  return new GeminiLoungeAiAdapter(
    {
      apiKey: 'test-gemini-key',
      chatModel: 'gemini-3.5-flash-lite',
      searchModel: 'gemini-3.1-flash-lite',
      dreamingModel: 'gemini-3.1-flash-lite',
      embeddingModel: 'gemini-embedding-2',
      thinkingLevel: 'MEDIUM',
      maxOutputTokens: 2048,
      activePersonaId: 'rebecca',
      maxRetries: 2,
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0.5,
      sleep: jest.fn<Promise<void>, [number]>(async () => undefined),
    },
    { models: { embedContent, generateContent } } as unknown as GoogleGenAI,
  );
}

describe('GeminiLoungeAiAdapter ReAct Loops & Client Config', () => {
  describe('ReAct tool dispatch and synthesis', () => {
    it('executes parallel search_web and find_illustration tools and resolves opaque illustration key', async () => {
      const generateContent = jest
        .fn()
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
        .mockResolvedValueOnce({ text: 'Clear skies 18C in Tokyo.' })
        .mockResolvedValueOnce({
          text: '{"thought":"warm reply","reply":"東京は18℃で晴れみたいだよ！","emotion":"EXCITED","selectedIllustrationKey":"cand_1"}',
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 15, totalTokenCount: 45 },
        });

      const illustrationLookup = jest.fn(async () => [
        { assetId: 'img_blank', imageUrl: 'gs://example-bucket/images/blank.png', caption: '   ' },
        {
          assetId: 'img_sunny_cafe',
          imageUrl: 'gs://example-bucket/images/sunny.png',
          caption: '晴れの屋外カフェで微笑む',
        },
      ]);
      const adapter = createAdapter(
        generateContent,
        jest.fn().mockResolvedValue({ embeddings: [{ values: buildDeterministicTestEmbedding('coffee') }] }),
      );

      const reply = await adapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: '今日の東京の天気教えて！',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        findIllustrationCandidates: illustrationLookup,
        privateMemory: { coreProfile: { attributes: ['Espresso lover'] }, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      expect(reply).toMatchObject({
        usedWebSearch: true,
        thought: 'warm reply',
        replyText: '東京は18℃で晴れみたいだよ！',
        emotion: 'EXCITED',
        matchedIllustration: {
          assetId: 'img_sunny_cafe',
          imageUrl: 'gs://example-bucket/images/sunny.png',
          caption: '晴れの屋外カフェで微笑む',
        },
      });
      expect(reply.tokenUsage.totalTokens).toBe(76);
      expect(illustrationLookup).toHaveBeenCalledWith('晴れの屋外カフェで微笑む');
    });

    it('uses compact MINIMAL thinking in Phase 1 and full-context schema in Phase 2', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({
          functionCalls: [
            { name: 'search_web', args: { query: 'Tokyo weather' } },
            { name: 'find_illustration', args: { sceneQuery: 'cafe' } },
          ],
          candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'search_web' } }] } }],
        })
        .mockResolvedValueOnce({ text: '18C clear.' })
        .mockResolvedValueOnce({
          text: '{"thought":"t","reply":"r","emotion":"HAPPY","selectedIllustrationKey":"cand_1"}',
        });
      const adapter = createAdapter(generateContent);

      await adapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: '天気教えて',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        findIllustrationCandidates: async () => [
          { assetId: 'img_1', imageUrl: 'gs://example-bucket/images/1.png', caption: 'cafe' },
        ],
        privateMemory: { coreProfile: { attributes: ['Espresso lover'] }, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      const phase1 = generateContent.mock.calls[0][0];
      const phase2 = generateContent.mock.calls[2][0];
      expect(phase1.model).toBe('gemini-3.5-flash-lite');
      expect(generateContent.mock.calls[1][0].model).toBe('gemini-3.1-flash-lite');
      expect(phase1.config.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MINIMAL });
      expect(phase1.config.maxOutputTokens).toBe(384);
      expect(String(phase1.config.systemInstruction)).toContain('[Tool Dispatch Phase]');
      expect(String(phase1.config.systemInstruction)).not.toContain('Espresso lover');
      expect(phase2.config.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MEDIUM });
      expect(phase2.config.responseSchema.properties.emotion.description).toBe(
        buildLoungeEmotionSchemaDescription(),
      );
      expect(phase2.config.responseSchema.properties.selectedIllustrationKey.description).toBe(
        buildLoungeSelectedIllustrationKeySchemaDescription(),
      );
      expect(phase2.config.responseSchema.properties.selectedIllustrationKey.enum).toEqual([
        'NONE',
        'cand_1',
      ]);
    });

    it('strips internal thought, imageCaption, and attached image from Phase 1 when web search is disabled', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({ text: 'NO_TOOL' })
        .mockResolvedValueOnce({
          text: '{"thought":"warm","reply":"いい写真ね！","emotion":"HAPPY","imageSummary":"展示会場の看板写真。"}',
        });
      const adapter = createAdapter(generateContent);

      await adapter.generateReply({
        uid: 'uid_pacing_1',
        session: mockSession,
        userPrompt: 'どうかな？',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: false,
        findIllustrationCandidates: async () => [],
        attachedImage: { base64: 'dGVzdA==', mimeType: 'image/webp' },
        privateMemory: {
          coreProfile: {},
          recentRawMessages: [
            {
              id: 'pm_0',
              sessionId: 'uid_pacing_1',
              uid: 'uid_pacing_1',
              role: 'USER',
              content: 'こんにちは',
              emotion: 'NEUTRAL',
              createdAt: '2026-11-24T00:00:00.000Z',
            },
            {
              id: 'pm_1',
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

      const phase1Serialized = JSON.stringify(generateContent.mock.calls[0][0].contents);
      const phase2Serialized = JSON.stringify(generateContent.mock.calls[1][0].contents);
      expect(String(generateContent.mock.calls[0][0].config.systemInstruction)).toContain(
        'SUPPRESSED this turn because the user shared an image',
      );
      expect(phase1Serialized).not.toContain('SECRET_INNER_THOUGHT_FOR_SYNTHESIS');
      expect(phase1Serialized).not.toContain('ARCHIVAL_CAPTION_FOR_SYNTHESIS');
      expect(phase1Serialized).not.toContain('dGVzdA==');
      expect(phase2Serialized).toContain('SECRET_INNER_THOUGHT_FOR_SYNTHESIS');
      expect(phase2Serialized).toContain('ARCHIVAL_CAPTION_FOR_SYNTHESIS');
      expect(phase2Serialized).toContain('dGVzdA==');
    });

    it('retains attachedImage in Phase 1 when allowWebSearch is true', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({ text: 'NO_TOOL' })
        .mockResolvedValueOnce({
          text: '{"thought":"checked","reply":"素敵ね！","emotion":"HAPPY","imageSummary":"展示会場の写真。"}',
        });
      const adapter = createAdapter(generateContent);

      await adapter.generateReply({
        uid: 'uid_pacing_2',
        session: mockSession,
        userPrompt: 'これ何の展示会？',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        findIllustrationCandidates: async () => [],
        attachedImage: { base64: 'dGVzdA==', mimeType: 'image/webp' },
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      expect(JSON.stringify(generateContent.mock.calls[0][0].contents)).toContain('dGVzdA==');
    });

    it('transitions cleanly on NO_TOOL and ignores unrecognized selectedIllustrationKey values', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({ text: 'NO_TOOL' })
        .mockResolvedValueOnce({
          text: '{"thought":"direct","reply":"すぐ答えるよ！","emotion":"HAPPY"}',
        })
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'find_illustration' } }] } }],
        })
        .mockResolvedValueOnce({
          text: '{"thought":"oops","reply":"こっちよ！","emotion":"HAPPY","selectedIllustrationKey":"cand_99"}',
        });
      const adapter = createAdapter(generateContent);

      const direct = await adapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: 'Direct reply',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: true,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      const forgedKey = await adapter.generateReply({
        uid: 'uid_ai_1',
        session: mockSession,
        userPrompt: 'Forged key',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        allowWebSearch: false,
        findIllustrationCandidates: async () => [
          { assetId: 'img_real', imageUrl: 'gs://example-bucket/images/real.png', caption: 'cafe' },
        ],
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      expect(direct.replyText).toBe('すぐ答えるよ！');
      expect(direct.matchedIllustration).toBeUndefined();
      expect(forgedKey.matchedIllustration).toBeUndefined();
    });

    it('strips leaked internal metadata markers from reply output and logs anonymously at WARN', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
      try {
        const generateContent = jest
          .fn()
          .mockResolvedValueOnce({
            text: '{"thought":"warm","reply":"似合うかな？\\n【表示したイラスト】秘密のキャプションテキスト","emotion":"HAPPY","safetySignal":"NONE"}',
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          })
          .mockResolvedValueOnce({
            text: '{"thought":"warm","reply":"Take a look!\\n[Displayed Illustration] Secret EN caption","emotion":"HAPPY","safetySignal":"NONE"}',
            usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, totalTokenCount: 18 },
          })
          .mockResolvedValueOnce({
            text: '{"thought":"warm","reply":"【思考・本音】t\\n【発話】おかえり！\\n【思考・本音】漏れ","emotion":"SHY","safetySignal":"NONE"}',
          })
          .mockResolvedValueOnce({
            text: '{"thought":"warm","reply":"【表示したイラスト】キャプションだけ","emotion":"HAPPY","safetySignal":"NONE"}',
          })
          .mockResolvedValueOnce({
            text: '{"thought":"warm","reply":"【思考・本音】内部モノローグのみ","emotion":"HAPPY","safetySignal":"NONE"}',
          });
        const adapter = createAdapter(generateContent);

        const jaReply = await adapter.generateReply({
          uid: 'uid_secret_leak_check',
          session: mockSession,
          userPrompt: 'ユーザー発言シークレット',
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        });
        expect(jaReply.replyText).toBe('似合うかな？');
        expect(jaReply.emotion).toBe('HAPPY');
        expect(jaReply.tokenUsage.totalTokens).toBe(15);

        const enReply = await adapter.generateReply({
          uid: 'uid_secret_leak_check',
          session: mockSession,
          userPrompt: 'Secret user prompt',
          responseLanguage: 'en',
          userTimezone: 'UTC',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        });
        expect(enReply.replyText).toBe('Take a look!');
        expect(enReply.emotion).toBe('HAPPY');
        expect(enReply.tokenUsage.totalTokens).toBe(18);

        const framedReply = await adapter.generateReply({
          uid: 'uid_secret_leak_check',
          session: mockSession,
          userPrompt: 'Thought plus spoken plus trailing thought',
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        });
        expect(framedReply.replyText).toBe('おかえり！');
        expect(framedReply.emotion).toBe('SHY');

        await expect(
          adapter.generateReply({
            uid: 'uid_secret_leak_check',
            session: mockSession,
            userPrompt: 'Only illustration marker',
            responseLanguage: 'ja',
            userTimezone: 'Asia/Tokyo',
            allowWebSearch: false,
            privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
            publicXMemory: null,
          }),
        ).rejects.toThrow('Gemini Lounge returned empty or malformed structured reply');

        await expect(
          adapter.generateReply({
            uid: 'uid_secret_leak_check',
            session: mockSession,
            userPrompt: 'Only thought marker',
            responseLanguage: 'ja',
            userTimezone: 'Asia/Tokyo',
            allowWebSearch: false,
            privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
            publicXMemory: null,
          }),
        ).rejects.toThrow('Gemini Lounge returned empty or malformed structured reply');

        expect(warnSpy).toHaveBeenCalledTimes(5);
        expect(warnSpy).toHaveBeenNthCalledWith(
          1,
          'Stripped leaked internal metadata marker from Gemini Lounge reply',
          { event: 'reply_metadata_stripped', becameEmpty: false },
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          2,
          'Stripped leaked internal metadata marker from Gemini Lounge reply',
          { event: 'reply_metadata_stripped', becameEmpty: false },
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          3,
          'Stripped leaked internal metadata marker from Gemini Lounge reply',
          { event: 'reply_metadata_stripped', becameEmpty: false },
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          4,
          'Stripped leaked internal metadata marker from Gemini Lounge reply',
          { event: 'reply_metadata_stripped', becameEmpty: true },
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          5,
          'Stripped leaked internal metadata marker from Gemini Lounge reply',
          { event: 'reply_metadata_stripped', becameEmpty: true },
        );
        const serializedWarnings = JSON.stringify(warnSpy.mock.calls);
        expect(serializedWarnings).not.toContain('uid_secret_leak_check');
        expect(serializedWarnings).not.toContain('秘密のキャプションテキスト');
        expect(serializedWarnings).not.toContain('ユーザー発言シークレット');
        expect(serializedWarnings).not.toContain('Secret EN caption');
        expect(serializedWarnings).not.toContain('内部モノローグのみ');
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('fails fast on MAX_TOKENS in generateReply (direct and post-tool) and generateDreaming', async () => {
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'find_illustration', args: { sceneQuery: 'cafe' } }],
          candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'find_illustration' } }] } }],
        })
        .mockResolvedValueOnce({
          text: '{"thought":"cut',
          candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
        })
        .mockResolvedValueOnce({
          text: '{"thought":"cut',
          candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
        })
        .mockResolvedValueOnce({
          text: '{"attributes":[',
          candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
        });
      const adapter = createAdapter(generateContent);

      await expect(
        adapter.generateReply({
          uid: 'uid_ai_1',
          session: mockSession,
          userPrompt: 'Truncated post-tool',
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

      await expect(
        adapter.generateReply({
          uid: 'uid_ai_1',
          session: mockSession,
          userPrompt: 'Truncated direct',
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
          allowWebSearch: false,
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        }),
      ).rejects.toThrow(/finishReason=MAX_TOKENS/);

      await expect(adapter.generateDreaming('Prompt', [], {})).rejects.toThrow(
        /finishReason=MAX_TOKENS/,
      );
    });

    it('handles blank embedQuery, blank/failing executeWebSearch, and invalid profile JSON', async () => {
      const generateContent = jest.fn().mockRejectedValueOnce(new Error('search down'));
      const adapter = createAdapter(generateContent);

      expect(await adapter.embedQuery('   ')).toEqual([]);
      expect(await adapter.executeWebSearch('   ')).toContain('No search query');
      expect(await adapter.executeWebSearch('Tokyo weather')).toContain('temporary search error');
      expect(() => parseAndNormalizeCoreProfile('bad')).toThrow(/JSON object/);
      expect(() =>
        parseAndNormalizeCoreProfile({
          attributes: 'not-array',
          preferences: [],
          concerns: [],
          important_memories: [],
        }),
      ).toThrow(/array of strings/);
    });

    it('configures Dreaming safetySettings/token budget and logs non-PII diagnostics on failure', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      try {
        const generateContent = jest
          .fn()
          .mockResolvedValueOnce({
            text: '',
            candidates: [{ finishReason: FinishReason.SAFETY }],
          })
          .mockResolvedValueOnce({
            text: '   ',
            candidates: [],
            promptFeedback: { blockReason: 'SAFETY' },
          })
          .mockResolvedValueOnce({
            text: 'invalid-dreaming-json-secret-payload',
            candidates: [{ finishReason: FinishReason.STOP }],
          });
        const adapter = createAdapter(generateContent);

        await expect(adapter.generateDreaming('Prompt', [], { preserved: true })).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(generateContent).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            config: expect.objectContaining({
              maxOutputTokens: 2048,
              responseMimeType: 'application/json',
              safetySettings: [],
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseSchema: expect.objectContaining({
                required: ['attributes', 'preferences', 'concerns', 'important_memories'],
              }),
            }),
          }),
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          1,
          'Gemini Dreaming synthesis returned empty output',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'full',
            attemptsUsed: 1,
            finishReason: FinishReason.SAFETY,
            promptBlockReason: undefined,
          },
        );

        await expect(adapter.generateDreaming('Prompt', [], { preserved: true })).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          2,
          'Gemini Dreaming synthesis returned empty output',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'full',
            attemptsUsed: 1,
            finishReason: undefined,
            promptBlockReason: 'SAFETY',
          },
        );

        await expect(adapter.generateDreaming('Prompt', [], { preserved: true })).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          3,
          'Gemini Dreaming synthesis returned malformed JSON',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'full',
            attemptsUsed: 1,
            finishReason: FinishReason.STOP,
            promptBlockReason: undefined,
            textLength: 'invalid-dreaming-json-secret-payload'.length,
          },
        );
        expect(generateContent).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret-payload');
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('recovers on stage 2 (without_thought) or stage 3 (model_content_only) on policy blocks', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      const infoSpy = jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
      try {
        const generateContent = jest
          .fn()
          // Case A: Stage 1 blocked (PROHIBITED_CONTENT) -> Stage 2 succeeds
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              attributes: ['likes coffee'],
              preferences: ['TypeScript'],
              concerns: [],
              important_memories: ['first chat'],
            }),
            candidates: [{ finishReason: FinishReason.STOP }],
          })
          // Case B: Stage 1 blocked (SAFETY) -> Stage 2 succeeds
          .mockResolvedValueOnce({
            text: '',
            candidates: [{ finishReason: FinishReason.SAFETY }],
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              attributes: [],
              preferences: ['jazz'],
              concerns: [],
              important_memories: [],
            }),
            candidates: [{ finishReason: FinishReason.STOP }],
          })
          // Case C: Stage 1 & 2 blocked -> Stage 3 (model_content_only) succeeds
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              attributes: ['working on API'],
              preferences: [],
              concerns: [],
              important_memories: [],
            }),
            candidates: [{ finishReason: FinishReason.STOP }],
          });
        const adapter = createAdapter(generateContent);
        const bufferWithThought = [
          {
            role: 'user' as const,
            content: 'sensitive-user-utterance',
            timestamp: '2026-12-28T00:00:00Z',
          },
          {
            role: 'model' as const,
            content: 'safe-model-reply',
            thought: 'sensitive-internal-reflection',
            timestamp: '2026-12-28T00:00:01Z',
          },
        ];

        const stage2Result = await adapter.generateDreaming('Prompt', bufferWithThought, {});
        expect(stage2Result).toEqual({
          attributes: ['likes coffee'],
          preferences: ['TypeScript'],
          concerns: [],
          important_memories: ['first chat'],
        });
        expect(generateContent).toHaveBeenCalledTimes(2);
        const attempt1Prompt = String(generateContent.mock.calls[0]?.[0]?.contents);
        const attempt2Prompt = String(generateContent.mock.calls[1]?.[0]?.contents);
        expect(attempt1Prompt).toContain('sensitive-internal-reflection');
        expect(attempt2Prompt).not.toContain('sensitive-internal-reflection');
        expect(attempt2Prompt).not.toContain('"thought"');
        expect(attempt2Prompt).toContain('sensitive-user-utterance');
        expect(attempt2Prompt).toContain('safe-model-reply');
        expect(warnSpy).toHaveBeenNthCalledWith(
          1,
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'full',
            nextStage: 'without_thought',
            finishReason: undefined,
            promptBlockReason: BlockedReason.PROHIBITED_CONTENT,
          },
        );

        const safetyResult = await adapter.generateDreaming('Prompt', bufferWithThought, {});
        expect(safetyResult.preferences).toEqual(['jazz']);
        expect(generateContent).toHaveBeenCalledTimes(4);

        warnSpy.mockClear();
        const stage3Result = await adapter.generateDreaming('Prompt', bufferWithThought, {});
        expect(stage3Result.attributes).toEqual(['working on API']);
        expect(generateContent).toHaveBeenCalledTimes(7);
        const stage3Prompt = String(generateContent.mock.calls[6]?.[0]?.contents);
        expect(stage3Prompt).not.toContain('sensitive-internal-reflection');
        expect(stage3Prompt).not.toContain('sensitive-user-utterance');
        expect(stage3Prompt).not.toContain('"role":"user"');
        expect(stage3Prompt).toContain('safe-model-reply');
        expect(stage3Prompt).toContain('Direct user utterances were omitted due to content filtering.');
        expect(warnSpy).toHaveBeenNthCalledWith(
          2,
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'without_thought',
            nextStage: 'model_content_only',
            finishReason: undefined,
            promptBlockReason: BlockedReason.PROHIBITED_CONTENT,
          },
        );
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('sensitive-internal-reflection');
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('sensitive-user-utterance');
        expect(infoSpy).toHaveBeenCalledWith(
          'Gemini Dreaming synthesis recovered on reduced input stage',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'model_content_only',
            attemptsUsed: 3,
          },
        );
      } finally {
        warnSpy.mockRestore();
        infoSpy.mockRestore();
      }
    });

    it('skips redundant Dreaming stages, fails fast on non-policy errors, and caps at 3 calls', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      const infoSpy = jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
      try {
        const generateContent = jest
          .fn()
          // Case 1: no thoughts, user + model -> skips without_thought, jumps full -> model_content_only (2 calls)
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              attributes: [],
              preferences: ['direct-stage-3'],
              concerns: [],
              important_memories: [],
            }),
            candidates: [{ finishReason: FinishReason.STOP }],
          })
          // Case 2: user-only -> 1 call only
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          // Case 3: model-only without thoughts (whitespace-only) -> 1 call only
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          // Case 4: MAX_TOKENS with user + model + thought -> 1 call only
          .mockResolvedValueOnce({
            text: 'partial',
            candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
          })
          // Case 5: malformed JSON with user + model + thought -> 1 call only
          .mockResolvedValueOnce({
            text: 'not-json',
            candidates: [{ finishReason: FinishReason.STOP }],
          })
          // Case 6: BLOCKED_REASON_UNSPECIFIED / OTHER with full buffer -> 1 call each (no fallback)
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.BLOCKED_REASON_UNSPECIFIED },
          })
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.OTHER },
          })
          // Case 7: triple PROHIBITED_CONTENT -> capped at exactly 3 calls
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          })
          .mockResolvedValueOnce({
            text: '',
            candidates: [],
            promptFeedback: { blockReason: BlockedReason.PROHIBITED_CONTENT },
          });
        const adapter = createAdapter(generateContent);
        const fullBuffer = [
          {
            role: 'user' as const,
            content: 'hello',
            timestamp: '2026-12-28T00:00:00Z',
          },
          {
            role: 'model' as const,
            content: 'hi',
            thought: 'internal-note',
            timestamp: '2026-12-28T00:00:01Z',
          },
        ];

        const jumped = await adapter.generateDreaming(
          'Prompt',
          [
            { role: 'user', content: 'hello' },
            { role: 'model', content: 'hi', thought: '   ' },
          ],
          {},
        );
        expect(jumped.preferences).toEqual(['direct-stage-3']);
        expect(generateContent).toHaveBeenCalledTimes(2);
        expect(String(generateContent.mock.calls[0]?.[0]?.contents)).not.toContain('"thought"');
        expect(warnSpy).toHaveBeenNthCalledWith(
          1,
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          expect.objectContaining({ stage: 'full', nextStage: 'model_content_only' }),
        );
        expect(infoSpy).toHaveBeenCalledWith(
          'Gemini Dreaming synthesis recovered on reduced input stage',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'model_content_only',
            attemptsUsed: 2,
          },
        );

        await expect(
          adapter.generateDreaming('Prompt', [{ role: 'user', content: 'hi' }], {}),
        ).rejects.toThrow(/empty or malformed JSON/);
        expect(generateContent).toHaveBeenCalledTimes(3);

        await expect(
          adapter.generateDreaming('Prompt', [{ role: 'model', content: 'hi', thought: '   ' }], {}),
        ).rejects.toThrow(/empty or malformed JSON/);
        expect(generateContent).toHaveBeenCalledTimes(4);

        await expect(adapter.generateDreaming('Prompt', fullBuffer, {})).rejects.toThrow(
          /finishReason=MAX_TOKENS/,
        );
        expect(generateContent).toHaveBeenCalledTimes(5);

        await expect(adapter.generateDreaming('Prompt', fullBuffer, {})).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(generateContent).toHaveBeenCalledTimes(6);

        await expect(adapter.generateDreaming('Prompt', fullBuffer, {})).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(generateContent).toHaveBeenCalledTimes(7);

        await expect(adapter.generateDreaming('Prompt', fullBuffer, {})).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(generateContent).toHaveBeenCalledTimes(8);

        warnSpy.mockClear();
        await expect(adapter.generateDreaming('Prompt', fullBuffer, {})).rejects.toThrow(
          /empty or malformed JSON/,
        );
        expect(generateContent).toHaveBeenCalledTimes(11);
        expect(warnSpy).toHaveBeenNthCalledWith(
          1,
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          expect.objectContaining({ stage: 'full', nextStage: 'without_thought' }),
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          2,
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          expect.objectContaining({ stage: 'without_thought', nextStage: 'model_content_only' }),
        );
        expect(warnSpy).toHaveBeenNthCalledWith(
          3,
          'Gemini Dreaming synthesis returned empty output',
          {
            operation: 'generateDreaming',
            model: 'gemini-3.1-flash-lite',
            stage: 'model_content_only',
            attemptsUsed: 3,
            finishReason: undefined,
            promptBlockReason: BlockedReason.PROHIBITED_CONTENT,
          },
        );
      } finally {
        warnSpy.mockRestore();
        infoSpy.mockRestore();
      }
    });
  });

  describe('executeWithGeminiRetry', () => {
    it('retries transient 503 errors up to the bounded attempt limit and recovers', async () => {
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
          maxRetries: 2,
          baseDelayMs: 10,
          maxDelayMs: 20,
          random: () => 0.5,
          sleep: retrySleep,
        }),
      ).resolves.toBe('recovered');
      expect(retryRun).toHaveBeenCalledTimes(3);
      expect(retrySleep).toHaveBeenCalledTimes(2);
    });

    it.each([
      {
        label: 'exhausted 503 retries',
        err: new ApiError({ message: 'persistent overload', status: 503 }),
        maxRetries: 1,
        expectedCalls: 2,
        expectedError: LoungeUpstreamUnavailableError,
      },
      {
        label: '429 rate limit fails fast',
        err: new ApiError({ message: '429 quota exceeded', status: 429 }),
        maxRetries: 2,
        expectedCalls: 1,
        expectedError: LoungeUpstreamUnavailableError,
      },
      {
        label: '400 client error fails fast unmapped',
        err: new ApiError({ message: 'invalid schema', status: 400 }),
        maxRetries: 1,
        expectedCalls: 1,
        expectedError: ApiError,
      },
    ])('handles $label', async ({ err, maxRetries, expectedCalls, expectedError }) => {
      const run = jest.fn<Promise<string>, []>().mockRejectedValue(err);
      await expect(
        executeWithGeminiRetry({
          operation: 'testOp',
          run,
          maxRetries,
          baseDelayMs: 5,
          maxDelayMs: 10,
          random: () => 0.5,
          sleep: async () => undefined,
        }),
      ).rejects.toThrow(expectedError);
      expect(run).toHaveBeenCalledTimes(expectedCalls);
    });
  });

  describe('LocalEmulatorLoungeAiAdapter & Dreaming batch router', () => {
    it('returns neutral deterministic responses and appends episodic preferences in LocalEmulatorLoungeAiAdapter', async () => {
      const localAi = new LocalEmulatorLoungeAiAdapter();
      expect(await localAi.embedQuery('')).toEqual([]);
      expect((await localAi.embedQuery('hello')).length).toBe(768);

      const reply = await localAi.generateReply({
        uid: 'uid_emu',
        session: { ...mockSession, id: 'uid_emu', uid: 'uid_emu' },
        userPrompt: '今日の天気検索して',
        responseLanguage: 'en',
        userTimezone: 'UTC',
        allowWebSearch: true,
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });
      expect(reply).toMatchObject({ usedWebSearch: false, emotion: 'NEUTRAL' });
      expect(reply.replyText).toContain('[Emulator en]');

      const dreamed = await localAi.generateDreaming(
        'sys',
        [{ role: 'user', content: 'Jazz bars' }],
        { preferences: ['vinyl'] },
      );
      expect(dreamed['preferences']).toEqual(['vinyl', 'Jazz bars']);
      expect(dreamed).not.toHaveProperty('recentTopics');
    });

    it('runs nightly dreaming via /batch/lounge-dreaming and persists consolidated preferences', async () => {
      const generateContent = jest.fn().mockResolvedValueOnce({
        text: '{"attributes":["Tokyo"],"preferences":["City Pop","Weather"],"concerns":[],"important_memories":[]}',
      });
      const adapter = createAdapter(generateContent);
      const { firestore } = createInMemoryFirestore();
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
        disclaimerConsent: createValidLoungeConsent(1, { includeNonEeaEligibility: false }),
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-24T01:00:00.000Z',
        lastLoginAt: '2026-11-24T01:00:00.000Z',
      });

      const okApp = express();
      okApp.use(
        '/api/v1/lounge/batch',
        createLoungeBatchRouter(
          new LoungeDreamingBatchService(new FirestoreLoungeDreamingStore(firestore, cols), adapter, 'rebecca', 0),
          createLoungeBatchAuthMiddleware({ nodeEnv: 'test', batchSecretKey: 'sec-1' }),
        ),
      );
      const okRes = await request(okApp)
        .post('/api/v1/lounge/batch/lounge-dreaming')
        .set('x-batch-secret', 'sec-1');
      expect(okRes.status).toBe(200);
      expect(okRes.body).toMatchObject({ succeeded: 1, processedUsers: 1 });
      expect((await cols.loungeUsers.doc('uid_dream_1').get()).data()?.coreProfile?.preferences).toContain(
        'City Pop',
      );
      expect(generateContent.mock.calls[0][0].model).toBe('gemini-3.1-flash-lite');
    });

    it('masks unhandled dreaming batch errors as 500 Internal server error', async () => {
      const failingApp = express();
      failingApp.use(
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
      const errRes = await request(failingApp)
        .post('/api/v1/lounge/batch/lounge-dreaming')
        .set('x-batch-secret', 'sec-1');
      expect(errRes.status).toBe(500);
      expect(errRes.body).toEqual({ error: 'Internal server error' });
    });

    it('handles missing-user and auth-failure paths in LoungeAuthRepository', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockRejectedValue(new Error('firebase rpc fail')),
        deleteUser: jest.fn().mockRejectedValue(new Error('firebase delete fail')),
      });
      const consent = createValidLoungeConsent(1, { includeNonEeaEligibility: false });

      expect(await authRepo.findUserByUid('uid_none')).toBeNull();
      await expect(authRepo.recordLoginTimestamp('uid_none', '2026-11-24T00:00:00.000Z')).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(authRepo.updateUserPreferences('uid_none', 'ja')).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(authRepo.updateUserDisclaimerConsent('uid_none', consent)).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(authRepo.updateUserStatus('uid_none', 'SUSPENDED')).resolves.toBeUndefined();
      await expect(authRepo.revokeSession('uid_err')).rejects.toThrow(/Failed to revoke/);
      await expect(authRepo.deleteUser('uid_err')).rejects.toThrow(/Failed to delete/);
    });

    it('returns empty defaults for missing accounts in LoungeAccountRepository', async () => {
      const { firestore } = createInMemoryFirestore();
      const accountRepo = new LoungeAccountRepository(firestore, getCollections(firestore));

      expect(await accountRepo.getSubscriptionByUid('uid_none')).toBeNull();
      expect(await accountRepo.listActiveCreditLotsByUid('uid_none')).toEqual([]);
      await expect(
        accountRepo.incrementDailySearchCount('uid_none', new Date('2026-11-24T00:00:00.000Z')),
      ).resolves.toBeNull();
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

    it('includes safetySignal in structured schema and parses valid CRISIS/SOFT signals', async () => {
      const generateContent = jest.fn().mockResolvedValueOnce({
        text: JSON.stringify({
          thought: 'Responding with warmth and care.',
          reply: 'I am right here with you. Please take a gentle breath.',
          emotion: 'THOUGHTFUL',
          safetySignal: 'crisis',
        }),
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, totalTokenCount: 35 },
      });
      const fakeGenAi = {
        models: {
          embedContent: jest.fn().mockResolvedValue({ embeddings: [{ values: [0.1, 0.2, 0.3] }] }),
          generateContent,
        },
      } as unknown as GoogleGenAI;

      const adapter = new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          maxOutputTokens: 450,
          activePersonaId: 'rebecca',
        },
        fakeGenAi,
      );

      const output = await adapter.generateReply({
        uid: 'uid_safety_test',
        session: {
          id: 'uid_safety_test',
          uid: 'uid_safety_test',
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2027-01-01T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
        userPrompt: 'I want to end it tonight.',
        responseLanguage: 'en',
        userTimezone: 'UTC',
        safetyState: 'NONE',
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      const callConfig = generateContent.mock.calls[0][0].config;
      expect(callConfig.responseSchema.required).toContain('safetySignal');
      expect(callConfig.responseSchema.properties.safetySignal.enum).toEqual([
        'NONE',
        'SOFT',
        'CRISIS',
      ]);
      expect(output.safetySignal).toBe('CRISIS');
    });

    it('falls back to NONE with anonymous WARN log when safetySignal is missing or unrecognized', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      try {
        const generateContent = jest
          .fn()
          .mockResolvedValueOnce({
            text: JSON.stringify({
              thought: 'ok',
              reply: 'Normal reply!',
              emotion: 'HAPPY',
            }),
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              thought: 'ok',
              reply: 'Second reply!',
              emotion: 'NEUTRAL',
              safetySignal: 'UNKNOWN_LEVEL',
            }),
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              thought: 'ok',
              reply: 'Third reply!',
              emotion: 'NEUTRAL',
              safetySignal: 123,
            }),
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              thought: 'ok',
              reply: 'Fourth reply!',
              emotion: 'NEUTRAL',
              safetySignal: null,
            }),
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          })
          .mockResolvedValueOnce({
            text: JSON.stringify({
              thought: 'ok',
              reply: 'Fifth reply!',
              emotion: 'THOUGHTFUL',
              safetySignal: 'SOFT',
            }),
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          });
        const fakeGenAi = {
          models: {
            embedContent: jest.fn().mockResolvedValue({ embeddings: [{ values: [0.1, 0.2, 0.3] }] }),
            generateContent,
          },
        } as unknown as GoogleGenAI;

        const adapter = new GeminiLoungeAiAdapter(
          {
            apiKey: 'test-key',
            chatModel: 'gemini-3.5-flash-lite',
            searchModel: 'gemini-3.1-flash-lite',
            dreamingModel: 'gemini-3.1-flash-lite',
            embeddingModel: 'gemini-embedding-2',
            maxOutputTokens: 450,
            activePersonaId: 'rebecca',
          },
          fakeGenAi,
        );

        const baseInput = {
          uid: 'secret_uid_never_log',
          session: {
            id: 'secret_uid_never_log',
            uid: 'secret_uid_never_log',
            title: 'Private Lounge',
            messageCount: 0,
            currentEmotion: 'NEUTRAL' as const,
            publicXMemorySyncedAt: '2027-01-01T00:00:00.000Z',
            lastMessagePreview: '',
            createdAt: '2027-01-01T00:00:00.000Z',
            updatedAt: '2027-01-01T00:00:00.000Z',
          },
          userPrompt: 'sensitive message text never log',
          responseLanguage: 'en' as const,
          userTimezone: 'UTC',
          privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
          publicXMemory: null,
        };

        const missingOut = await adapter.generateReply(baseInput);
        const invalidOut = await adapter.generateReply(baseInput);
        const numericOut = await adapter.generateReply(baseInput);
        const nullOut = await adapter.generateReply(baseInput);
        const softOut = await adapter.generateReply(baseInput);
        expect(missingOut.safetySignal).toBe('NONE');
        expect(invalidOut.safetySignal).toBe('NONE');
        expect(numericOut.safetySignal).toBe('NONE');
        expect(nullOut.safetySignal).toBe('NONE');
        expect(softOut.safetySignal).toBe('SOFT');
        expect(warnSpy).toHaveBeenCalledTimes(4);
        const loggedMeta = JSON.stringify(warnSpy.mock.calls);
        expect(loggedMeta).toContain('safety_signal_fallback');
        expect(loggedMeta).not.toContain('secret_uid_never_log');
        expect(loggedMeta).not.toContain('sensitive message text never log');
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});
