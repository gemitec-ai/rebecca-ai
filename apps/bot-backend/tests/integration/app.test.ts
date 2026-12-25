import request from 'supertest';
import config, { type BotRuntimeConfig } from '../../src/config';
import * as xApiModule from '../../src/services/xApi';
import * as tasksModule from '../../src/services/tasks';
import { createApp } from '../../src/index';

interface MockedFirestoreModule {
    __repos: {
        userRepo: Record<string, jest.Mock>;
        timelineRepo: Record<string, jest.Mock>;
        assetRepo: Record<string, jest.Mock>;
        socialRepo: Record<string, jest.Mock>;
        supportRepo: Record<string, jest.Mock>;
    };
}

interface MockedGeminiModule {
    __services: {
        geminiDialogue: Record<string, jest.Mock>;
        geminiMemory: Record<string, jest.Mock>;
        geminiEmbedding: Record<string, jest.Mock>;
    };
}

const { userRepo, timelineRepo, assetRepo, socialRepo, supportRepo } = (
    jest.requireMock('../../src/services/firestore') as MockedFirestoreModule
).__repos;
const { geminiDialogue, geminiMemory, geminiEmbedding } = (
    jest.requireMock('../../src/services/gemini') as MockedGeminiModule
).__services;

/** Flat view over the ISP repository mocks (same `jest.fn` references) so assertions stay concise. */
const firestore = { ...userRepo, ...timelineRepo, ...assetRepo, ...socialRepo, ...supportRepo };
/** Flat view over the ISP Gemini service mocks (same `jest.fn` references). */
const gemini = { ...geminiDialogue, ...geminiMemory, ...geminiEmbedding };
const xApi = xApiModule as any;
const tasks = tasksModule as any;

/**
 * Explicit runtime configuration for the composition root, so integration tests
 * never mutate the process-wide `config` singleton.
 * `workerUrl` is unset to run in secret-only auth mode (Cloud Scheduler OIDC tokens are unavailable locally).
 */
const testRuntimeConfig: BotRuntimeConfig = {
    ...config,
    batchSecret: 'test_secret',
    gcp: { ...config.gcp, workerUrl: undefined },
    xApi: { ...config.xApi, myUserId: 'test_my_user_id', targetListId: 'test_target_list_id' },
};

let app: any;

