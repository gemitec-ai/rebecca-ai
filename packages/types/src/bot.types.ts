/**
 * @fileoverview Core Bot, memory, timeline, social graph, X API, and campaign domain models.
 * Firestore-agnostic: all dates/timestamps are represented as ISO 8601 strings.
 */

// ---------------------------------------------------------------------------
// Core User Models
// ---------------------------------------------------------------------------

/** Represents the evolving core profile of a user, derived via Dreaming. */
export interface UserCoreProfile {
  [key: string]: unknown;
}

/** Represents a single turn in a conversation log. */
export interface ConversationLogEntry {
  role: 'user' | 'model';
  content: string;
  /** Inner thought of the persona during reply generation */
  thought?: string;
  /** Optional archival caption of an illustration displayed alongside a model turn */
  displayedIllustrationCaption?: string;
  /** Optional originating `USER` message ID linking episodic entries for deterministic deletion scrubbing */
  sourceMessageId?: string;
  /** ISO 8601 datetime string */
  timestamp?: string;
}

/** Defines the lifecycle states for a user account within the system. */
export enum UserStatus {
  ACTIVE = 'ACTIVE',
  BLOCKED = 'BLOCKED',
  MUTED = 'MUTED',
}

/** Represents the delivery and processing status of a timeline post. */
export enum PostStatus {
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
  PENDING = 'PENDING',
}

/** Represents the processing state of an uploaded or generated media asset. */
export enum AssetStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

/**
 * Represents a user document as stored in Firestore.
 * The `id` field mirrors the Firestore document ID and is populated on read.
 */
export interface FirestoreUser {
  id?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  coreProfile: UserCoreProfile;
  working_memory?: ConversationLogEntry[];
  episodicBuffer: ConversationLogEntry[];
  /** ISO 8601 date string (YYYY-MM-DD) */
  lastReplyDate?: string;
  dailyReplyCount?: number;
  status?: UserStatus;
  firstSeen?: string;
  lastSeen?: string;
  /** ISO 8601 datetime of the last completed dreaming memory consolidation */
  lastDreamedAt?: string;
}

// ---------------------------------------------------------------------------
// Memory & Storage Models
// ---------------------------------------------------------------------------

/** Represents a memory entry used in Retrieval-Augmented Generation (RAG). */
export interface RagMemory {
  userId: string;
  text: string;
  embedding: number[];
  /** ISO 8601 datetime string */
  timestamp: string;
}

/**
 * Represents a raw conversation log between a user and the AI.
 * `expireAt` is serialized as an ISO string to remain Firestore-agnostic.
 */
export interface RawConversationLog {
  userId: string;
  userText: string;
  aiText: string;
  /** Inner thought of the persona during response generation */
  thought?: string;
  /** ISO 8601 datetime string */
  timestamp: string;
  /** ISO 8601 datetime string (TTL expiry) */
  expireAt: string;
}

/** Canonical post types supported on the timeline. */
export type PostType = 'soliloquy' | 'news' | 'anniversary' | 'random_engagement' | 'campaign' | 'poll' | 'poll_result' | 'support';

/** Canonical voting status of an X poll as returned by X API v2. */
export type PollVotingStatus = 'open' | 'closed';

/** Lifecycle status of the follow-up poll result reaction post. */
export type PollResultStatus = 'pending' | 'posted' | 'skipped';

/** Represents a single choice within an X poll. */
export interface PollOption {
  position: number;
  label: string;
  votes: number;
}

/** Represents poll metadata attached to a timeline post. */
export interface PollData {
  id?: string;
  options: PollOption[];
  durationMinutes: number;
  endDatetime?: string;
  votingStatus?: PollVotingStatus;
}

/**
 * Represents a post on the AI's timeline.
 * `expireAt` is serialized as an ISO string to remain Firestore-agnostic.
 */
