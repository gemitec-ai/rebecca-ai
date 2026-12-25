/**
 * apps/bot-backend/src/types/interfaces.ts
 *
 * Backend-only narrow ISP service and repository interface contracts
 * (Interface Segregation & Dependency Inversion Principles).
 * Data model types are imported from @rebecca/types to ensure a single source of truth.
 */

import type {
  FirestoreUser,
  UserCoreProfile,
  ImageDocWithId,
  RawConversationLog,
  ConversationLogEntry,
  XApiMentionResponse,
  XApiTweetDetailsResponse,
  XApiFollowersResponse,
  XApiCreateResponse,
  XApiUser,
  FollowerListStatus,
  ProcessedFollower,
  PostType,
  PollData,
  PollResultStatus,
  TimelinePost,
  CampaignDoc,
  SupportTransactionDoc,
  RewardImageDoc,
  PublicSupporterCreditsResponse,
} from '@rebecca/types';
import type { Language, StructuredPersonaResponse } from '@rebecca/persona';
import type { SupportedDialogueLanguage } from '@rebecca/prompt';
import type { StructuredNewsPostResponse } from '../features/news/types';
import type { StructuredPollPostResponse } from '../features/poll/types';
import type { StructuredSupportPostResponse } from '../features/support/types';

/** Raw image payload attached to the current turn for inline multimodal synthesis. */
export interface BotAttachedImage {
  readonly base64: string;
  readonly mimeType: string;
}

/** Turn-scoped semantic illustration lookup callback backing the ReAct `find_illustration` tool. */
export type BotIllustrationLookup = (sceneQuery: string) => Promise<ReadonlyArray<ImageDocWithId>>;

/** Input contract for multilingual structured reply generation with optional ReAct tools. */
export interface GenerateStructuredReplyOptions {
  readonly systemInstruction: string;
  readonly history: ConversationLogEntry[];
  readonly userInput: string;
  readonly promptLang: Language;
  readonly attachedImages?: readonly BotAttachedImage[];
  /** Optional turn-scoped vector lookup callback enabling the ReAct `find_illustration` tool. */
  readonly findIllustrationCandidates?: BotIllustrationLookup;
  /** Whether to emit an archival `imageSummary` when `attachedImages` is non-empty (defaults to `false`). */
  readonly includeImageSummary?: boolean;
}

/** Validated reply output containing inline detectedLanguage, thought, reply, and optional metadata. */
export interface StructuredBotReplyResponse extends StructuredPersonaResponse {
  readonly detectedLanguage: SupportedDialogueLanguage;
  /** Verified illustration selected strictly from server-provided opaque keys returned by `find_illustration`. */
  readonly matchedIllustration?: ImageDocWithId;
  readonly imageSummary?: string;
}

/** Validated structured timeline post output paired with an optional ReAct-selected illustration. */
export interface StructuredTimelinePostWithIllustrationResponse extends StructuredPersonaResponse {
  /** Verified illustration selected strictly from server-provided opaque keys returned by `find_illustration`. */
  readonly matchedIllustration?: ImageDocWithId;
}

/** Query options for fetching recent timeline posts. */
export interface GetRecentTimelinePostsOptions {
  limit?: number;
  postType?: PostType;
}

/** Parameters for persisting a timeline post record. */
export interface SaveTimelinePostParams {
  text: string;
  thought?: string;
  mediaUrls?: string[];
  assetId?: string;
  /** Objective textual caption describing the attached image. */
  mediaCaption?: string;
  tweetId?: string;
  postType?: PostType;
  newsTitle?: string;
  newsEmbedding?: number[];
  anniversaryTitle?: string;
  poll?: PollData;
  pollResultStatus?: PollResultStatus;
  pollResultTweetId?: string;
}

// ---------------------------------------------------------------------------
// Firestore Repositories (ISP-Segregated)
// ---------------------------------------------------------------------------

/** Manages user profiles, episodic buffers, transactional rate limits, and raw conversation logs. */
export interface IUserAndRateLimitRepository {
  getUserDoc(userId: string): Promise<FirestoreUser | null>;
  updateUserDoc(userId: string, data: Partial<FirestoreUser>): Promise<void>;
  appendEpisodicBuffer(userId: string, log: ConversationLogEntry): Promise<void>;
  updateCoreProfile(
    userId: string,
    profile: UserCoreProfile,
    retainedBuffer?: ConversationLogEntry[],
    lastDreamedAt?: string,
  ): Promise<void>;
  checkAndConsumeRateLimit(
    userId: string,
    dateStr: string,
    monthStr: string,
    minuteStr: string,
    limits: { globalDaily: number; userDaily: number; spamMinute: number },
  ): Promise<{ allowed: boolean; reason?: string }>;
  getAllUsers(): Promise<FirestoreUser[]>;
  saveRawConversationLog(
    userId: string,
    userText: string,
    aiText: string,
    thought?: string,
  ): Promise<void>;
  getRecentConversationLogs(days?: number): Promise<RawConversationLog[]>;
}

