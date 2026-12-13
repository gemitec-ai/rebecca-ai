import { precomputedPersonaPatternEmbeddings } from '@rebecca/persona';
import { RandomEngagementUseCase } from '../../../src/features/engagement/usecase';
import { checkAndIncrementRateLimits } from '../../../src/core/rateLimiter';
import { downloadImage } from '../../../src/utils/image';
import { createMockDeps } from './testUtils';

jest.mock('../../../src/core/rateLimiter');
jest.mock('../../../src/utils/image');

const testConfig = { cooldownDays: 365 };

describe('Random Engagement Batch', () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    jest.clearAllMocks();
    deps = createMockDeps();
  });

  it('should engage with an eligible user without calling analyzeUserProfile and forward imageQuery', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([
      { id: 'user1' },
      { id: 'user2' },
    ]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([['user1', new Date()]]),
    );
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'user2', username: 'target_user', name: 'Target', description: 'I love games.' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({
      data: [{ id: 'tweet123', text: 'Playing games!' }],
    });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Relating to their gaming post naturally.',
      reply: 'Hey @target_user, playing games again?',
      imageQuery: '',
    });

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(result.status).toBe('success');
    expect(result.processedUser).toBe('target_user');
    expect(deps.gemini.analyzeUserProfile).not.toHaveBeenCalled();
    expect(deps.gemini.generateStructuredReply).toHaveBeenCalledWith(
      expect.objectContaining({
        promptLang: 'en',
        includeImageQuery: true,
        userInput: expect.stringContaining('Bio: I love games.'),
      }),
    );
    expect(deps.xApi.tweet).toHaveBeenCalledWith('Hey @target_user, playing games again?', { mediaIds: [] });
    expect(deps.firestore.saveTimelinePost).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Hey @target_user, playing games again?',
        thought: 'Relating to their gaming post naturally.',
        postType: 'random_engagement',
      }),
    );
    expect(deps.firestore.updateLastListInteraction).toHaveBeenCalledWith('user2');
  });

  it('should skip blocked user during random engagement selection', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([
      { id: 'blocked_u1' },
      { id: 'active_u2' },
    ]);
    (deps.firestore.getUserDoc as jest.Mock).mockImplementation(async (id: string) => {
      if (id === 'blocked_u1') return { status: 'BLOCKED' };
      return { status: 'ACTIVE' };
    });
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'active_u2', username: 'active_u2', name: 'Active', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't2', text: 'hi' }] });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Greeting active follower',
      reply: '@active_u2 Hello!',
      imageQuery: '',
    });

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(result.status).toBe('success');
    expect(result.processedUser).toBe('active_u2');
    expect(deps.xApi.tweet).toHaveBeenCalledWith('@active_u2 Hello!', { mediaIds: [] });
  });

  it('should skip if all users are still within the cooldown window', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([
      { id: 'user1' },
      { id: 'user2' },
    ]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([
        ['user1', new Date()],
        ['user2', new Date(Date.now() - 364 * 24 * 60 * 60 * 1000)],
      ]),
    );

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(result.status).toBe('success');
    expect(result.processedUser).toBeUndefined();
    expect(deps.xApi.tweet).not.toHaveBeenCalled();
  });

  it('should return success immediately if list cache is empty', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([]);
    const result = await new RandomEngagementUseCase(deps, testConfig).execute();
    expect(result.status).toBe('success');
    expect(result.processedUser).toBeUndefined();
  });

  it('should return skipped if rate limit hit after validating target profile and tweet', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u1' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u1', username: 'rate_user', name: 'Rate', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't1', text: 'hi' }] });
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: false, reason: 'limit' });

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('rate_limited');
    expect(deps.gemini.generateStructuredReply).not.toHaveBeenCalled();
  });

  it('should skip without consuming rate limit when profile or organic tweets are unavailable, and rethrow X API errors', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_no_prof' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValueOnce(null);

    const noProfileRes = await new RandomEngagementUseCase(deps, testConfig).execute();
    expect(noProfileRes).toEqual({ status: 'skipped', reason: 'Target user profile unavailable' });
    expect(checkAndIncrementRateLimits).not.toHaveBeenCalled();

    jest.clearAllMocks();
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_no_tweets' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValueOnce({
      data: { id: 'u_no_tweets', username: 'quiet_user', name: 'Quiet', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValueOnce({ data: [] });

    const noTweetsRes = await new RandomEngagementUseCase(deps, testConfig).execute();
    expect(noTweetsRes).toEqual({ status: 'skipped', reason: 'No valid tweets to engage with' });
    expect(checkAndIncrementRateLimits).not.toHaveBeenCalled();

    jest.clearAllMocks();
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_api_err' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValueOnce({
      data: { id: 'u_api_err', username: 'err_user', name: 'Err', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockRejectedValueOnce(new Error('X API 429 rate limited'));

    await expect(new RandomEngagementUseCase(deps, testConfig).execute()).rejects.toThrow(
      'X API 429 rate limited',
    );
    expect(checkAndIncrementRateLimits).not.toHaveBeenCalled();
  });

  it('should prioritize untouched followers before falling back to cooldown-eligible followers', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([
      { id: 'cooldown_ready' },
      { id: 'untouched_user' },
    ]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([['cooldown_ready', new Date(Date.now() - 400 * 24 * 60 * 60 * 1000)]]),
    );
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'untouched_user', username: 'fresh_user', name: 'Fresh', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't_fresh', text: 'hi' }] });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'First greeting',
      reply: '@fresh_user nice to meet you!',
      imageQuery: '',
    });

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(result.status).toBe('success');
    expect(result.processedUser).toBe('fresh_user');
    expect(deps.firestore.updateLastListInteraction).toHaveBeenCalledWith('untouched_user');
  });

  it('should fall back to cooldown-eligible followers when only untouched users are blocked', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([
      { id: 'blocked_untouched' },
      { id: 'cooldown_ready' },
    ]);
    (deps.firestore.getUserDoc as jest.Mock).mockImplementation(async (id: string) =>
      id === 'blocked_untouched' ? { status: 'BLOCKED' } : { status: 'ACTIVE' },
    );
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([['cooldown_ready', new Date(Date.now() - 365 * 24 * 60 * 60 * 1000 - 1000)]]),
    );
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'cooldown_ready', username: 'returning_user', name: 'Returning', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't_ret', text: 'hi' }] });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Re-engaging after 1 year',
      reply: '@returning_user long time no see!',
      imageQuery: '',
    });

    const result = await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(result.status).toBe('success');
    expect(result.processedUser).toBe('returning_user');
    expect(deps.firestore.updateLastListInteraction).toHaveBeenCalledWith('cooldown_ready');
  });

  it('should respect custom cooldownDays boundary', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_custom' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([['u_custom', new Date(Date.now() - 89 * 24 * 60 * 60 * 1000)]]),
    );

    const skipped = await new RandomEngagementUseCase(deps, { cooldownDays: 90 }).execute();
    expect(skipped.processedUser).toBeUndefined();

    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(
      new Map([['u_custom', new Date(Date.now() - 90 * 24 * 60 * 60 * 1000 - 1000)]]),
    );
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u_custom', username: 'custom_user', name: 'Custom', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't_c', text: 'hi' }] });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Outreach after custom cooldown',
      reply: '@custom_user hey!',
      imageQuery: '',
    });

    const engaged = await new RandomEngagementUseCase(deps, { cooldownDays: 90 }).execute();
    expect(engaged.processedUser).toBe('custom_user');
  });

  it('should prepend username if not included in generated text', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u2' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u2', username: 'target2', name: 'Target2', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({ data: [{ id: 't2', text: 'hi' }] });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Greeting without prefix',
      reply: 'Hello without mention',
      imageQuery: '',
    });

    await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(deps.xApi.tweet).toHaveBeenCalledWith('@target2\nHello without mention', { mediaIds: [] });
  });

  it('should pass attached tweet photos directly as inline multimodal images instead of separate caption calls', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u3' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u3', username: 'media_user', name: 'Media User', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({
      data: [{
        id: 't3',
        text: 'look at this',
        attachments: { mediaKeys: ['media1'] },
      }],
      includes: {
        media: [
          { mediaKey: 'media1', type: 'photo', url: 'http://example.com/photo.jpg' },
          { mediaKey: 'media_older_tweet', type: 'photo', url: 'http://example.com/older.jpg' },
        ],
      },
    });
    (downloadImage as jest.Mock).mockResolvedValue({
      buffer: Buffer.from('fakeimage'),
      mimeType: 'image/jpeg',
    });
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Reacting directly to their attached photo',
      reply: '@media_user cool photo!',
      imageQuery: '',
      imageSummary: 'A photo shared by the user.',
    });

    await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(deps.gemini.analyzeImageCaption).not.toHaveBeenCalled();
    expect(downloadImage).toHaveBeenCalledTimes(1);
    expect(downloadImage).toHaveBeenCalledWith('http://example.com/photo.jpg');
    expect(deps.gemini.generateStructuredReply).toHaveBeenCalledWith(
      expect.objectContaining({
        includeImageQuery: true,
        attachedImages: [
          {
            base64: Buffer.from('fakeimage').toString('base64'),
            mimeType: 'image/jpeg',
          },
        ],
      }),
    );
    const engagementCallArg = (deps.gemini.generateStructuredReply as jest.Mock).mock.calls[0][0] as {
      includeImageSummary?: boolean;
      userInput: string;
    };
    expect(engagementCallArg.includeImageSummary).toBeUndefined();
    expect(engagementCallArg.userInput).toContain('[Target Account Info]');
    expect(deps.xApi.tweet).toHaveBeenCalledWith('@media_user cool photo!', { mediaIds: [] });
  });

  it('prevents duplicate mixed-case @username prefixing and continues when tweet photo download fails', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_case' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u_case', username: 'Coffee_Dev', name: 'Coffee', description: '' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({
      data: [{ id: 't_case', text: 'Great morning!', attachments: { mediaKeys: ['m_fail'] } }],
      includes: { media: [{ mediaKey: 'm_fail', type: 'photo', url: 'http://example.com/fail.jpg' }] },
    });
    (downloadImage as jest.Mock).mockRejectedValueOnce(new Error('Image CDN 503'));
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'en',
      thought: 'Natural mention',
      reply: 'Hey @coffee_dev love the vibe!',
      imageQuery: '',
    });

    const res = await new RandomEngagementUseCase(deps, testConfig).execute();
    expect(res.status).toBe('success');
    expect(deps.xApi.tweet).toHaveBeenCalledWith('Hey @coffee_dev love the vibe!', { mediaIds: [] });
  });

  it('injects dynamic 120-pattern situational anchors and multilingual policy into engagement prompt', async () => {
    (deps.firestore.getListMembersFromCache as jest.Mock).mockResolvedValue([{ id: 'u_anchor' }]);
    (deps.firestore.getAllListInteractions as jest.Mock).mockResolvedValue(new Map());
    (checkAndIncrementRateLimits as jest.Mock).mockResolvedValue({ allowed: true });
    (deps.xApi.getUserProfile as jest.Mock).mockResolvedValue({
      data: { id: 'u_anchor', username: 'coffee_dev', name: 'Coffee Dev', description: 'Code and coffee.' },
    });
    (deps.xApi.getUserTweets as jest.Mock).mockResolvedValue({
      data: [{ id: 't_anchor', text: '深夜のデバッグお疲れさま！' }],
    });
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([...precomputedPersonaPatternEmbeddings[0].vector]);
    (deps.gemini.generateStructuredReply as jest.Mock).mockResolvedValue({
      detectedLanguage: 'ja',
      thought: '労いと親しみを込めて声をかける',
      reply: '@coffee_dev デバッグお疲れ様！',
      imageQuery: '',
    });

    await new RandomEngagementUseCase(deps, testConfig).execute();

    expect(deps.gemini.generateEmbedding).toHaveBeenCalledWith(
      expect.stringContaining('【相手プロフィール】Code and coffee.'),
    );
    const callArg = (deps.gemini.generateStructuredReply as jest.Mock).mock.calls[0][0] as {
      systemInstruction: string;
      promptLang: string;
    };
    expect(callArg.promptLang).toBe('ja');
    expect(callArg.systemInstruction).toContain('【動的Few-Shotペルソナアンカー');
    expect(callArg.systemInstruction).toContain('【多言語判定・出力言語ロック（最優先）】');
  });
});