export interface TimelinePost {
  text: string;
  /** Inner thought of the persona during post generation */
  thought?: string;
  /** ISO 8601 datetime string */
  timestamp: string;
  /** ISO 8601 datetime string (TTL expiry) */
  expireAt: string;
  status?: PostStatus;
  impressions?: number;
  likes?: number;
  reposts?: number;
  replies?: number;
  mediaUrls?: string[];
  tweetId?: string;
  assetId?: string;
  /**
   * Objective visual caption describing the attached image.
   * Cached to provide conversational visual context during subsequent user replies without redundant vision API calls.
   */
  mediaCaption?: string;
  authorId?: string;
  authorName?: string;
  authorHandle?: string;
  authorAvatarUrl?: string;
  postType?: PostType;
  newsTitle?: string;
  newsEmbedding?: number[];
  anniversaryTitle?: string;
  poll?: PollData;
  pollResultStatus?: PollResultStatus;
  pollResultTweetId?: string;
}

/** Rate-limit tracking document for a user within a time window. */
export interface RateLimitDoc {
  count: number;
}

// ---------------------------------------------------------------------------
// Configuration / Persona Models
// ---------------------------------------------------------------------------

/** Represents the AI persona configuration stored in Firestore. */
export interface PersonaDoc {
  extended_prompt?: string;
  /** ISO 8601 datetime string */
  updatedAt?: string;
  timeline_summary?: string;
  /** ISO 8601 datetime string */
  timelineSummaryUpdatedAt?: string;
}

/** Represents the persisted state of the X API integration. */
export interface XApiStateDoc {
  last_mention_id?: string | null;
  /** ISO 8601 datetime string */
  updatedAt?: string;
}

// ---------------------------------------------------------------------------
// Image / Asset Models
// ---------------------------------------------------------------------------

/**
 * Represents an image document with its AI-generated caption and vector embedding.
 * `lastUsedAt` is serialized as an ISO string or null to remain Firestore-agnostic.
 */
export interface ImageDoc {
  url: string;
  filename?: string;
  caption: string;
  embedding: number[];
  /** ISO 8601 datetime string, or null if never used */
  lastUsedAt: string | null;
  useCount: number;
  status?: AssetStatus;
  createdAt?: string;
}


/** Extends `ImageDoc` with the Firestore document ID. */
export interface ImageDocWithId extends ImageDoc {
  id: string;
}

// ---------------------------------------------------------------------------
// Social Graph Models
// ---------------------------------------------------------------------------

/** Membership status of a follower in the curated X List (SKIPPED when list curation is disabled). */
export type FollowerListStatus = 'ADDED' | 'FAILED' | 'REJECTED' | 'SKIPPED';

/** Tracks a follower that has been processed by the onboarding pipeline. */
export interface ProcessedFollower {
  userId: string;
  /** ISO 8601 datetime string */
  timestamp: string;
  /** Membership status in the curated list */
  listStatus: FollowerListStatus;
}

/**
 * Tracks the last interaction with a list member.
 * `lastInteractionAt` is serialized as an ISO string to remain Firestore-agnostic.
 */
export interface ListInteraction {
  userId: string;
  /** ISO 8601 datetime string */
  lastInteractionAt: string;
}

// ---------------------------------------------------------------------------
// X (Twitter) API Models
// ---------------------------------------------------------------------------

/** Represents a media attachment on an X tweet. */
export interface XApiMedia {
  mediaKey?: string;
  type: string;
  url?: string;
  previewImageUrl?: string;
}

/** Represents a tweet object returned from the X API v2. */
export interface XApiTweet {
  id: string;
  text: string;
  authorId?: string;
  /** ISO 8601 datetime string */
  createdAt?: string;
  inReplyToUserId?: string;
  referencedTweets?: Array<{ type: string; id: string }>;
  conversationId?: string;
  attachments?: { mediaKeys?: string[]; pollIds?: string[] };
}

/** Represents a user object returned from the X API v2. */
export interface XApiUser {
  id: string;
  name: string;
  username: string;
  description?: string;
}

// ---------------------------------------------------------------------------
// X API Response Envelope Types
// ---------------------------------------------------------------------------