/** Manages Layer 1/2 persona system state and timeline post history. */
export interface IPersonaAndTimelineRepository {
  getExtendedPrompt(): Promise<string>;
  saveExtendedPrompt(promptText: string): Promise<void>;
  getTimelineSummary(): Promise<string>;
  saveTimelineSummary(summaryText: string): Promise<void>;
  saveTimelinePost(params: SaveTimelinePostParams): Promise<void>;
  getRecentTimelinePosts(options?: GetRecentTimelinePostsOptions): Promise<TimelinePost[]>;
  getTimelinePostByTweetId(tweetId: string): Promise<(TimelinePost & { id: string }) | null>;
  getLatestPendingPoll(): Promise<(TimelinePost & { id: string }) | null>;
  updateTimelinePost(docId: string, data: Partial<TimelinePost>): Promise<void>;
  getRecentNewsEmbeddings(days?: number): Promise<Array<{ title?: string; embedding: number[] }>>;
}

/** Manages vectorized RAG memories and illustration asset metadata/embeddings. */
export interface IMemoryAndImageAssetsRepository {
  saveRagMemory(userId: string, text: string, embedding: number[]): Promise<void>;
  findRagMemories(userId: string, queryVector: number[], limit?: number): Promise<string[]>;
  saveImageMetadata(hash: string, url: string, description: string, vector: number[]): Promise<void>;
  getImageByHash(hash: string): Promise<ImageDocWithId | null>;
  findImagesByVector(
    queryVector: number[],
    similarityThreshold?: number,
    limit?: number,
  ): Promise<ImageDocWithId[]>;
  updateImageLastUsed(hash: string): Promise<void>;
  getAssetsPendingEmbedding(): Promise<Array<{ id: string; caption: string; url: string }>>;
  updateAssetEmbedding(id: string, embedding: number[]): Promise<void>;
}

/** Manages X mention idempotency, follower onboarding, list interactions, and campaigns. */
export interface ISocialAndCampaignRepository {
  getLastMentionId(): Promise<string | null>;
  setLastMentionId(mentionId: string): Promise<void>;
  hasProcessedMention(tweetId: string): Promise<boolean>;
  markMentionProcessed(tweetId: string): Promise<void>;
  hasProcessedFollower(followerId: string): Promise<boolean>;
  markFollowerProcessed(followerId: string, status?: FollowerListStatus): Promise<void>;
  getFailedFollowers(limit?: number): Promise<ProcessedFollower[]>;
  updateFollowerListStatus(userId: string, status: FollowerListStatus): Promise<void>;
  getProcessedFollowersCount(): Promise<number>;
  updateTotalFollowers(count: number): Promise<void>;
  getLastListInteraction(userId: string): Promise<Date | null>;
  getAllListInteractions(): Promise<Map<string, Date>>;
  updateLastListInteraction(userId: string): Promise<void>;
  getListMembersFromCache(): Promise<Pick<XApiUser, 'id'>[]>;
  getActiveCampaign(): Promise<CampaignDoc | null>;
  getScheduledCampaignDueToday(): Promise<CampaignDoc | null>;
  getCampaignById(campaignId: string): Promise<CampaignDoc | null>;
  updateCampaign(campaignId: string, data: Partial<CampaignDoc>): Promise<void>;
}

/** Manages supporter Stripe transaction idempotency, reward images, and public credits. */
export interface ISupportAndRewardsRepository {
  getSupportTransactionById(transactionId: string): Promise<SupportTransactionDoc | null>;
  updateSupportTransaction(
    transactionId: string,
    data: Partial<SupportTransactionDoc>,
  ): Promise<void>;
  createSupportTransaction(doc: SupportTransactionDoc): Promise<boolean>;
  getSupportTransactionBySessionId(stripeSessionId: string): Promise<SupportTransactionDoc | null>;
  getActiveRewardImage(): Promise<RewardImageDoc | null>;
  getRewardImageById(rewardImageId: string): Promise<RewardImageDoc | null>;
  incrementRewardImageDistributedCount(rewardImageId: string): Promise<void>;
  getPublicSupporters(page?: number, limitCount?: number): Promise<PublicSupporterCreditsResponse>;
}

// ---------------------------------------------------------------------------
// Gemini (LLM) Services (ISP-Segregated)
// ---------------------------------------------------------------------------

/** Narrow Gemini port for text/multimodal vector embeddings and vision image captioning. */
export interface IGeminiEmbeddingService {
  /** Computes a 768-dimensional semantic embedding vector. */
  generateEmbedding(text: string): Promise<number[]>;
  /** Computes a 768-dimensional multimodal embedding vector combining image binary and caption text. */
  generateMultimodalEmbedding(text: string, imageBuffer: Buffer, mimeType: string): Promise<number[]>;
  /** Generates an objective descriptive caption for an image buffer. */
  analyzeImageCaption(imageBuffer: Buffer, mimeType: string, prompt?: string): Promise<string>;
}

