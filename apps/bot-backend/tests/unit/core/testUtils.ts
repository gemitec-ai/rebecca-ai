import {
    AppDependencies,
    IFirestoreService,
    IGeminiService,
    IStorageService,
    ITasksService,
    IXApiService,
} from '../../../src/types';
import { rebeccaPersona } from '@rebecca/persona';

export interface MockAppDependencies extends AppDependencies {
    firestore: jest.Mocked<IFirestoreService>;
    gemini: jest.Mocked<IGeminiService>;
    xApi: jest.Mocked<IXApiService>;
    tasks: jest.Mocked<ITasksService>;
    storage: jest.Mocked<IStorageService>;
}

export const createMockDeps = (): MockAppDependencies => {
    const firestore: jest.Mocked<IFirestoreService> = {
            getLastMentionId: jest.fn(),
            setLastMentionId: jest.fn(),
            getUserDoc: jest.fn(),
            updateUserDoc: jest.fn(),
            getExtendedPrompt: jest.fn(),
            getTimelineSummary: jest.fn(),
            findRagMemories: jest.fn(),
            saveRagMemory: jest.fn(),
            saveRawConversationLog: jest.fn(),
            checkAndConsumeRateLimit: jest.fn(),
            hasProcessedMention: jest.fn(),
            markMentionProcessed: jest.fn(),
            appendEpisodicBuffer: jest.fn(),
            updateCoreProfile: jest.fn(),
            getAllUsers: jest.fn(),
            getRecentTimelinePosts: jest.fn().mockResolvedValue([]),
            getTimelinePostByTweetId: jest.fn().mockResolvedValue(null),
            saveTimelineSummary: jest.fn(),
            getRecentConversationLogs: jest.fn(),
            saveExtendedPrompt: jest.fn(),
            hasProcessedFollower: jest.fn(),
            markFollowerProcessed: jest.fn(),
            getFailedFollowers: jest.fn().mockResolvedValue([]),
            updateFollowerListStatus: jest.fn().mockResolvedValue(undefined),
            getProcessedFollowersCount: jest.fn().mockResolvedValue(0),
            updateTotalFollowers: jest.fn().mockResolvedValue(undefined),
            getLastListInteraction: jest.fn(),
            getAllListInteractions: jest.fn().mockResolvedValue(new Map()),
            updateLastListInteraction: jest.fn(),
            getListMembersFromCache: jest.fn().mockResolvedValue([]),
            findImagesByVector: jest.fn().mockResolvedValue([]),
            updateImageLastUsed: jest.fn(),
            saveTimelinePost: jest.fn(),
            getRecentNewsEmbeddings: jest.fn().mockResolvedValue([]),
            getAssetsPendingEmbedding: jest.fn().mockResolvedValue([]),
            updateAssetEmbedding: jest.fn().mockResolvedValue(undefined),
            getActiveCampaign: jest.fn().mockResolvedValue(null),
            getScheduledCampaignDueToday: jest.fn().mockResolvedValue(null),
            getCampaignById: jest.fn().mockResolvedValue(null),
            updateCampaign: jest.fn().mockResolvedValue(undefined),
            getLatestPendingPoll: jest.fn().mockResolvedValue(null),
            updateTimelinePost: jest.fn().mockResolvedValue(undefined),
            getSupportTransactionById: jest.fn().mockResolvedValue(null),
            updateSupportTransaction: jest.fn().mockResolvedValue(undefined),
            createSupportTransaction: jest.fn().mockResolvedValue(true),
            getSupportTransactionBySessionId: jest.fn().mockResolvedValue(null),
            getActiveRewardImage: jest.fn().mockResolvedValue(null),
            getRewardImageById: jest.fn().mockResolvedValue(null),
            incrementRewardImageDistributedCount: jest.fn().mockResolvedValue(undefined),
        getPublicSupporters: jest.fn().mockResolvedValue({
            totalCount: 0,
            page: 1,
            limit: 20,
            totalPages: 0,
            items: [],
        }),
        getImageByHash: jest.fn().mockResolvedValue(null),
        saveImageMetadata: jest.fn().mockResolvedValue(undefined),
    };
    const gemini: jest.Mocked<IGeminiService> = {
        analyzeUserProfile: jest.fn(),
        analyzeImageCaption: jest.fn(),
        generateEmbedding: jest.fn().mockResolvedValue(new Array(768).fill(0.1)),
        generateMultimodalEmbedding: jest.fn().mockResolvedValue(new Array(768).fill(0.1)),
        generateStructuredReply: jest.fn().mockResolvedValue({
            detectedLanguage: 'ja',
            thought: '内省モック',
            reply: 'Mock response',
        }),
        generateDreaming: jest.fn(),
        generateTimelineSummary: jest.fn(),
        generateEvolutionPrompt: jest.fn(),
        auditEvolutionPrompt: jest.fn(),
        generateStructuredNewsPost: jest.fn(),
        generateStructuredPollPost: jest.fn(),
        generateStructuredTimelinePost: jest.fn(),
        generateStructuredTimelinePostWithIllustration: jest.fn(),
        generateStructuredSupportPost: jest.fn(),
    };
    const xApi: jest.Mocked<IXApiService> = {
        getMentions: jest.fn(),
        getUserProfile: jest.fn(),
        getTweetDetails: jest.fn(),
        replyToMention: jest.fn(),
        getFollowers: jest.fn(),
        addListMember: jest.fn(),
        getUserTweets: jest.fn(),
        tweet: jest.fn(),
        uploadMedia: jest.fn(),
        deleteTweet: jest.fn(),
        cachedNumericMyUserId: 'my_id',
    };
    const tasks: jest.Mocked<ITasksService> = {
        enqueueReplyTask: jest.fn(),
        enqueueSupportTask: jest.fn().mockResolvedValue({ name: 'task_support_1' }),
    };
    const storage: jest.Mocked<IStorageService> = {
        downloadImage: jest.fn(),
        uploadImage: jest.fn().mockResolvedValue('gs://bucket/img'),
        generateSignedUrl: jest.fn().mockResolvedValue('https://storage.googleapis.com/signed-url'),
    };
    return {
        persona: rebeccaPersona,
        firestore,
        gemini,
        xApi,
        tasks,
        storage,
    };
};
