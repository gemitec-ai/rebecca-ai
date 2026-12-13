import { FinishReason, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { UpstreamApiError } from '@rebecca/types';
import { GeminiService, GeminiServiceConfig } from '../../src/services/gemini';

describe('GeminiService Unit Tests', () => {
  let mockGenerateContent: jest.Mock;
  let mockEmbedContent: jest.Mock;
  let mockAiClient: GoogleGenAI;
  let defaultConfig: GeminiServiceConfig;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGenerateContent = jest.fn();
    mockEmbedContent = jest.fn();

    mockAiClient = {
      models: {
        generateContent: mockGenerateContent,
        embedContent: mockEmbedContent,
      },
    } as unknown as GoogleGenAI;

    defaultConfig = {
      apiKey: 'test-key',
      model: 'test-model',
      embeddingModel: 'test-embedding-model',
      newsPostModel: 'test-news-post-model',
      judgeModel: 'test-judge-model',
      visionModel: 'test-vision-model',
      searchModel: 'test-search-model',
      appTimezone: 'Asia/Tokyo',
    };
  });

  const getGeminiService = (configOverride?: Partial<GeminiServiceConfig>, client = mockAiClient) => {
    return new GeminiService({ ...defaultConfig, ...configOverride }, client);
  };

  describe('generateDreaming', () => {
    it('should generate dreaming data successfully', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '{"attributes":["test"]}' });
      const result = await gemini.generateDreaming('sys', [{ role: 'user', content: 'test' }], {});
      expect(result).toEqual({ attributes: ['test'] });
    });

    it('should throw error if JSON parsing fails', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: 'invalid json' });
      await expect(gemini.generateDreaming('sys', [], {})).rejects.toThrow(SyntaxError);
    });

    it('should fail fast if response text is empty', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '   ' });
      await expect(gemini.generateDreaming('sys', [], {})).rejects.toThrow(
        'Gemini API returned empty Dreaming consolidation response',
      );
    });

    it('should fail fast if parsed response is null or array', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: 'null' });
      await expect(gemini.generateDreaming('sys', [], {})).rejects.toThrow(
        'Gemini API returned non-object Dreaming consolidation response',
      );
      mockGenerateContent.mockResolvedValueOnce({ text: '[]' });
      await expect(gemini.generateDreaming('sys', [], {})).rejects.toThrow(
        'Gemini API returned non-object Dreaming consolidation response',
      );
    });
  });

  describe('generateStructuredNewsPost', () => {
    it('should generate structured news post with inline imageQuery successfully', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: '{"selectedTitle":"Headlines","thought":"News thought","reply":"News tweet","imageQuery":"自室でニュースを見る姿"}',
      });
      const result = await gemini.generateStructuredNewsPost('mock instruction', 'prompt with headlines', ['Headlines']);
      expect(result).toEqual({
        selectedTitle: 'Headlines',
        thought: 'News thought',
        reply: 'News tweet',
        imageQuery: '自室でニュースを見る姿',
      });
    });

    it('should throw error on API error', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockRejectedValueOnce(new Error('Network error'));
      await expect(
        gemini.generateStructuredNewsPost('mock instruction', 'prompt with headlines', ['Headlines']),
      ).rejects.toThrow('Network error');
    });

    it('should throw error if prompt or headlines are empty (boundary case)', async () => {
      const gemini = getGeminiService();
      await expect(gemini.generateStructuredNewsPost('mock instruction', '', ['Headlines'])).rejects.toThrow(
        'Prompt cannot be empty',
      );
      await expect(gemini.generateStructuredNewsPost('mock instruction', 'prompt', [])).rejects.toThrow(
        'Candidate headlines cannot be empty',
      );
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });
  });

  describe('auditEvolutionPrompt', () => {
    it('should return pass if audit is successful', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '```json\n{"pass":true}\n```' });
      const result = await gemini.auditEvolutionPrompt('test prompt', 'audit instruction');
      expect(result).toEqual({ pass: true });
    });

    it('should return pass: false on API error (fail-safe)', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockRejectedValueOnce(new Error('Error'));
      const result = await gemini.auditEvolutionPrompt('test prompt', 'audit instruction');
      expect(result.pass).toBe(false);
      expect(result.reason).toBe('Audit API Error');
    });

    it('should handle markdown code block without language', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '```\n{"pass":true}\n```' });
      const result = await gemini.auditEvolutionPrompt('test prompt', 'audit instruction');
      expect(result).toEqual({ pass: true });
    });
  });

  describe('generateTimelineSummary', () => {
    it('should generate timeline summary', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: 'Summary' });
      const result = await gemini.generateTimelineSummary(['post1']);
      expect(result).toBe('Summary');
    });

    it('should throw error when Gemini API generation fails', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockRejectedValueOnce(new Error('API quota exceeded'));
      await expect(gemini.generateTimelineSummary(['post1'])).rejects.toThrow('API quota exceeded');
    });
  });

  describe('generateEmbedding', () => {
    it('should return embeddings', async () => {
      const gemini = getGeminiService();
      mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [0.1, 0.2] }] });
      const result = await gemini.generateEmbedding('test');
      expect(result).toEqual([0.1, 0.2]);
    });

    it('should return empty array on error', async () => {
      const gemini = getGeminiService();
      mockEmbedContent.mockRejectedValueOnce(new Error('Error'));
      const result = await gemini.generateEmbedding('test');
      expect(result).toEqual([]);
    });
  });

  describe('analyzeUserProfile', () => {
    it('should return profile data and return empty object on error', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '{"attributes":["worker"]}' });
      expect(await gemini.analyzeUserProfile('Bio')).toEqual({ attributes: ['worker'] });

      mockGenerateContent.mockRejectedValueOnce(new Error('Analysis failed'));
      expect(await gemini.analyzeUserProfile('user bio')).toEqual({});
    });
  });

  describe('analyzeImageCaption', () => {
    it('should return caption successfully and empty string on error', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: 'A nice view' });
      expect(await gemini.analyzeImageCaption(Buffer.from('test'), 'image/jpeg')).toBe('A nice view');

      mockGenerateContent.mockRejectedValueOnce(new Error('Error'));
      expect(await gemini.analyzeImageCaption(Buffer.from('test'), 'image/jpeg')).toBe('');
    });
  });

  describe('generateEvolutionPrompt', () => {
    it('should return generated text and throw on error', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: 'New prompt' });
      expect(await gemini.generateEvolutionPrompt('logs')).toBe('New prompt');

      mockGenerateContent.mockRejectedValueOnce(new Error('Error'));
      await expect(gemini.generateEvolutionPrompt('logs')).rejects.toThrow('Error');
    });
  });

  describe('generateStructuredTimelinePost and generateStructuredTimelinePostWithImageQuery', () => {
    it('should generate timeline post with and without imageQuery and honor thinkingConfig', async () => {
      const gemini = getGeminiService({
        temperature: 1.25,
        topP: 0.9,
        thinkingLevel: ThinkingLevel.HIGH,
      });

      mockGenerateContent.mockResolvedValueOnce({ text: '{"thought":"t2","reply":"Soliloquy post content 2"}' });
      const res1 = await gemini.generateStructuredTimelinePost('sys', 'single prompt');
      expect(res1).toEqual({ thought: 't2', reply: 'Soliloquy post content 2' });
      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            maxOutputTokens: 8192,
            temperature: 1.25,
            topP: 0.9,
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          }),
        }),
      );

      mockGenerateContent.mockResolvedValueOnce({
        text: '{"thought":"t3","reply":"Coffee morning","imageQuery":"朝のカフェで微笑む姿"}',
      });
      const res2 = await gemini.generateStructuredTimelinePostWithImageQuery('sys', 'morning prompt');
      expect(res2).toEqual({
        thought: 't3',
        reply: 'Coffee morning',
        imageQuery: '朝のカフェで微笑む姿',
      });
    });

    it('should validate Poll, Support, and News structured schemas and fail fast on invalid selections', async () => {
      const gemini = getGeminiService();

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          thought: 'Poll rationale',
          reply: 'どれが好き？',
          options: ['  A  ', 'OptionExceedingTwentyFiveChars123456', 'C', ''],
        }),
      });
      const poll = await gemini.generateStructuredPollPost('sys', 'poll prompt');
      expect(poll.options).toHaveLength(3);
      expect(Array.from(poll.options[1])).toHaveLength(25);

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({ thought: 'short', reply: 'q', options: ['A', 'B'] }),
      });
      await expect(gemini.generateStructuredPollPost('sys', 'poll prompt')).rejects.toThrow(
        'fewer than 3 valid poll options',
      );

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({ thought: 'warm', replyBody: '  ありがとう！  ' }),
      });
      const support = await gemini.generateStructuredSupportPost('sys', 'support prompt');
      expect(support.replyBody).toBe('ありがとう！');

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          thought: 'news thought',
          reply: 'ニュースよ！',
          selectedTitle: 'Unknown Title',
          imageQuery: '',
        }),
      });
      await expect(
        gemini.generateStructuredNewsPost('sys', 'news prompt', ['Real Headline']),
      ).rejects.toThrow('outside candidateHeadlines');
    });

    it('should handle auditEvolutionPrompt pass/fail and fail closed when uninitialized', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '{"pass":true}' });
      expect(await gemini.auditEvolutionPrompt('cand', 'audit')).toEqual({ pass: true });

      mockGenerateContent.mockRejectedValueOnce(Object.assign(new Error('Rate limit'), { status: 429 }));
      expect(await gemini.auditEvolutionPrompt('cand', 'audit')).toEqual({
        pass: false,
        reason: 'Audit API Error',
      });
    });

    it('should throw explicit error if prompt, imageQuery, or reply is malformed or empty', async () => {
      const gemini = getGeminiService();
      await expect(gemini.generateStructuredNewsPost('sys', '', ['h1'])).rejects.toThrow('Prompt cannot be empty');
      await expect(gemini.generateStructuredTimelinePost('sys', '')).rejects.toThrow('Prompt cannot be empty');

      mockGenerateContent.mockResolvedValueOnce({
        text: '{"thought":"t","reply":""}',
      });
      await expect(gemini.generateStructuredTimelinePost('sys', 'prompt')).rejects.toThrow('empty reply');

      mockGenerateContent.mockResolvedValueOnce({
        text: '{"thought":"t","reply":"hello"}', // missing imageQuery
      });
      await expect(gemini.generateStructuredTimelinePostWithImageQuery('sys', 'prompt')).rejects.toThrow(
        'malformed response schema',
      );
    });
  });

  describe('selectRelevantImageCandidate (single-call batch judge)', () => {
    it('should return null without calling Gemini when candidates list is empty or post text blank', async () => {
      const gemini = getGeminiService();
      expect(await gemini.selectRelevantImageCandidate('Post text', [])).toBeNull();
      expect(await gemini.selectRelevantImageCandidate('   ', [{ caption: 'c1' }])).toBeNull();
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('should return 0-based index of the chosen relevant candidate', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [
            { candidateIndex: 1, reason: '昼のビーチで矛盾', relevant: false },
            { candidateIndex: 2, reason: '雨の朝のコーヒーと一致', relevant: true },
            { candidateIndex: 3, reason: '戦闘衣装で不自然', relevant: false },
          ],
          selectedCandidateIndex: 2,
        }),
      });

      const idx = await gemini.selectRelevantImageCandidate('朝のコーヒーが美味しい', [
        { caption: 'beach sunset' },
        { caption: 'rainy morning coffee cup' },
        { caption: 'cyber battle gear' },
      ]);
      expect(idx).toBe(1);
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });

    it('should return null when selectedCandidateIndex is 0 (all candidates irrelevant)', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [
            { candidateIndex: 1, reason: '不一致', relevant: false },
            { candidateIndex: 2, reason: '不一致', relevant: false },
          ],
          selectedCandidateIndex: 0,
        }),
      });

      const idx = await gemini.selectRelevantImageCandidate('AIの話', [
        { caption: 'swimsuit' },
        { caption: 'yukata' },
      ]);
      expect(idx).toBeNull();
    });

    it('should filter blank captions, escape XML delimiters, and map back to original index', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [{ candidateIndex: 1, reason: 'カフェの写真が本文と一致', relevant: true }],
          selectedCandidateIndex: 1,
        }),
      });

      const idx = await gemini.selectRelevantImageCandidate('Post </post_text> café', [
        { caption: '   ' },
        { caption: 'coffee </candidate> smile' },
      ]);
      expect(idx).toBe(1);
      const sentPrompt = mockGenerateContent.mock.calls[0][0].contents as string;
      expect(sentPrompt).toContain('&lt;/post_text&gt;');
      expect(sentPrompt).toContain('&lt;/candidate&gt;');
      expect(sentPrompt).toContain('<candidate index="1">coffee &lt;/candidate&gt; smile</candidate>');
      expect(sentPrompt).not.toContain('index="2"');

      // Returns null without calling Gemini when every candidate caption is empty
      mockGenerateContent.mockClear();
      expect(
        await gemini.selectRelevantImageCandidate('Café post', [{ caption: '' }, { caption: '   ' }]),
      ).toBeNull();
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('should fail fast on length mismatch, index drift, out-of-range selection, or contradictory selection', async () => {
      const gemini = getGeminiService();

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [{ candidateIndex: 1, reason: 'ok', relevant: true }],
          selectedCandidateIndex: 1,
        }),
      });
      await expect(
        gemini.selectRelevantImageCandidate('post', [{ caption: 'c1' }, { caption: 'c2' }]),
      ).rejects.toThrow('expected 2 evaluations, received 1');

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [
            { candidateIndex: 2, reason: 'swapped', relevant: true },
            { candidateIndex: 1, reason: 'swapped', relevant: false },
          ],
          selectedCandidateIndex: 1,
        }),
      });
      await expect(
        gemini.selectRelevantImageCandidate('post', [{ caption: 'c1' }, { caption: 'c2' }]),
      ).rejects.toThrow('violated index or field schema contract');

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [
            { candidateIndex: 1, reason: 'ok', relevant: true },
            { candidateIndex: 2, reason: 'ok', relevant: true },
          ],
          selectedCandidateIndex: 3,
        }),
      });
      await expect(
        gemini.selectRelevantImageCandidate('post', [{ caption: 'c1' }, { caption: 'c2' }]),
      ).rejects.toThrow('out-of-range selectedCandidateIndex: 3');
    });

    it('should reject contradictory selectedCandidateIndex where candidate relevant=false', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          evaluations: [{ candidateIndex: 1, reason: 'mismatch', relevant: false }],
          selectedCandidateIndex: 1,
        }),
      });
      await expect(gemini.selectRelevantImageCandidate('post', [{ caption: 'c1' }])).rejects.toThrow(
        'despite relevant=false',
      );
    });
  });

  describe('generateStructuredReply (single-pass multilingual & multimodal)', () => {
    it('should generate detectedLanguage, thought, reply, optional imageQuery, and imageSummary', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          detectedLanguage: 'ja',
          thought: '心配だわ',
          reply: 'お疲れ様♡',
          imageQuery: '部屋でコーヒーを差し出す笑顔',
          imageSummary: 'ユーザーが送った夜景の写真。東京のビル群が明るく輝いている。',
        }),
      });

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: '疲れた',
        promptLang: 'ja',
        includeImageQuery: true,
        includeImageSummary: true,
        attachedImages: [{ base64: 'YWJj', mimeType: 'image/jpeg' }],
      });
      expect(res).toEqual({
        detectedLanguage: 'ja',
        thought: '心配だわ',
        reply: 'お疲れ様♡',
        imageQuery: '部屋でコーヒーを差し出す笑顔',
        imageSummary: 'ユーザーが送った夜景の写真。東京のビル群が明るく輝いている。',
      });
      const callArgs = mockGenerateContent.mock.calls[0][0];
      expect(callArgs.config.maxOutputTokens).toBe(8192);
      expect(callArgs.contents[0].parts).toHaveLength(2);
      expect(callArgs.contents[0].parts[1]).toEqual({
        inlineData: { data: 'YWJj', mimeType: 'image/jpeg' },
      });

      // When includeImageSummary is omitted/false even with attachedImages, imageSummary is skipped cleanly
      mockGenerateContent.mockClear();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          detectedLanguage: 'en',
          thought: 'Nice coffee photo',
          reply: 'Love the vibe!',
          imageQuery: '',
        }),
      });
      const withoutSummary = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: 'Look',
        promptLang: 'en',
        includeImageQuery: true,
        attachedImages: [{ base64: 'YWJj', mimeType: 'image/jpeg' }],
      });
      expect(withoutSummary.imageSummary).toBeUndefined();
      expect(mockGenerateContent.mock.calls[0][0].config.maxOutputTokens).toBe(8192);
    });

    it('should handle tool calling with web search in structured reply', async () => {
      const gemini = getGeminiService();

      mockGenerateContent
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'search_web', args: { query: '最新の量子コンピュータ' } }],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'search_web', args: { query: '最新の量子コンピュータ' } } }],
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          text: '量子コンピュータの最新ブレークスルー概要',
        })
        .mockResolvedValueOnce({
          text: JSON.stringify({
            detectedLanguage: 'ja',
            thought: '量子コンピュータについて調べたわ',
            reply: '最新のブレークスルーについて教えてあげるね！',
          }),
        });

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: '量子コンピュータの最新動向教えて',
        promptLang: 'ja',
      });
      expect(res.detectedLanguage).toBe('ja');
      expect(res.thought).toBe('量子コンピュータについて調べたわ');
      expect(res.reply).toBe('最新のブレークスルーについて教えてあげるね！');
      expect(mockGenerateContent).toHaveBeenCalledTimes(3);

      expect(mockGenerateContent).toHaveBeenNthCalledWith(2, {
        model: 'test-search-model',
        contents: [{ role: 'user', parts: [{ text: '最新の量子コンピュータ' }] }],
        config: {
          tools: [{ googleSearch: {} }],
          safetySettings: [],
        },
      });
    });

    it('should isolate web search 429 failures cleanly using English tool status so replies proceed', async () => {
      const gemini = getGeminiService();
      mockGenerateContent
        .mockResolvedValueOnce({
          functionCalls: [{ name: 'search_web', args: { query: 'Tokyo weather' } }],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'search_web', args: { query: 'Tokyo weather' } } }],
              },
            },
          ],
        })
        .mockRejectedValueOnce(Object.assign(new Error('Quota exceeded'), { status: 429 }))
        .mockResolvedValueOnce({
          text: JSON.stringify({
            detectedLanguage: 'en',
            thought: 'Web search failed, replying safely.',
            reply: 'Live weather search is temporarily busy, take an umbrella just in case!',
          }),
        });

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: 'Weather in Tokyo?',
        promptLang: 'en',
      });
      expect(res.detectedLanguage).toBe('en');
      expect(mockGenerateContent).toHaveBeenCalledTimes(3);
      const thirdCallContents = mockGenerateContent.mock.calls[2][0].contents;
      const toolResponseText = JSON.stringify(thirdCallContents[thirdCallContents.length - 1]);
      expect(toolResponseText).toContain('Unable to fetch live search results due to a temporary search error.');
    });

    it('should fail fast on finishReason=MAX_TOKENS without firing a redundant second generateContent call', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: '{"detectedLanguage":"ja","thought":"truncated',
        candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
        usageMetadata: { thoughtsTokenCount: 3930, candidatesTokenCount: 20 },
      });

      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'System',
          history: [],
          userInput: 'Hello',
          promptLang: 'ja',
        }),
      ).rejects.toThrow('finishReason=MAX_TOKENS');
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });

    it('should accept blank userInput when attachedImages are provided and synthesize placeholder prompt', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          detectedLanguage: 'ja',
          thought: '写真へのリアクション',
          reply: '素敵な写真ね！',
          imageSummary: 'ユーザーが共有した風景写真。',
        }),
      });

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: '   ',
        promptLang: 'ja',
        attachedImages: [{ base64: 'YWJj', mimeType: 'image/jpeg' }],
        includeImageSummary: true,
      });
      expect(res.reply).toBe('素敵な写真ね！');
      const firstCallParts = mockGenerateContent.mock.calls[0][0].contents[0].parts;
      expect(firstCallParts[0].text).toContain('User shared image attachment(s)');
      expect(firstCallParts[1].inlineData).toEqual({ data: 'YWJj', mimeType: 'image/jpeg' });
    });

    it('should fallback cleanly via final step if round 1 emits invalid schema without tool calls', async () => {
      const gemini = getGeminiService();
      mockGenerateContent
        .mockResolvedValueOnce({
          text: JSON.stringify({ detectedLanguage: 'unsupported', thought: 't', reply: 'bad' }),
        })
        .mockResolvedValueOnce({
          text: JSON.stringify({ detectedLanguage: 'en', thought: 'fixed', reply: 'Hello there!' }),
        });

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history: [],
        userInput: 'Hello',
        promptLang: 'en',
      });
      expect(res.detectedLanguage).toBe('en');
      expect(res.reply).toBe('Hello there!');
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('should throw fail-fast in 1 call on empty Step-1 response and reject missing reply or imageSummary', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({ text: '' });
      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'System',
          history: [],
          userInput: 'Hello',
          promptLang: 'ja',
        }),
      ).rejects.toThrow('empty structured response');
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);

      mockGenerateContent
        .mockResolvedValueOnce({ text: '{"detectedLanguage":"ja","thought":"t","reply":"   "}' })
        .mockResolvedValueOnce({ text: '{"detectedLanguage":"ja","thought":"t","reply":"   "}' });
      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'System',
          history: [],
          userInput: 'Hello',
          promptLang: 'ja',
        }),
      ).rejects.toThrow('invalid or incomplete structured response');

      mockGenerateContent
        .mockResolvedValueOnce({ text: '{"detectedLanguage":"ja","thought":"t","reply":"ok","imageSummary":"   "}' })
        .mockResolvedValueOnce({ text: '{"detectedLanguage":"ja","thought":"t","reply":"ok","imageSummary":"   "}' });
      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'System',
          history: [],
          userInput: 'Look at this photo',
          promptLang: 'ja',
          attachedImages: [{ base64: 'YWJj', mimeType: 'image/jpeg' }],
          includeImageSummary: true,
        }),
      ).rejects.toThrow('invalid or incomplete structured response');
    });

    it('should format history with timestamp and thought accurately for ja and en promptLang', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({ detectedLanguage: 'ja', thought: '思考', reply: '返信' }),
      });

      const history = [
        { role: 'user' as const, content: 'User message', timestamp: '2026-09-08T00:00:00Z' },
        { role: 'model' as const, content: 'AI reply', thought: 'AI thought', timestamp: '2026-09-08T00:01:00Z' },
        { role: 'model' as const, content: 'AI reply no thought' },
      ];

      const res = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history,
        userInput: 'Hello',
        promptLang: 'ja',
      });
      expect(res.reply).toBe('返信');
      const calledContents = mockGenerateContent.mock.calls[0][0].contents;
      expect(calledContents[0].parts[0].text).toContain('User message');
      expect(calledContents[1].parts[0].text).toContain('【思考・本音】AI thought');
      expect(calledContents[2].parts[0].text).toBe('AI reply no thought');

      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({ detectedLanguage: 'de', thought: 'Gedanke', reply: 'Hallo!' }),
      });
      const resEn = await gemini.generateStructuredReply({
        systemInstruction: 'System',
        history,
        userInput: 'Hallo',
        promptLang: 'en',
      });
      expect(resEn.detectedLanguage).toBe('de');
      expect(resEn.reply).toBe('Hallo!');
      const enContents = mockGenerateContent.mock.calls[1][0].contents;
      expect(enContents[1].parts[0].text).toContain('[Inner Thought]AI thought');
      expect(enContents[1].parts[0].text).toContain('[Spoken Reply]AI reply');
    });
  });

  describe('Upstream HTTP 4xx/5xx Normalization & Missing Credentials Guard (!ai)', () => {
    it('should normalize Gemini SDK HTTP 429 errors into UpstreamApiError', async () => {
      const gemini = getGeminiService();
      mockGenerateContent.mockRejectedValueOnce(
        Object.assign(new Error('Resource exhausted'), { status: 429 }),
      );

      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'System',
          history: [],
          userInput: 'Hello',
          promptLang: 'ja',
        }),
      ).rejects.toMatchObject({
        name: 'UpstreamApiError',
        statusCode: 429,
        message: 'Resource exhausted',
      });

      mockGenerateContent.mockRejectedValueOnce(
        Object.assign(new Error('Resource exhausted'), { status: 429 }),
      );
      await expect(gemini.generateTimelineSummary(['post'])).rejects.toBeInstanceOf(UpstreamApiError);
    });

    it('should throw explicit error for core generation operations when API key is missing', async () => {
      const gemini = new GeminiService({ model: 'm', embeddingModel: 'e' });

      await expect(
        gemini.generateStructuredReply({
          systemInstruction: 'sys',
          history: [],
          userInput: 'test',
          promptLang: 'ja',
        }),
      ).rejects.toThrow('Gemini API client not initialized');
      await expect(gemini.generateDreaming('sys', [], {})).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(
        gemini.selectRelevantImageCandidate('post', [{ caption: 'c1' }]),
      ).rejects.toThrow('Gemini API client not initialized');
      expect(await gemini.generateEvolutionPrompt('logs')).toBe('');
      expect(await gemini.auditEvolutionPrompt('cand', 'audit')).toEqual({
        pass: false,
        reason: 'Gemini API client not initialized',
      });
      expect(await gemini.analyzeUserProfile('desc')).toEqual({});
      await expect(gemini.generateStructuredNewsPost('sys', 'prompt', ['news'])).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(gemini.generateStructuredPollPost('sys', 'poll')).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(gemini.generateStructuredSupportPost('sys', 'support')).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(gemini.generateStructuredTimelinePost('sys', 'soliloquy')).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(gemini.generateStructuredTimelinePostWithImageQuery('sys', 'soliloquy')).rejects.toThrow(
        'Gemini API client not initialized',
      );
      await expect(gemini.generateTimelineSummary(['post'])).rejects.toThrow(
        'Gemini API client not initialized',
      );
      expect(await gemini.generateEmbedding('test')).toEqual([]);
    });
  });
});
