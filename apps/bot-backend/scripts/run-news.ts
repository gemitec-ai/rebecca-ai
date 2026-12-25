import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { ProactiveNewsUseCase } from '../src/features/news/usecase';
import { GeminiSearchNewsProvider } from '../src/features/news/providers/geminiSearch';
import { createDefaultDependencies } from '../src/index';
import config from '../src/config';

const run = async () => {
  console.log('=========================================');
  console.log(' News Post Batch (Manual Dry Run)');
  console.log('=========================================');

  const deps = createDefaultDependencies(config);
  deps.xApi.tweet = async (text: string) => {
    console.log(`[MOCK TWEET]: ${text}`);
    return { data: { id: 'mock-tweet-id', text } };
  };
  deps.xApi.uploadMedia = async (buffer: Buffer, mimeType: string) => {
    console.log(`[MOCK UPLOAD MEDIA]: Uploading ${mimeType} buffer of size ${buffer.length} bytes`);
    return 'mock-media-id-12345';
  };
  deps.timelineRepo.saveTimelinePost = async (params: { text: string }) => {
    console.log(`[MOCK DB] Saved timeline post: ${params.text}`);
  };

  try {
    const provider = new GeminiSearchNewsProvider(
      // `@google/genai` v3 defaults to `v1`; pin `v1beta` to preserve v2 `generateContent` parity.
      new GoogleGenAI({ apiKey: config.gemini.apiKey, apiVersion: 'v1beta' }),
      config.gemini.searchModel,
    );
    const useCase = new ProactiveNewsUseCase(deps, provider, {
      dedupLookbackDays: config.news.dedupLookbackDays,
      dedupSimilarityThreshold: config.news.dedupSimilarityThreshold,
    });
    const result = await useCase.execute();
    console.log('\n[Result]:', result);
  } catch (e) {
    console.error('Test failed:', e);
  }
};

run();