/** Narrow Gemini port for background memory consolidation, evolution, profile analysis, and summarization. */
export interface IGeminiMemoryService {
  /** Consolidates episodic memory into the user's Layer 3 core profile. */
  generateDreaming(
    systemPrompt: string,
    episodicBuffer: ConversationLogEntry[],
    coreProfile: UserCoreProfile,
  ): Promise<UserCoreProfile>;
  /** Synthesizes a Layer 1 persona evolution addendum from recent logs. */
  generateEvolutionPrompt(prompt: string): Promise<string>;
  /** Audits a candidate Layer 1 evolution prompt for safety compliance. */
  auditEvolutionPrompt(
    candidatePrompt: string,
    auditInstruction: string,
  ): Promise<{ pass: boolean; reason?: string }>;
  /** Extracts initial user profile attributes from an X profile bio. */
  analyzeUserProfile(prompt: string): Promise<UserCoreProfile>;
  /** Generates a concise natural-language summary of recent timeline posts. */
  generateTimelineSummary(prompt: string | string[], systemInstruction?: string): Promise<string>;
}

/** Narrow Gemini port for structured persona dialogue and proactive timeline post generation. */
export interface IGeminiDialogueService {
  /** Generates a structured reply (`detectedLanguage`, `thought`, `reply`, optional ReAct `find_illustration` & `imageSummary`). */
  generateStructuredReply(options: GenerateStructuredReplyOptions): Promise<StructuredBotReplyResponse>;
  /** Generates a structured news commentary tweet choosing one candidate headline with optional ReAct `find_illustration`. */
  generateStructuredNewsPost(
    systemInstruction: string,
    prompt: string,
    candidateHeadlines: string[],
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredNewsPostResponse>;
  /** Generates a structured poll tweet with 3–4 bounded choices. */
  generateStructuredPollPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPollPostResponse>;
  /** Generates a structured timeline post (`thought` and `reply`). */
  generateStructuredTimelinePost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPersonaResponse>;
  /** Generates a structured timeline post with optional ReAct `find_illustration` selection (`soliloquy`, `anniversary`). */
  generateStructuredTimelinePostWithIllustration(
    systemInstruction: string,
    prompt: string,
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredTimelinePostWithIllustrationResponse>;
  /** Generates a structured supporter appreciation post (`thought` and `replyBody`). */
  generateStructuredSupportPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredSupportPostResponse>;
}

// ---------------------------------------------------------------------------
// X (Twitter) API Service
// ---------------------------------------------------------------------------

/**
 * Handles all communication with the X (Twitter) API v2 and v1.1.
 * Responsible for fetching mentions, posting tweets, uploading media,
 * managing lists, and retrieving user profiles.
 */
export interface IXApiService {
  replyToMention(
    tweetId: string,
    text: string,
    options?: { mediaIds?: string[] },
  ): Promise<XApiCreateResponse>;
  getTweetDetails(tweetId: string): Promise<XApiTweetDetailsResponse>;
  tweet(
    text: string,
    options?: {
      mediaIds?: string[];
      quote_tweet_id?: string;
      poll?: { options: string[]; durationMinutes: number };
    },
  ): Promise<XApiCreateResponse>;
  uploadMedia(buffer: Buffer, mimeType: string): Promise<string | null>;
  getUserProfile(userId: string): Promise<{ data: XApiUser } | null>;
  getMentions(sinceId?: string): Promise<XApiMentionResponse>;
  getFollowers(
    userId: string,
    paginationToken?: string,
    pageSize?: number,
  ): Promise<XApiFollowersResponse>;
  addListMember(listId: string, userId: string): Promise<boolean>;
  getUserTweets(userId: string, maxResults?: number): Promise<XApiMentionResponse>;
  deleteTweet(tweetId: string): Promise<boolean>;
  cachedNumericMyUserId: string | null;
}

// ---------------------------------------------------------------------------
// Cloud Tasks Service
// ---------------------------------------------------------------------------

/**
 * Manages asynchronous task queuing via Google Cloud Tasks.
 * Ensures resilient background processing for reply generation.
 */
export interface ITasksService {
  enqueueReplyTask(payload: Record<string, unknown>, delaySeconds?: number): Promise<unknown>;
  enqueueSupportTask(payload: { transactionId: string }, delaySeconds?: number): Promise<unknown>;
}

// ---------------------------------------------------------------------------
// Cloud Storage Service
// ---------------------------------------------------------------------------

/**
 * Manages object storage operations via Google Cloud Storage.
 * Responsible for downloading and uploading image assets.
 */
export interface IStorageService {
  downloadImage(storagePathOrGsUri: string): Promise<Buffer>;
  uploadImage(hash: string, buffer: Buffer, mimeType: string): Promise<string>;
  generateSignedUrl(storagePathOrGsUri: string, expiresInMinutes?: number): Promise<string>;
}