jest.mock('../../src/services/firestore', () => {
    const userRepo = {
        getUserDoc: jest.fn().mockResolvedValue({ episodicBuffer: [], coreProfile: {} }),
        updateUserDoc: jest.fn().mockResolvedValue(undefined),
        updateCoreProfile: jest.fn().mockResolvedValue(undefined),
        appendEpisodicBuffer: jest.fn().mockResolvedValue(undefined),
        checkAndConsumeRateLimit: jest.fn().mockResolvedValue({ allowed: true }),
        getAllUsers: jest.fn().mockResolvedValue([]),
        getRecentConversationLogs: jest.fn().mockResolvedValue([]),
        saveRawConversationLog: jest.fn().mockResolvedValue(undefined),
    };
    const timelineRepo = {
        getRecentTimelinePosts: jest.fn().mockResolvedValue([]),
        saveExtendedPrompt: jest.fn().mockResolvedValue(undefined),
        saveTimelineSummary: jest.fn().mockResolvedValue(undefined),
        getExtendedPrompt: jest.fn().mockResolvedValue(''),
        getTimelineSummary: jest.fn().mockResolvedValue(''),
        saveTimelinePost: jest.fn().mockResolvedValue(undefined),
        getRecentNewsEmbeddings: jest.fn().mockResolvedValue([]),
        getTimelinePostByTweetId: jest.fn().mockResolvedValue(null),
        getLatestPendingPoll: jest.fn().mockResolvedValue(null),
        updateTimelinePost: jest.fn().mockResolvedValue(undefined),
    };
    const assetRepo = {
        findRagMemories: jest.fn().mockResolvedValue([]),
        saveRagMemory: jest.fn().mockResolvedValue(undefined),
        findImagesByVector: jest.fn().mockResolvedValue([]),
        updateImageLastUsed: jest.fn().mockResolvedValue(undefined),
        getImageByHash: jest.fn().mockResolvedValue(null),
        saveImageMetadata: jest.fn().mockResolvedValue(undefined),
    };
    const socialRepo = {
        hasProcessedFollower: jest.fn().mockResolvedValue(false),
        markFollowerProcessed: jest.fn().mockResolvedValue(undefined),
        getFailedFollowers: jest.fn().mockResolvedValue([]),
        updateFollowerListStatus: jest.fn().mockResolvedValue(undefined),
        getProcessedFollowersCount: jest.fn().mockResolvedValue(0),
        updateTotalFollowers: jest.fn().mockResolvedValue(undefined),
        getLastListInteraction: jest.fn().mockResolvedValue(null),
        getAllListInteractions: jest.fn().mockResolvedValue(new Map()),
        updateLastListInteraction: jest.fn().mockResolvedValue(undefined),
        getListMembersFromCache: jest.fn().mockResolvedValue([]),
        hasProcessedMention: jest.fn().mockResolvedValue(false),
        markMentionProcessed: jest.fn().mockResolvedValue(undefined),
        getLastMentionId: jest.fn().mockResolvedValue(undefined),
        setLastMentionId: jest.fn().mockResolvedValue(undefined),
        getActiveCampaign: jest.fn().mockResolvedValue(null),
        getScheduledCampaignDueToday: jest.fn().mockResolvedValue(null),
        getCampaignById: jest.fn().mockResolvedValue(null),
        updateCampaign: jest.fn().mockResolvedValue(undefined),
    };
    const supportRepo = {
        getSupportTransactionById: jest.fn().mockResolvedValue(null),
        getSupportTransactionBySessionId: jest.fn().mockResolvedValue(null),
        createSupportTransaction: jest.fn().mockResolvedValue(true),
        updateSupportTransaction: jest.fn().mockResolvedValue(undefined),
        getActiveRewardImage: jest.fn().mockResolvedValue(null),
        getRewardImageById: jest.fn().mockResolvedValue(null),
        incrementRewardImageDistributedCount: jest.fn().mockResolvedValue(undefined),
        getPublicSupporters: jest.fn().mockResolvedValue({ credits: [], total: 0, page: 1, limit: 120, totalPages: 1 }),
    };
    const repos = { userRepo, timelineRepo, assetRepo, socialRepo, supportRepo };
    return {
        __repos: repos,
        createFirestoreRepositories: jest.fn(() => ({ ...repos })),
    };
});

jest.mock('../../src/services/gemini', () => {
    const geminiDialogue = {
        generateStructuredReply: jest.fn().mockResolvedValue({
            detectedLanguage: 'ja',
            thought: '内省モック',
            reply: 'Mock AI Reply',
        }),
        generateStructuredNewsPost: jest.fn().mockResolvedValue({
            selectedTitle: 'Test News Headline',
            thought: 'ニュース思考',
            reply: 'Mock News Post',
        }),
        generateStructuredPollPost: jest.fn(),
        generateStructuredSupportPost: jest.fn(),
        generateStructuredTimelinePost: jest.fn().mockResolvedValue({ thought: '独り言思考', reply: 'Mock Soliloquy Post' }),
        generateStructuredTimelinePostWithIllustration: jest.fn().mockResolvedValue({
            thought: '独り言思考',
            reply: 'Mock Soliloquy Post',
        }),
    };
    const geminiMemory = {
        analyzeUserProfile: jest.fn().mockResolvedValue({ attributes: ['test'] }),
        generateEvolutionPrompt: jest.fn().mockResolvedValue('Mock Prompt'),
        auditEvolutionPrompt: jest.fn().mockResolvedValue({ pass: true }),
        generateTimelineSummary: jest.fn().mockResolvedValue('Mock Summary'),
        generateDreaming: jest.fn().mockResolvedValue({}),
    };
    const geminiEmbedding = {
        generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
        generateMultimodalEmbedding: jest.fn().mockResolvedValue([]),
        analyzeImageCaption: jest.fn().mockResolvedValue('Mock image caption'),
    };
    return {
        __services: { geminiDialogue, geminiMemory, geminiEmbedding },
        createGeminiServices: jest.fn(() => ({ geminiDialogue, geminiMemory, geminiEmbedding })),
    };
});

