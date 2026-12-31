import { ApiError, type GoogleGenAI } from '@google/genai';
import { getActivePersona } from '@rebecca/persona';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import {
  FAQ_EMBEDDING_DIMENSIONS,
  FAQ_EMBEDDING_MODEL,
  getInterpolatedLoungeFaqEntries,
  getRawLoungeFaqEntries,
  l2NormalizeVector,
  parseLoungeFaqVectors,
  parseRawLoungeFaqEntries,
  rankLoungeHelpEntriesByVector,
  resolveLoungePersonaPlaceholders,
  type RawLoungeFaqEntry,
} from '../../src/features/sessions/domain/loungeHelpCatalog';
import { buildLoungeToolDispatchInstruction } from '../../src/features/sessions/domain/loungeIllustrationPacing.helpers';
import { LoungeUpstreamUnavailableError } from '../../src/utils/errors';

function makeUnitBasis(dimIndex: number): number[] {
  const vec = new Array<number>(FAQ_EMBEDDING_DIMENSIONS).fill(0);
  vec[dimIndex] = 1;
  return vec;
}

describe('loungeHelpCatalog & pure gemini-embedding-001 retrieval', () => {
  describe('l2NormalizeVector', () => {
    it('normalizes finite non-zero vectors to unit Euclidean length', () => {
      const normalized = l2NormalizeVector([3, 4]);
      expect(normalized[0]).toBeCloseTo(0.6, 6);
      expect(normalized[1]).toBeCloseTo(0.8, 6);
      const norm = Math.sqrt(normalized.reduce((acc, val) => acc + val * val, 0));
      expect(norm).toBeCloseTo(1, 6);
    });

    it('throws fail-fast on empty, non-finite, or zero-norm vectors', () => {
      expect(() => l2NormalizeVector([])).toThrow('empty');
      expect(() => l2NormalizeVector([0, 0, 0])).toThrow('zero-norm');
      expect(() => l2NormalizeVector([1, Number.NaN])).toThrow('non-finite');
      expect(() => l2NormalizeVector([1, Number.POSITIVE_INFINITY])).toThrow('non-finite');
    });
  });

  describe('loungeFaqEntries.json parity and zero keyword arrays', () => {
    it('contains zero keyword/alias fields and omits hardcoded quota/expiry/price claims', () => {
      const entries = getRawLoungeFaqEntries();
      expect(entries.length).toBeGreaterThanOrEqual(20);

      for (const entry of entries) {
        const keys = Object.keys(entry);
        expect(keys).not.toContain('keywords');
        expect(keys).not.toContain('aliases');
        expect(entry.summary).not.toMatch(/\b50\/day\b/i);
        expect(entry.summary).not.toMatch(/\b60-day\b/i);
        expect(entry.summary).not.toMatch(/\b60 days\b/i);
      }

      const ids = new Set(entries.map((entry) => entry.id));
      expect(ids.has('guidelines-scope-ip')).toBe(true);
      expect(ids.has('guidelines-ok-fanworks')).toBe(true);
      expect(ids.has('guidelines-ok-ai-lora')).toBe(true);
      expect(ids.has('guidelines-ok-monetization')).toBe(true);
      expect(ids.has('guidelines-ok-commissions')).toBe(true);
      expect(ids.has('guidelines-ok-screenshots-quotes')).toBe(true);
      expect(ids.has('guidelines-ok-doujin')).toBe(true);
      expect(ids.has('guidelines-community-sharing')).toBe(true);
      expect(ids.has('guidelines-ng-commercial-paywall')).toBe(true);
      expect(ids.has('guidelines-ng-clone-bots')).toBe(true);
      expect(ids.has('guidelines-ng-rewards-and-models')).toBe(true);
      expect(ids.has('guidelines-ng-ai-merch')).toBe(true);
      expect(ids.has('guidelines-ng-harmful-content')).toBe(true);
      expect(ids.has('guidelines-commercial-contact')).toBe(true);
      expect(ids.has('guidelines-disclaimer-amendments')).toBe(true);
      expect(ids.has('guidelines-governing-law')).toBe(true);
      expect(ids.has('quota-daily-reset')).toBe(true);
      expect(ids.has('quota-fifo-tickets-expiry')).toBe(true);
      expect(ids.has('access-x-login-no-follow')).toBe(true);
      expect(ids.has('billing-plans-stripe')).toBe(true);
      expect(ids.has('privacy-memory-isolation')).toBe(true);
      expect(ids.has('gallery-unlock-basics')).toBe(true);
    });

    it('interpolates persona placeholders completely with no leftover template braces', () => {
      const interpolated = getInterpolatedLoungeFaqEntries('rebecca');
      const persona = getActivePersona('rebecca');
      for (const entry of interpolated) {
        expect(entry.title).not.toMatch(/\{\{[A-Z_]+\}\}/);
        expect(entry.summary).not.toMatch(/\{\{[A-Z_]+\}\}/);
        expect(entry.authoritativeUrl.startsWith(persona.metadata.lounge.portalOrigin)).toBe(true);
      }

      const tokens = resolveLoungePersonaPlaceholders(persona, 'https://portal.example.com/');
      expect(tokens.PORTAL_ORIGIN).toBe('https://portal.example.com');
      expect(tokens.CHARACTER_ENGLISH_NAME).toBe(persona.metadata.englishName);
    });
  });

  describe('schema validation', () => {
    it('rejects malformed FAQ entry catalogs and mismatched vector datasets', () => {
      expect(() => parseRawLoungeFaqEntries([])).toThrow('non-empty array');
      expect(() =>
        parseRawLoungeFaqEntries([
          { id: 'a', category: 'quota', authoritativePath: '/', title: 'T', summary: 'S' },
          { id: 'a', category: 'quota', authoritativePath: '/', title: 'T2', summary: 'S2' },
        ]),
      ).toThrow('duplicate id');
      expect(() =>
        parseRawLoungeFaqEntries([
          { id: 'bad', category: 'invalid', authoritativePath: '/', title: 'T', summary: 'S' },
        ]),
      ).toThrow('invalid category');
      expect(() =>
        parseRawLoungeFaqEntries([
          { id: 'bad', category: 'quota', authoritativePath: 'relative', title: 'T', summary: 'S' },
        ]),
      ).toThrow('must start with "/"');

      expect(() => parseLoungeFaqVectors(null)).toThrow('must be an object');
      expect(() =>
        parseLoungeFaqVectors({
          model: FAQ_EMBEDDING_MODEL,
          outputDimensionality: 512,
          normalized: true,
          generatedAt: '2026-12-30T00:00:00.000Z',
          vectors: [],
        }),
      ).toThrow('outputDimensionality');
      expect(() =>
        parseLoungeFaqVectors(
          {
            model: 'gemini-embedding-2',
            outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
            normalized: true,
            generatedAt: '2026-12-30T00:00:00.000Z',
            vectors: [{ id: 'a', values: makeUnitBasis(0) }],
          },
          new Set(['a']),
        ),
      ).toThrow('model mismatch');
      expect(() =>
        parseLoungeFaqVectors(
          {
            model: FAQ_EMBEDDING_MODEL,
            outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
            normalized: true,
            generatedAt: '2026-12-30T00:00:00.000Z',
            vectors: [{ id: 'a', values: makeUnitBasis(0) }],
          },
          new Set(['a', 'missing_b']),
        ),
      ).toThrow('missing vector for entry "missing_b"');
    });
  });

  describe('rankLoungeHelpEntriesByVector', () => {
    const customEntries: readonly RawLoungeFaqEntry[] = [
      {
        id: 'q1',
        category: 'quota',
        authoritativePath: '/',
        title: 'Quota Reset',
        summary: 'Local midnight reset',
      },
      {
        id: 'g1',
        category: 'guidelines',
        authoritativePath: '/guidelines#permitted',
        title: 'Fan Art',
        summary: 'Non-commercial OK',
      },
    ];
    const customVectors = new Map<string, readonly number[]>([
      ['q1', makeUnitBasis(0)],
      ['g1', makeUnitBasis(1)],
    ]);

    it('ranks strictly by cosine similarity and applies category filter', () => {
      const topAll = rankLoungeHelpEntriesByVector(makeUnitBasis(1), 'all', {
        entries: customEntries,
        vectorsById: customVectors,
      });
      expect(topAll.entries.map((entry) => entry.id)).toEqual(['g1', 'q1']);
      expect(topAll.entries[0].score).toBe(1);
      expect(topAll.authoritativeUrl).toContain('/guidelines#permitted');

      const quotaOnly = rankLoungeHelpEntriesByVector(makeUnitBasis(1), 'quota', {
        entries: customEntries,
        vectorsById: customVectors,
      });
      expect(quotaOnly.entries.map((entry) => entry.id)).toEqual(['q1']);

      expect(() =>
        rankLoungeHelpEntriesByVector(makeUnitBasis(1), 'all', {
          entries: customEntries,
          vectorsById: customVectors,
          topK: Number.NaN,
        }),
      ).toThrow('topK must be a finite number');
    });

    it('fails fast on wrong-dimension or zero-norm query vectors with zero keyword fallback', () => {
      expect(() =>
        rankLoungeHelpEntriesByVector([1, 0, 0], 'all', {
          entries: customEntries,
          vectorsById: customVectors,
        }),
      ).toThrow(`must have length ${FAQ_EMBEDDING_DIMENSIONS}`);

      expect(() =>
        rankLoungeHelpEntriesByVector(
          new Array<number>(FAQ_EMBEDDING_DIMENSIONS).fill(0),
          'all',
          { entries: customEntries, vectorsById: customVectors },
        ),
      ).toThrow('zero-norm');
    });
  });

  describe('loungeConfig faqEmbeddingModel & dispatch instruction', () => {
    it('keeps faqEmbeddingModel strictly separate from geminiEmbeddingModel', () => {
      const cfg = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        LOUNGE_GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2',
      });
      expect(cfg.geminiEmbeddingModel).toBe('gemini-embedding-2');
      expect(cfg.faqEmbeddingModel).toBe('gemini-embedding-001');

      const override = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        LOUNGE_GEMINI_FAQ_EMBEDDING_MODEL: 'gemini-embedding-001-custom',
      });
      expect(override.faqEmbeddingModel).toBe('gemini-embedding-001-custom');
    });

    it('emits lookup_lounge_help Phase 1 dispatch guidance when enabled', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: false,
        allowHelpLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: null,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: false,
        },
      });
      expect(prompt).toContain('[lookup_lounge_help]');
      expect(prompt).toContain('Do NOT answer policy, reset-hour, pricing, or legal-permission questions from memory.');
    });
  });

  describe('GeminiLoungeAiAdapter embedFaqQuery fail-fast behavior', () => {
    function createAdapterWithEmbed(embedContent: jest.Mock): GeminiLoungeAiAdapter {
      return new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-gemini-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          faqEmbeddingModel: 'gemini-embedding-001',
          maxOutputTokens: 2048,
          activePersonaId: 'rebecca',
          maxRetries: 2,
          baseDelayMs: 1,
          maxDelayMs: 2,
          random: () => 0.5,
          sleep: async () => undefined,
        },
        { models: { embedContent, generateContent: jest.fn() } } as unknown as GoogleGenAI,
      );
    }

    it('requests RETRIEVAL_QUERY 768-dim and manually L2-normalizes the returned vector', async () => {
      const raw = new Array<number>(FAQ_EMBEDDING_DIMENSIONS).fill(0);
      raw[0] = 3;
      raw[1] = 4;
      const embedContent = jest.fn(async () => ({ embeddings: [{ values: raw }] }));
      const adapter = createAdapterWithEmbed(embedContent);

      await expect(adapter.embedFaqQuery('   ')).rejects.toThrow('must not be empty');
      const vector = await adapter.embedFaqQuery('When does quota reset?');
      expect(embedContent).toHaveBeenCalledWith({
        model: 'gemini-embedding-001',
        contents: 'When does quota reset?',
        config: {
          taskType: 'RETRIEVAL_QUERY',
          outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
        },
      });
      expect(vector[0]).toBeCloseTo(0.6, 6);
      expect(vector[1]).toBeCloseTo(0.8, 6);
    });

    it('propagates LoungeUpstreamUnavailableError on exhausted 503 retries (no keyword fallback)', async () => {
      const embedContent = jest.fn(async () => {
        throw new ApiError({ message: 'Service unavailable', status: 503 });
      });
      const adapter = createAdapterWithEmbed(embedContent);

      await expect(adapter.embedFaqQuery('fan art rules')).rejects.toThrow(
        LoungeUpstreamUnavailableError,
      );
      expect(embedContent).toHaveBeenCalledTimes(3);
    });

    it('propagates LoungeUpstreamUnavailableError on empty or zero-norm vectors', async () => {
      const emptyEmbed = jest.fn(async () => ({ embeddings: [{ values: [] }] }));
      await expect(createAdapterWithEmbed(emptyEmbed).embedFaqQuery('rules')).rejects.toThrow(
        LoungeUpstreamUnavailableError,
      );

      const zeroEmbed = jest.fn(async () => ({
        embeddings: [{ values: new Array<number>(FAQ_EMBEDDING_DIMENSIONS).fill(0) }],
      }));
      await expect(createAdapterWithEmbed(zeroEmbed).embedFaqQuery('rules')).rejects.toThrow(
        LoungeUpstreamUnavailableError,
      );
    });

    it('executes lookup_lounge_help tool inside generateReply and injects userSnapshot', async () => {
      const queryVec = makeUnitBasis(0);
      const embedContent = jest.fn(async () => ({ embeddings: [{ values: queryVec }] }));
      const generateContent = jest
        .fn()
        .mockResolvedValueOnce({
          functionCalls: [
            {
              name: 'lookup_lounge_help',
              args: { query: 'reset timing', category: 'quota' },
            },
          ],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'lookup_lounge_help' } }],
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          text: '{"thought":"answered from help tool","reply":"毎日あなたのローカル深夜0時にリセットされるわよ。","emotion":"NEUTRAL"}',
        });

      const adapter = new GeminiLoungeAiAdapter(
        {
          apiKey: 'test-gemini-key',
          chatModel: 'gemini-3.5-flash-lite',
          searchModel: 'gemini-3.1-flash-lite',
          dreamingModel: 'gemini-3.1-flash-lite',
          embeddingModel: 'gemini-embedding-2',
          faqEmbeddingModel: 'gemini-embedding-001',
          maxOutputTokens: 2048,
          activePersonaId: 'rebecca',
          maxRetries: 1,
          baseDelayMs: 1,
          maxDelayMs: 2,
          random: () => 0.5,
          sleep: async () => undefined,
        },
        { models: { embedContent, generateContent } } as unknown as GoogleGenAI,
      );

      const reply = await adapter.generateReply({
        uid: 'uid_help_1',
        session: {
          id: 'uid_help_1',
          uid: 'uid_help_1',
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2026-12-30T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2026-12-30T00:00:00.000Z',
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
        userPrompt: 'It resets every 9 jtc right?',
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
        lookupLoungeHelpEnabled: true,
        helpUserSnapshot: {
          userTimezone: 'Asia/Tokyo',
          nextDailyResetAtLocal: '2026-12-31 00:00 JST',
          tier: 'FREE',
          status: 'ACTIVE',
          dailyTurnQuota: 3,
          dailyRemainingTurns: 2,
          purchasedRemainingTurns: 10,
        },
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      });

      expect(reply.emotion).toBe('NEUTRAL');
      const faqEmbedCalls = embedContent.mock.calls.filter(
        (call) =>
          (call as unknown as [{ model?: string }])[0]?.model === 'gemini-embedding-001',
      );
      expect(faqEmbedCalls).toHaveLength(1);
      expect(faqEmbedCalls[0]).toEqual([
        {
          model: 'gemini-embedding-001',
          contents: 'reset timing',
          config: {
            taskType: 'RETRIEVAL_QUERY',
            outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
          },
        },
      ]);
      const phase2Contents = generateContent.mock.calls[1][0].contents;
      const fnResponsePart = phase2Contents
        .flatMap((turn: { parts?: Array<{ functionResponse?: { name?: string; response?: Record<string, unknown> } }> }) => turn.parts ?? [])
        .find((part: { functionResponse?: { name?: string } }) => part.functionResponse?.name === 'lookup_lounge_help');
      expect(fnResponsePart?.functionResponse?.response).toMatchObject({
        status: 'FOUND',
        userSnapshot: {
          userTimezone: 'Asia/Tokyo',
          nextDailyResetAtLocal: '2026-12-31 00:00 JST',
          dailyTurnQuota: 3,
        },
      });
    });
  });
});
