import type {
  AppDependencies,
  IGeminiDialogueService,
  IGeminiEmbeddingService,
  IGeminiMemoryService,
  IMemoryAndImageAssetsRepository,
  IPersonaAndTimelineRepository,
  ISocialAndCampaignRepository,
  IStorageService,
  ISupportAndRewardsRepository,
  ITasksService,
  IUserAndRateLimitRepository,
  IXApiService,
} from '../../../src/types';
import { rebeccaPersona } from '@rebecca/persona';

export interface MockAppDependencies extends AppDependencies {
  userRepo: jest.Mocked<IUserAndRateLimitRepository>;
  timelineRepo: jest.Mocked<IPersonaAndTimelineRepository>;
  assetRepo: jest.Mocked<IMemoryAndImageAssetsRepository>;
  socialRepo: jest.Mocked<ISocialAndCampaignRepository>;
  supportRepo: jest.Mocked<ISupportAndRewardsRepository>;
  geminiDialogue: jest.Mocked<IGeminiDialogueService>;
  geminiMemory: jest.Mocked<IGeminiMemoryService>;
  geminiEmbedding: jest.Mocked<IGeminiEmbeddingService>;
  xApi: jest.Mocked<IXApiService>;
  tasks: jest.Mocked<ITasksService>;
  storage: jest.Mocked<IStorageService>;
}

/** Shared default rate-limit config fixture for unit tests. */
export const DEFAULT_TEST_RATE_LIMITS = {
  timezone: 'Asia/Tokyo',
  globalDailyLimit: 500,
  userDailyLimit: 5,
  spamMinuteLimit: 3,
};

/** Instantiates a fully typed ISP-segregated mock dependency container. */
export const createMockDeps = (): MockAppDependencies => {
  const userRepo: jest.Mocked<IUserAndRateLimitRepository> = {
    getUserDoc: jest.fn(),
    updateUserDoc: jest.fn(),
    appendEpisodicBuffer: jest.fn(),
    updateCoreProfile: jest.fn(),
    checkAndConsumeRateLimit: jest.fn(),
    getAllUsers: jest.fn(),
    saveRawConversationLog: jest.fn(),
    getRecentConversationLogs: jest.fn(),
  };
  const timelineRepo: jest.Mocked<IPersonaAndTimelineRepository> = {
    getExtendedPrompt: jest.fn(),
    saveExtendedPrompt: jest.fn(),
    getTimelineSummary: jest.fn(),
    saveTimelineSummary: jest.fn(),
    saveTimelinePost: jest.fn(),
    getRecentTimelinePosts: jest.fn().mockResolvedValue([]),
    getTimelinePostByTweetId: jest.fn().mockResolvedValue(null),
    getLatestPendingPoll: jest.fn().mockResolvedValue(null),
    updateTimelinePost: jest.fn().mockResolvedValue(undefined),
    getRecentNewsEmbeddings: jest.fn().mockResolvedValue([]),
  };
  const assetRepo: jest.Mocked<IMemoryAndImageAssetsRepository> = {
    saveRagMemory: jest.fn(),
    findRagMemories: jest.fn(),
    saveImageMetadata: jest.fn().mockResolvedValue(undefined),
    getImageByHash: jest.fn().mockResolvedValue(null),
    findImagesByVector: jest.fn().mockResolvedValue([]),
    updateImageLastUsed: jest.fn(),
    getAssetsPendingEmbedding: jest.fn().mockResolvedValue([]),
    updateAssetEmbedding: jest.fn().mockResolvedValue(undefined),
  };
  const socialRepo: jest.Mocked<ISocialAndCampaignRepository> = {
    getLastMentionId: jest.fn(),
    setLastMentionId: jest.fn(),
    hasProcessedMention: jest.fn(),
    markMentionProcessed: jest.fn(),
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
    getActiveCampaign: jest.fn().mockResolvedValue(null),
    getScheduledCampaignDueToday: jest.fn().mockResolvedValue(null),
    getCampaignById: jest.fn().mockResolvedValue(null),
    updateCampaign: jest.fn().mockResolvedValue(undefined),
  };
  const supportRepo: jest.Mocked<ISupportAndRewardsRepository> = {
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
  };
  const geminiDialogue: jest.Mocked<IGeminiDialogueService> = {
    generateStructuredReply: jest.fn().mockResolvedValue({
      detectedLanguage: 'ja',
      thought: '内省モック',
      reply: 'Mock response',
    }),
    generateStructuredNewsPost: jest.fn(),
    generateStructuredPollPost: jest.fn(),
    generateStructuredTimelinePost: jest.fn(),
    generateStructuredTimelinePostWithIllustration: jest.fn(),
    generateStructuredSupportPost: jest.fn(),
  };
  const geminiMemory: jest.Mocked<IGeminiMemoryService> = {
    generateDreaming: jest.fn(),
    generateEvolutionPrompt: jest.fn(),
    auditEvolutionPrompt: jest.fn(),
    analyzeUserProfile: jest.fn(),
    generateTimelineSummary: jest.fn(),
  };
  const geminiEmbedding: jest.Mocked<IGeminiEmbeddingService> = {
    generateEmbedding: jest.fn().mockResolvedValue(new Array(768).fill(0.1)),
    generateMultimodalEmbedding: jest.fn().mockResolvedValue(new Array(768).fill(0.1)),
    analyzeImageCaption: jest.fn(),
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
    userRepo,
    timelineRepo,
    assetRepo,
    socialRepo,
    supportRepo,
    geminiDialogue,
    geminiMemory,
    geminiEmbedding,
    xApi,
    tasks,
    storage,
  };
};