/** Response envelope for mention/timeline tweet list endpoints. */
export interface XApiMentionResponse {
  data?: XApiTweet[];
  includes?: {
    media?: XApiMedia[];
  };
  meta?: {
    resultCount: number;
    oldest_id?: string;
    newest_id?: string;
    next_token?: string;
  };
}

/** Response envelope for single-tweet detail endpoints. */
export interface XApiTweetDetailsResponse {
  data?: XApiTweet;
  includes?: {
    media?: XApiMedia[];
    polls?: PollData[];
  };
}

/** Response envelope for follower list endpoints (`@xdevplatform/xdk` camelCases response keys). */
export interface XApiFollowersResponse {
  data?: XApiUser[];
  meta?: {
    resultCount: number;
    nextToken?: string;
  };
}


/** Response envelope for tweet creation endpoints. */
export interface XApiCreateResponse {
  data?: {
    id: string;
    text: string;
  };
}

// ---------------------------------------------------------------------------
// Campaign Narrative Event Engine Models
// ---------------------------------------------------------------------------

/** Lifecycle status of a narrative event campaign. */
export type CampaignStatus = 'draft' | 'scheduled' | 'active' | 'completed' | 'archived';

/** Categorized time of day for itinerary slot posts. */
export type SlotTimePeriod = 'morning' | 'afternoon' | 'evening' | 'night';

/** Status of an individual post slot within a campaign. */
export type CampaignSlotStatus = 'pending' | 'posted' | 'skipped' | 'failed';

/** Represents a single scheduled narrative post slot within a campaign itinerary. */
export interface CampaignSlot {
  slotId: string;
  dayNumber: number;
  timePeriod: SlotTimePeriod;
  scheduledTime: string;
  theme: string;
  mediaUrl?: string;
  captionPromptHint?: string;
  fixedTextOverride?: string;
  isFixedText?: boolean;
  status: CampaignSlotStatus;
  postedTweetId?: string;
  postedAt?: string;
  errorReason?: string;
}

/** Complete persistent campaign document representation. */
export interface CampaignDoc {
  id?: string;
  title: string;
  description?: string;
  status: CampaignStatus;
  isPaused: boolean;
  startDate: string;
  endDate: string;
  dailySlotTimes: string[];
  masterContext: string;
  replyContextSummary: string;
  hashtag?: string;
  slots: CampaignSlot[];
  totalSlotsCount: number;
  completedSlotsCount: number;
  isAnnualRecurring: boolean;
  recurringApprovedYear?: number;
  createdAt: string;
  updatedAt: string;
}

/** Extended campaign document with mandatory Firestore document ID. */
export interface CampaignDocWithId extends CampaignDoc {
  id: string;
}

/** Query parameters for listing campaigns with pagination and filtering. */
export interface CampaignQueryParams {
  page?: number;
  limit?: number;
  status?: string;
}

/** Payload for creating a new campaign. */
export interface CreateCampaignRequest {
  title: string;
  description?: string;
  startDate: string;
  endDate: string;
  dailySlotTimes: string[];
  masterContext: string;
  replyContextSummary: string;
  hashtag?: string;
  status: CampaignStatus;
  isPaused?: boolean;
  isAnnualRecurring?: boolean;
  recurringApprovedYear?: number;
  slots?: CampaignSlot[];
}

/** Payload for updating an existing campaign. */
export interface UpdateCampaignRequest {
  title?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  dailySlotTimes?: string[];
  masterContext?: string;
  replyContextSummary?: string;
  hashtag?: string;
  status?: CampaignStatus;
  isPaused?: boolean;
  isAnnualRecurring?: boolean;
  recurringApprovedYear?: number;
  slots?: CampaignSlot[];
}

/** Payload for cloning an existing campaign. */
export interface CloneCampaignRequest {
  newStartDate?: string;
  newEndDate?: string;
}

/** Uploaded campaign illustration result. */
export interface CampaignAssetUploadResult {
  url: string;
  filename: string;
}

