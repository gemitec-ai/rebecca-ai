import type { GoogleGenAI } from '@google/genai';
import {
  AnnouncementTranslationError,
  GeminiLoungeAnnouncementTranslator,
} from '../../src/features/lounge/announcementTranslator';

describe('GeminiLoungeAnnouncementTranslator', () => {
  it('translates source announcement into all requested target locales and strips control chars', async () => {
    const generateContent = jest.fn().mockResolvedValue({
      text: JSON.stringify({
        translations: {
          en: {
            title: 'Maintenance\r\nNotice',
            content: '### Window\nStarts at **02:00 UTC**.\u0007',
          },
          de: {
            title: 'Wartungsankündigung',
            content: '### Fenster\nStartet um **02:00 UTC**.',
          },
        },
      }),
    });
    const translator = new GeminiLoungeAnnouncementTranslator({
      apiKey: 'test-key',
      model: 'gemini-test-model',
      timeoutMs: 5000,
      clientFactory: () =>
        ({ models: { generateContent } }) as unknown as Pick<GoogleGenAI, 'models'>,
    });

    const result = await translator.translate({
      sourceLocale: 'ja',
      title: 'メンテナンス </source_title>',
      content: '### 実施時間\n> 引用 & </source_content>\n**02:00 UTC** に開始します。',
      targetLocales: ['en', 'de'],
    });

    expect(result).toEqual({
      en: {
        title: 'Maintenance Notice',
        content: '### Window\nStarts at **02:00 UTC**.',
      },
      de: {
        title: 'Wartungsankündigung',
        content: '### Fenster\nStartet um **02:00 UTC**.',
      },
    });
    expect(generateContent).toHaveBeenCalledTimes(1);
    const callArg = generateContent.mock.calls[0][0] as {
      model: string;
      contents: Array<{ parts: Array<{ text: string }> }>;
      config: {
        abortSignal?: AbortSignal;
        responseMimeType: string;
        responseSchema: { properties: { translations: { required: string[] } } };
      };
    };
    expect(callArg.model).toBe('gemini-test-model');
    expect(callArg.config.responseMimeType).toBe('application/json');
    expect(callArg.config.responseSchema.properties.translations.required).toEqual(['en', 'de']);
    expect(callArg.config.abortSignal).toBeInstanceOf(AbortSignal);
    const promptText = callArg.contents[0].parts[0].text;
    expect(promptText).toContain('&lt;/source_title&gt;');
    expect(promptText).toContain('&lt;/source_content&gt;');
    expect(promptText).toContain('&gt; 引用 &amp;');
    expect(promptText.match(/<\/source_content>/g)).toHaveLength(1);
    expect(promptText.match(/<\/source_title>/g)).toHaveLength(1);
  });

  it('throws 503 when Gemini API key is missing', async () => {
    const translator = new GeminiLoungeAnnouncementTranslator({ apiKey: '   ' });
    await expect(
      translator.translate({
        sourceLocale: 'ja',
        title: 'Title',
        content: 'Body',
        targetLocales: ['en'],
      }),
    ).rejects.toMatchObject({ statusCode: 503 });
  });

  it('throws 502 on empty, malformed, missing-locale, or oversized Gemini output', async () => {
    const makeTranslator = (text: string | undefined) =>
      new GeminiLoungeAnnouncementTranslator({
        apiKey: 'test-key',
        timeoutMs: 5000,
        clientFactory: () =>
          ({
            models: { generateContent: jest.fn().mockResolvedValue({ text }) },
          }) as unknown as Pick<GoogleGenAI, 'models'>,
      });

    const input = {
      sourceLocale: 'ja' as const,
      title: 'Title',
      content: 'Body',
      targetLocales: ['en', 'de'] as const,
    };

    await expect(makeTranslator('').translate(input)).rejects.toMatchObject({ statusCode: 502 });
    await expect(makeTranslator('{bad json').translate(input)).rejects.toMatchObject({
      statusCode: 502,
    });
    await expect(makeTranslator('[]').translate(input)).rejects.toMatchObject({ statusCode: 502 });
    await expect(makeTranslator('{}').translate(input)).rejects.toMatchObject({ statusCode: 502 });
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: { en: { title: 'Hi', content: 'Body' } },
        }),
      ).translate(input),
    ).rejects.toThrow(/missing required locale "de"/);
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: {
            en: { title: 42, content: 'Body' },
            de: { title: 'Hallo', content: 'Body' },
          },
        }),
      ).translate(input),
    ).rejects.toMatchObject({ statusCode: 502 });
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: {
            en: { title: '   ', content: 'Body' },
            de: { title: 'Hallo', content: 'Body' },
          },
        }),
      ).translate(input),
    ).rejects.toMatchObject({ statusCode: 502 });
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: {
            en: { title: 'Hi', content: 'x'.repeat(10_001) },
            de: { title: 'Hallo', content: 'Body' },
          },
        }),
      ).translate(input),
    ).rejects.toMatchObject({ statusCode: 502 });
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: {
            en: { title: 't'.repeat(121), content: 'Body' },
            de: { title: 'Hallo', content: 'Body' },
          },
        }),
      ).translate(input),
    ).rejects.toMatchObject({ statusCode: 502 });
    await expect(
      makeTranslator(
        JSON.stringify({
          translations: {
            en: { title: 'Hi', content: '   ' },
            de: { title: 'Hallo', content: 'Body' },
          },
        }),
      ).translate(input),
    ).rejects.toMatchObject({ statusCode: 502 });

    // Exact max-length boundaries succeed (120 title chars, 10_000 content chars).
    const maxResult = await makeTranslator(
      JSON.stringify({
        translations: {
          en: { title: 't'.repeat(120), content: 'c'.repeat(10_000) },
          de: { title: 'Hallo', content: 'Text' },
        },
      }),
    ).translate({ ...input, sourceLocale: 'en', targetLocales: ['en', 'de'] });
    expect(maxResult.en?.title).toHaveLength(120);
    expect(maxResult.en?.content).toHaveLength(10_000);
  });

  it('throws 504 with aborted signal on timeout and 502 preserving cause on upstream SDK failures', async () => {
    let capturedSignal: AbortSignal | undefined;
    const slowTranslator = new GeminiLoungeAnnouncementTranslator({
      apiKey: 'test-key',
      timeoutMs: 15,
      clientFactory: () =>
        ({
          models: {
            generateContent: (req: { config?: { abortSignal?: AbortSignal } }) => {
              capturedSignal = req.config?.abortSignal;
              return new Promise(() => undefined);
            },
          },
        }) as unknown as Pick<GoogleGenAI, 'models'>,
    });
    await expect(
      slowTranslator.translate({
        sourceLocale: 'en',
        title: 'Hello',
        content: 'World',
        targetLocales: ['ja'],
      }),
    ).rejects.toMatchObject({ statusCode: 504 });
    expect(capturedSignal?.aborted).toBe(true);

    const upstreamErr = new Error('upstream 503');
    const errorTranslator = new GeminiLoungeAnnouncementTranslator({
      apiKey: 'test-key',
      timeoutMs: 5000,
      clientFactory: () =>
        ({
          models: {
            generateContent: jest.fn().mockRejectedValue(upstreamErr),
          },
        }) as unknown as Pick<GoogleGenAI, 'models'>,
    });
    let caught: unknown;
    try {
      await errorTranslator.translate({
        sourceLocale: 'en',
        title: 'Hello',
        content: 'World',
        targetLocales: ['ja'],
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AnnouncementTranslationError);
    expect((caught as AnnouncementTranslationError).statusCode).toBe(502);
    expect((caught as AnnouncementTranslationError).cause).toBe(upstreamErr);
  });
});
