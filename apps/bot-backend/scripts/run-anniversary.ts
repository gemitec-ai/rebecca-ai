import 'dotenv/config';
import { ProactiveAnniversaryUseCase } from '../src/features/anniversary/usecase';
import { createDefaultDependencies } from '../src/index';
import { WikipediaAnniversaryProvider } from '../src/features/anniversary/providers/wikipedia';
import config from '../src/config';

const run = async () => {
  console.log('=========================================');
  console.log(' Anniversary Post Batch (Manual Dry Run)');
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
    const provider = new WikipediaAnniversaryProvider(
      deps.persona.metadata.userAgent,
      config.appTimezone,
    );
    const useCase = new ProactiveAnniversaryUseCase(deps, provider);
    const result = await useCase.execute();
    console.log('\n[Result]:', result);
  } catch (e) {
    console.error('Test failed:', e);
  }
};

run();