jest.mock('../../src/services/xApi', () => {
    const mock = {
        replyToMention: jest.fn().mockResolvedValue({ data: { id: 'mock_reply_id' } }),
        getMentions: jest.fn().mockResolvedValue({ data: [], meta: { resultCount: 0 } }),
        getFollowers: jest.fn().mockResolvedValue({ data: [] }),
        addListMember: jest.fn().mockResolvedValue(true),
        getTweetDetails: jest.fn().mockResolvedValue({ data: { text: '' }, includes: { media: [] } }),
        tweet: jest.fn().mockResolvedValue({ data: { id: 'mock_tweet_id' } }),
        getUserProfile: jest.fn().mockResolvedValue({ data: { id: 'target_1', username: 'target_user', name: 'Target', description: 'bio' } }),
        getUserTweets: jest.fn().mockResolvedValue({ data: [{ id: 'tweet_123', text: 'today was fun' }] }),
        deleteTweet: jest.fn().mockResolvedValue(true),
        cachedNumericMyUserId: null,
    };
    return {
        ...mock,
        XApiService: jest.fn().mockImplementation(() => mock),
    };
});

jest.mock('../../src/services/tasks', () => {
    const mock = {
        enqueueReplyTask: jest.fn().mockResolvedValue({ name: 'mock_task' }),
        enqueueSupportTask: jest.fn().mockResolvedValue({ name: 'mock_support_task' }),
    };
    return {
        ...mock,
        CloudTasksService: jest.fn().mockImplementation(() => mock),
    };
});

const mockGetNews = jest.fn().mockResolvedValue([
    { title: 'Test News Headline', summary: 'Test News Summary', category: '最新テクノロジー・IT' },
]);

jest.mock('../../src/features/news/providers/geminiSearch', () => ({
    GeminiSearchNewsProvider: jest.fn().mockImplementation(() => ({
        getNews: (...args: any[]) => mockGetNews(...args),
    })),
}));

describe('Integration Tests', () => {
    beforeAll(() => {
        app = createApp(undefined, testRuntimeConfig);
    });

    beforeEach(() => {
        jest.clearAllMocks();
        (firestore.checkAndConsumeRateLimit as jest.Mock).mockResolvedValue({ allowed: true });
    });

    describe('GET /batch/mentions', () => {

        it('should fetch mentions and enqueue tasks', async () => {
            (xApi.getMentions as jest.Mock).mockResolvedValueOnce({
                data: [
                    { id: '12345', text: '@rebecca_ai Hello', authorId: 'user_1' }
                ],
                meta: { resultCount: 1 }
            });

            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(xApi.getMentions).toHaveBeenCalled();
            expect(tasks.enqueueReplyTask).toHaveBeenCalledWith(
                { tweetId: '12345', text: '@rebecca_ai Hello', authorId: 'user_1', mediaUrls: [] },
                expect.any(Number)
            );
        });

        it('should fetch mentions with attachments and enqueue tasks with mapped mediaUrls', async () => {
            (xApi.getMentions as jest.Mock).mockResolvedValueOnce({
                data: [
                    {
                        id: '12346',
                        text: '@rebecca_ai Check this picture',
                        authorId: 'user_2',
                        attachments: { mediaKeys: ['media_pic_1'] }
                    }
                ],
                includes: {
                    media: [
                        { mediaKey: 'media_pic_1', type: 'photo', url: 'https://example.com/pic1.jpg' }
                    ]
                },
                meta: { resultCount: 1 }
            });

            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(tasks.enqueueReplyTask).toHaveBeenCalledWith(
                {
                    tweetId: '12346',
                    text: '@rebecca_ai Check this picture',
                    authorId: 'user_2',
                    mediaUrls: ['https://example.com/pic1.jpg']
                },
                expect.any(Number)
            );
        });

        it('should handle no mentions gracefully', async () => {
            (xApi.getMentions as jest.Mock).mockResolvedValueOnce({
                data: [],
                meta: { resultCount: 0 }
            });
            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(response.status).toBe(200);
            expect(response.body.count).toBe(0);
        });

        it('should skip mention with no authorId', async () => {
            (xApi.getMentions as jest.Mock).mockResolvedValueOnce({
                data: [{ id: '123', text: 'hi' }], // no authorId
                meta: { resultCount: 1 }
            });
            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(response.status).toBe(200);
        });

        it('should extract inReplyToTweetId from referencedTweets and include in enqueueReplyTask payload', async () => {
            (xApi.getMentions as jest.Mock).mockResolvedValueOnce({
                data: [
                    {
                        id: 'mention_99',
                        text: '@rebecca_ai Great post!',
                        authorId: 'user_99',
                        referencedTweets: [
                            { type: 'replied_to', id: 'root_post_88' }
                        ]
                    }
                ],
                meta: { resultCount: 1 }
            });

            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(response.status).toBe(200);
            expect(tasks.enqueueReplyTask).toHaveBeenCalledWith(
                {
                    tweetId: 'mention_99',
                    text: '@rebecca_ai Great post!',
                    authorId: 'user_99',
                    mediaUrls: [],
                    inReplyToTweetId: 'root_post_88',
                },
                expect.any(Number)
            );
        });

        it('should return 403 with detail when X API rejects getMentions with spend cap reached', async () => {
            const forbiddenErr = Object.assign(new Error('HTTP 403: Forbidden'), {
                status: 403,
                data: { detail: 'Your monthly spend cap has been reached.' },
            });
            (xApi.getMentions as jest.Mock).mockRejectedValueOnce(forbiddenErr);

            const response = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(response.status).toBe(403);
            expect(response.body).toEqual({
                error: 'Your monthly spend cap has been reached.',
            });
        });

        it('should preserve upstream 503 status code and return 500 for unclassified errors', async () => {
            const unavailableErr = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
            (xApi.getMentions as jest.Mock).mockRejectedValueOnce(unavailableErr);

            const res503 = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(res503.status).toBe(503);
            expect(res503.body).toEqual({ error: 'Service Unavailable' });

            (xApi.getMentions as jest.Mock).mockRejectedValueOnce(new Error('Database failure'));
            const res500 = await request(app).get('/batch/mentions').set('x-batch-secret', 'test_secret');
            expect(res500.status).toBe(500);
            expect(res500.body).toEqual({ error: 'Internal Server Error' });
        });
    });

    describe('POST /worker/reply', () => {
        it('should process reply task successfully', async () => {
            const payload = {
                tweetId: '12345',
                text: '@rebecca_ai Hello',
                authorId: 'user_1'
            };

            const response = await request(app)
                .post('/worker/reply')
                .set('x-worker-secret', 'test_secret')
                .send(payload);
            
            expect(response.status).toBe(200);
            
            // Check if rate limits were checked
            expect(firestore.checkAndConsumeRateLimit).toHaveBeenCalled();
            // Check if user was fetched
            expect(firestore.getUserDoc).toHaveBeenCalledWith('user_1');
            // Check if reply was generated
            expect(gemini.generateStructuredReply).toHaveBeenCalled();
            // Check if reply was posted
            expect(xApi.replyToMention).toHaveBeenCalledWith('12345', 'Mock AI Reply');
            // Check if memory was appended
            expect(firestore.appendEpisodicBuffer).toHaveBeenCalledTimes(2); // user and model
        });

        it('should process english reply task successfully', async () => {
            const payload = {
                tweetId: '12345',
                text: '@rebecca_ai Hello',
                authorId: 'user_1'
            };
            const response = await request(app)
                .post('/worker/reply')
                .set('x-worker-secret', 'test_secret')
                .send(payload);
            
            expect(response.status).toBe(200);
            
            // Check if reply was generated
            expect(gemini.generateStructuredReply).toHaveBeenCalled();
            
            const generateStructuredReplyCalls = (gemini.generateStructuredReply as jest.Mock).mock.calls;
            const lastCallArg = generateStructuredReplyCalls[generateStructuredReplyCalls.length - 1][0];
            expect(lastCallArg.promptLang).toBe('en');
            expect(lastCallArg.systemInstruction).toContain('developed by Gemitec.'); // BASE_SYSTEM_PROMPT_EN starts or contains this

            // Check if reply was posted
            expect(xApi.replyToMention).toHaveBeenCalledWith('12345', 'Mock AI Reply');
        });

        it('should skip if mention already processed', async () => {
            (firestore.hasProcessedMention as jest.Mock).mockResolvedValueOnce(true);
            const payload = { tweetId: 'dup', text: 'hello', authorId: 'user_1' };
            const response = await request(app).post('/worker/reply').set('x-worker-secret', 'test_secret').send(payload);
            expect(response.status).toBe(200);
            expect(gemini.generateStructuredReply).not.toHaveBeenCalled();
        });

        it('should process reply task with image attachment without calling getTweetDetails', async () => {
            const originalFetch = global.fetch;
            global.fetch = jest.fn().mockResolvedValueOnce({
                ok: true,
                arrayBuffer: jest.fn().mockResolvedValueOnce(new ArrayBuffer(8)),
                headers: { get: jest.fn().mockReturnValue('image/jpeg') }
            }) as any;

            const payload = {
                tweetId: 'with_image',
                text: 'hello image',
                authorId: 'user_1',
                mediaUrls: ['https://pbs.twimg.com/media/image.jpg']
            };
            const response = await request(app).post('/worker/reply').set('x-worker-secret', 'test_secret').send(payload);
            
            global.fetch = originalFetch; // Restore fetch
            expect(response.status).toBe(200);
            expect(xApi.getTweetDetails).not.toHaveBeenCalled();
            expect(gemini.generateStructuredReply).toHaveBeenCalled();
        });

        it('should handle errors when analyzing user profile gracefully', async () => {
            (firestore.getUserDoc as jest.Mock).mockResolvedValueOnce(null);
            (xApi.getUserProfile as jest.Mock).mockResolvedValueOnce({ data: { description: 'bio' } });
            (gemini.analyzeUserProfile as jest.Mock).mockRejectedValueOnce(new Error('Analysis failed'));

            const payload = { tweetId: 'err_profile', text: 'hello', authorId: 'user_1' };
            const response = await request(app).post('/worker/reply').set('x-worker-secret', 'test_secret').send(payload);
            
            expect(response.status).toBe(200);
            expect(gemini.generateStructuredReply).toHaveBeenCalled(); // Should continue processing
        });

        it('should block unauthorized access to worker', async () => {
            const response = await request(app).post('/worker/reply').send({});
            expect(response.status).toBe(401);
        });

        it('should initialize new user profile on first interaction', async () => {
            (firestore.getUserDoc as jest.Mock).mockResolvedValueOnce(null);
            (xApi.getUserProfile as jest.Mock).mockResolvedValueOnce({ data: { description: 'bio' } });
            (gemini.analyzeUserProfile as jest.Mock).mockResolvedValueOnce({ attributes: ['test'] });

            const payload = { tweetId: 'new', text: 'hello', authorId: 'new_user' };
            const response = await request(app)
                .post('/worker/reply')
                .set('x-worker-secret', 'test_secret')
                .send(payload);
            
            expect(response.status).toBe(200);
            expect(firestore.getUserDoc).toHaveBeenCalledWith('new_user');
            expect(gemini.analyzeUserProfile).toHaveBeenCalledWith(expect.stringContaining('bio'));
        });

        it('should block if rate limit is exceeded', async () => {
            (firestore.checkAndConsumeRateLimit as jest.Mock).mockResolvedValueOnce({ allowed: false, reason: 'global_daily' });
            const payload = {
                tweetId: '12345',
                text: '@rebecca_ai Hello',
                authorId: 'user_1'
            };
            
            const response = await request(app)
                .post('/worker/reply')
                .set('x-worker-secret', 'test_secret')
                .send(payload);
            
            expect(response.status).toBe(200); // Worker still acks
            expect(xApi.replyToMention).not.toHaveBeenCalled(); // Should not reply
        });
    });

    describe('GET /batch/self-reflection', () => {
        it('should process self-reflection successfully', async () => {
            (firestore.getRecentTimelinePosts as jest.Mock).mockResolvedValueOnce([{ text: 'post 1' }, { text: 'post 2' }]);
            (gemini.generateTimelineSummary as jest.Mock).mockResolvedValueOnce('New Timeline Summary');

            const response = await request(app).get('/batch/self-reflection').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(200);
            expect(firestore.getRecentTimelinePosts).toHaveBeenCalled();
            expect(gemini.generateTimelineSummary).toHaveBeenCalled();
            expect(firestore.saveTimelineSummary).toHaveBeenCalledWith('New Timeline Summary');
        });
    });

    describe('GET /batch/dreaming', () => {
        it('should process dreaming successfully', async () => {
            (firestore.getAllUsers as jest.Mock).mockResolvedValueOnce([{ id: 'user1', episodicBuffer: ['test memory'], coreProfile: {} }]);
            (gemini.generateDreaming as jest.Mock).mockResolvedValueOnce({ preferences: ['test'] });
            
            const response = await request(app).get('/batch/dreaming').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(firestore.getAllUsers).toHaveBeenCalled();
            expect(gemini.generateDreaming).toHaveBeenCalled();
            expect(firestore.updateCoreProfile).toHaveBeenCalled();
        });
    });

    describe('GET /batch/evolution', () => {
        it('should process evolution successfully when audit passes', async () => {
            (firestore.getRecentConversationLogs as jest.Mock).mockResolvedValueOnce([{ userText: 'hello', aiText: 'hi' }]);
            (gemini.generateEvolutionPrompt as jest.Mock).mockResolvedValueOnce('New Prompt');
            (gemini.auditEvolutionPrompt as jest.Mock).mockResolvedValueOnce({ pass: true });
            
            const response = await request(app).get('/batch/evolution').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(firestore.getRecentConversationLogs).toHaveBeenCalled();
            expect(gemini.generateEvolutionPrompt).toHaveBeenCalled();
            expect(gemini.auditEvolutionPrompt).toHaveBeenCalled();
            expect(firestore.saveExtendedPrompt).toHaveBeenCalledWith('New Prompt');
        });
    });

    describe('GET /batch/news-post', () => {
        it('should process news-post successfully', async () => {
            (gemini.generateStructuredNewsPost as jest.Mock).mockResolvedValueOnce({
                selectedTitle: 'Test News Headline',
                thought: 'ニュース思考',
                reply: 'Mock News Post',
            });
            (xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'mock_tweet_id' } });
            
            const response = await request(app).get('/batch/news-post').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(gemini.generateStructuredNewsPost).toHaveBeenCalled();
            expect(xApi.tweet).toHaveBeenCalledWith(expect.stringContaining('Mock News Post'), expect.any(Object));
        }, 15000);

        it('should execute alternate soliloquy post and return 200 when news is skipped (no headlines)', async () => {
            mockGetNews.mockResolvedValueOnce([]);
            (gemini.generateStructuredTimelinePostWithIllustration as jest.Mock).mockResolvedValueOnce({
                thought: 'ニュースないから独り言',
                reply: 'Mock Soliloquy Alternate Post',
            });
            (xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'mock_tweet_id' } });

            const response = await request(app).get('/batch/news-post').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(200);
            expect(gemini.generateStructuredTimelinePostWithIllustration).toHaveBeenCalled();
            expect(xApi.tweet).toHaveBeenCalledWith(expect.stringContaining('Mock Soliloquy Alternate Post'), expect.any(Object));
        }, 15000);

        it('should return 500 Internal Server Error when news provider throws an error', async () => {
            mockGetNews.mockRejectedValueOnce(new Error('Downstream API failure'));

            const response = await request(app).get('/batch/news-post').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(500);
            expect(response.body).toEqual({
                error: 'Internal Server Error',
            });
            expect(gemini.generateStructuredTimelinePostWithIllustration).not.toHaveBeenCalled();
        }, 15000);
    });

    describe('GET /batch/soliloquy-post', () => {
        it('should process soliloquy-post successfully', async () => {
            (gemini.generateStructuredTimelinePostWithIllustration as jest.Mock).mockResolvedValueOnce({
                thought: '独り言思考',
                reply: 'Mock Soliloquy Post',
            });
            (xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'mock_tweet_soliloquy' } });

            const response = await request(app).get('/batch/soliloquy-post').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(200);
            expect(gemini.generateStructuredTimelinePostWithIllustration).toHaveBeenCalled();
            expect(xApi.tweet).toHaveBeenCalledWith(expect.stringContaining('Mock Soliloquy Post'), expect.any(Object));
        }, 15000);

        it('should return 500 Internal Server Error when soliloquy generation fails', async () => {
            (gemini.generateStructuredTimelinePostWithIllustration as jest.Mock).mockRejectedValueOnce(
                new Error('Gemini API returned empty structured response or content was filtered'),
            );

            const response = await request(app).get('/batch/soliloquy-post').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(500);
            expect(response.body).toEqual({
                error: 'Internal Server Error',
            });
            expect(xApi.tweet).not.toHaveBeenCalled();
        }, 15000);
    });

    describe('GET /batch/stealth-onboarding', () => {
        it('should process stealth onboarding successfully', async () => {
            (xApi.getFollowers as jest.Mock).mockResolvedValueOnce({ data: [{ id: 'follower_1', username: 'test', description: 'bio' }] });
            (firestore.hasProcessedFollower as jest.Mock).mockResolvedValueOnce(false);
            
            const response = await request(app).get('/batch/stealth-onboarding').set('x-batch-secret', 'test_secret');
            
            expect(response.status).toBe(200);
            expect(xApi.getFollowers).toHaveBeenCalled();
            expect(xApi.addListMember).toHaveBeenCalledWith(expect.any(String), 'follower_1');
            expect(firestore.markFollowerProcessed).toHaveBeenCalledWith('follower_1', 'ADDED');
        });
    });

    describe('GET /batch/random-engagement', () => {
        it('should process random engagement successfully', async () => {
            (firestore.getListMembersFromCache as jest.Mock).mockResolvedValueOnce([{ id: 'target_1' }]);
            (gemini.generateStructuredReply as jest.Mock).mockResolvedValueOnce({
                detectedLanguage: 'en',
                thought: '内省モック',
                reply: 'Mock Engagement Reply',
            });

            const response = await request(app).get('/batch/random-engagement').set('x-batch-secret', 'test_secret');

            expect(response.status).toBe(200);
            expect(firestore.getListMembersFromCache).toHaveBeenCalled();
            expect(xApi.tweet).toHaveBeenCalledWith(
                expect.stringContaining('Mock Engagement Reply'),
                { mediaIds: [] },
            );
            expect(firestore.saveTimelinePost).toHaveBeenCalledWith(
                expect.objectContaining({ postType: 'random_engagement' }),
            );
        });
    });

    describe('Batch & Worker Security Gate (Unauthenticated Access Must Be Blocked)', () => {
        const batchEndpoints = [
            { method: 'get', path: '/batch/mentions' },
            { method: 'get', path: '/batch/self-reflection' },
            { method: 'get', path: '/batch/dreaming' },
            { method: 'get', path: '/batch/evolution' },
            { method: 'get', path: '/batch/news-post' },
            { method: 'get', path: '/batch/anniversary-post' },
            { method: 'get', path: '/batch/stealth-onboarding' },
            { method: 'get', path: '/batch/random-engagement' },
        ];

        batchEndpoints.forEach(({ method, path }) => {
            it(`should reject unauthenticated request to ${method.toUpperCase()} ${path} with 401 Unauthorized`, async () => {
                const response = await (request(app) as any)[method](path);
                expect(response.status).toBe(401);
                expect(response.body).toEqual({ error: 'Unauthorized' });
            });

            it(`should reject request to ${method.toUpperCase()} ${path} with invalid token with 401 Unauthorized`, async () => {
                const response = await (request(app) as any)[method](path).set('Authorization', 'Bearer wrong_token');
                expect(response.status).toBe(401);
                expect(response.body).toEqual({ error: 'Unauthorized' });
            });
        });

        it('should reject unauthenticated request to POST /worker/reply with 401 Unauthorized', async () => {
            const response = await request(app).post('/worker/reply').send({ tweetId: '1' });
            expect(response.status).toBe(401);
            expect(response.body).toEqual({ error: 'Unauthorized' });
        });
    });

    describe('Public Support API Endpoints', () => {
        it('should return 200 OK and plans with dynamic Stripe payment links from GET /api/v1/support/plans', async () => {
            const response = await request(app).get('/api/v1/support/plans');
            expect(response.status).toBe(200);
            expect(response.body.plans).toBeInstanceOf(Array);
            expect(response.body.plans).toHaveLength(3);
            expect(response.body.plans[0].tier).toBe('bronze');
            expect(response.body.plans[0].paymentUrl).toBeDefined();
            expect(response.body.plans[1].tier).toBe('silver');
            expect(response.body.plans[2].tier).toBe('gold');
        });
    });
});
