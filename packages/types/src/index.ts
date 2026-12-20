/**
 * @rebecca/types
 *
 * Shared data model type definitions for the Rebecca AI monorepo.
 * These types are framework-agnostic and safe to use across all workspace applications
 * (`bot-backend`, `dashboard-backend`, `dashboard-frontend`, `lounge-backend`, `lounge-frontend`,
 * `portal-web`, and `functions`).
 *
 * DESIGN NOTE: Firestore-specific types (e.g., Timestamp) are intentionally
 * excluded here. Backend code that needs Timestamp should cast to/from
 * the serializable string/number representations defined below.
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

/** Roles assigned to dashboard administrator accounts. */
export type AdminRole = 'ADMIN';

/** Status of an administrator account. */
export type AdminUserStatus = 'ACTIVE' | 'REVOKED';

/** Represents an administrator account authorized to access the dashboard. */
export interface AdminUser {
  uid?: string;
  email: string;
  role: AdminRole;
  status: AdminUserStatus;
  createdAt: string;
}

/** Idempotency record for Eventarc cloud events processed by Cloud Functions. */
export interface ProcessedEvent {
  processedAt: string;
  type: string;
  logId?: string;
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
// Dashboard BFF & Frontend Shared Models (DTOs)
// ---------------------------------------------------------------------------

/** Standardized response payload for manual batch trigger endpoints on the Dashboard BFF. */
export interface BatchTriggerResponse {
  readonly success: boolean;
  readonly message: string;
  readonly statusCode?: number;
}

export interface PaginationMeta {
  totalItems: number;
  totalPages: number;
  currentPage: number;
  limit: number;
  itemCount?: number;
  itemsPerPage?: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: PaginationMeta;
}


export interface KpiMetrics {
  followers: number;
  followersTrend: number | null;
  followersHistory?: number[];
  engagementRate: number | null;
  engagementTrend: number | null;
  engagementHistory?: number[];
  dailyActiveUsers: number;
  dauTrend: number | null;
  dauHistory?: number[];
  apiCalls: number;
  apiCallsTrend: number | null;
  apiCallsHistory?: number[];
}

export interface PostLeaderboard {
  id: string;
  tweetId?: string;
  time: string;
  snippet: string;
  text?: string;
  impressions: number;
  hasMedia: boolean;
  mediaUrls?: string[];
  status?: string;
}

export interface PostDetail {
  id: string;
  tweetId?: string;
  time: string;
  content: string;
  /** Inner thought of the persona during post generation */
  thought?: string;
  impressions: number;
  mediaUrls: string[];
  status?: PostStatus | string;
  likes?: number;
  reposts?: number;
  replies?: number;
  poll?: PollData;
}

export interface UserLeaderboard {
  id: string;
  username: string;
  name: string;
  interactions: number;
}

/**
 * Canonical sender role for a conversation turn, aligned with Gemini API message structures.
 * - `user`: The human user or administrator.
 * - `model`: The AI persona model.
 */
export type MessageSenderRole = 'user' | 'model';

/**
 * Normalized representation of a chat message exchanged between a user and the AI persona.
 */
export interface ChatMessage {
  /** The sender role of the message ('user' or 'model'). */
  role: MessageSenderRole;

  /** The plain text body of the message. */
  text: string;

  /** The AI persona's internal reflection or chain-of-thought during generation (model turns only). */
  thought?: string;

  /** ISO 8601 formatted timestamp or localized time representation. */
  time: string;

  /** Canonical ID of the active persona that generated this message (model turns only). */
  personaId?: string;
}


export interface UserDetail {
  id: string;
  username: string;
  name: string;
  interactions: number;
  firstSeen: string;
  lastSeen: string;
  coreProfile: string; // JSON string
  status: UserStatus;
  ragMemoriesStatus?: string;
  ragMemoriesCount?: number;
}

export interface SystemSettings {
  language: string;
  timezone: string;
  updatedAt?: string;
}

export interface MemoryLayer {
  level: number;
  name: string;
  description: string;
  lastUpdated: string;
  isReadOnly: boolean;
}

export interface MemoryContent {
  level: number;
  name: string;
  content: string;
  isReadOnly: boolean;
}

export interface Asset {
  id: string;
  filename: string;
  caption: string;
  useCount: number;
  status: AssetStatus;
  url?: string;
  thumbnailUrl?: string;
  lastUsedAt?: string | null;
  createdAt?: string;
}

export type CopilotActionType = 
  | 'BLOCK_USER'
  | 'UNBLOCK_USER'
  | 'DELETE_POST'
  | 'FORCE_DREAMING'
  | 'REGENERATE_CAPTIONS'
  | 'SYNC_POSTS'
  | 'TRIGGER_REPLY';

/**
 * Represents a rich visual, statistical, or entity attachment for a Copilot message.
 */
export interface CopilotAttachment {
  type: 'image' | 'post' | 'user';
  id: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  statusBadge?: string;
  metrics?: {
    impressions?: number;
    likes?: number;
    replies?: number;
    interactions?: number;
  };
  navigationPath?: string;
}

export interface CopilotAction {
  type: CopilotActionType;
  title: string;
  description: string;
  impactLevel: 'danger' | 'warning' | 'info';
  requiresConfirmation: boolean;
  payload: Record<string, unknown>;
}

export interface CopilotChatMessage {
  id?: string;
  role: 'user' | 'model';
  text: string;
  /** Internal persona monologue (Honne) retained in session state for working memory continuity. */
  thought?: string;
  time?: string;
  attachments?: CopilotAttachment[];
  actionRequired?: CopilotAction;
  suggestionChips?: string[];
  actionStatus?: 'pending' | 'executed' | 'cancelled';
}

export interface CopilotRequest {
  message: string;
  currentContext?: string;
  history?: { role: 'user' | 'model'; text: string; thought?: string; time?: string }[];
  language?: 'ja' | 'en';
  /** Optional IANA time zone identifier (e.g. `'America/New_York'`, `'Asia/Tokyo'`) from the UI. */
  timezone?: string;
}

export interface CopilotResponse {
  /** Internal persona monologue (Honne) generated alongside the spoken reply. */
  thought?: string;
  reply: string;
  attachments?: CopilotAttachment[];
  actionRequired?: CopilotAction | null;
  suggestionChips: string[];
}

export interface SystemAlert {
  id: string;
  type: 'info' | 'warning' | 'error';
  message: string;
  timestamp?: string;
  link?: string;
  linkText?: string;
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



// ---------------------------------------------------------------------------
// Support & Tipping Models
// ---------------------------------------------------------------------------

/** Sponsor / Tipping Tiers */
export type SupportTier = 'bronze' | 'silver' | 'gold' | 'vip';

/** Official in-universe item definitions and tier mapping */
/** Support plan item detailing tier pricing, labels, and links */
export interface SupportPlanItem {
  tier: SupportTier;
  amount: number;
  currency: string;
  itemLabel: string;
  displayName: string;
  paymentUrl?: string | null;
  available?: boolean;
}

export const SUPPORT_TIER_CONFIG = {
  bronze: {
    amount: 500,
    itemLabel: 'エナドリ1本差し入れ',
    tier: 'bronze' as SupportTier,
    displayName: 'Bronze Supporter',
  },
  silver: {
    amount: 1000,
    itemLabel: 'サーバーリソース差し入れ',
    tier: 'silver' as SupportTier,
    displayName: 'Silver Supporter',
  },
  gold: {
    amount: 3000,
    itemLabel: '開発サポート',
    tier: 'gold' as SupportTier,
    displayName: 'Gold Sponsor',
  },
} as const;

/** Resolves the support tier and in-universe item label from payment amount in JPY */
export function resolveSupportTierFromAmount(amount: number): { tier: SupportTier; itemLabel: string } {
  if (amount >= 3000) {
    return { tier: 'gold', itemLabel: SUPPORT_TIER_CONFIG.gold.itemLabel };
  }
  if (amount >= 1000) {
    return { tier: 'silver', itemLabel: SUPPORT_TIER_CONFIG.silver.itemLabel };
  }
  return { tier: 'bronze', itemLabel: SUPPORT_TIER_CONFIG.bronze.itemLabel };
}

/** Processing lifecycle states for support transactions */
export type SupportTransactionStatus = 'pending' | 'completed' | 'failed' | 'manual';

/** Credit visibility on official portal */
export type CreditVisibility = 'show' | 'hide';

/** Digital reward catalog item */
export interface RewardImageDoc {
  id: string;
  title: string;
  imageUrl: string;
  storagePath: string;
  thumbnailUrl?: string;
  thumbnailStoragePath?: string;
  sequenceNumber?: number;
  isActive: boolean;
  distributedCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Tipping / Support transaction record */
export interface SupportTransactionDoc {
  id: string;
  stripeSessionId: string;
  stripePaymentIntentId?: string;
  rawName: string;
  safeName: string;
  isNameSanitized: boolean;
  creditVisibility: CreditVisibility;
  amount: number;
  currency: 'jpy';
  tier: SupportTier;
  itemLabel: string;
  rewardImageId: string;
  status: SupportTransactionStatus;
  isBanned: boolean;
  tweetId?: string;
  tweetUrl?: string;
  tweetText?: string;
  errorMessage?: string;
  createdAt: string;
  processedAt?: string;
  updatedAt?: string;
}

/** Query parameters for supporter ledger pagination and filtering */
export interface SupporterLedgerQuery {
  page?: number;
  limit?: number;
  cursor?: string;
  status?: SupportTransactionStatus | 'all';
  tier?: SupportTier | 'all';
  search?: string;
}

/** Summary statistics and list response for supporter ledger */
export interface SupporterLedgerResponse {
  transactions: SupportTransactionDoc[];
  summary: {
    totalCount: number;
    failedCount: number;
    pendingCount: number;
    completedCount: number;
    totalAmount: number;
  };
  meta?: PaginationMeta;
  nextCursor?: string;
}

/** Producer override payload for updating a supporter transaction */
export interface UpdateSupportTransactionDto {
  safeName?: string;
  tier?: SupportTier;
  isBanned?: boolean;
  creditVisibility?: CreditVisibility;
}

/** Manual resolution payload for resolving a failed/manual transaction */
export interface ManualResolveSupportDto {
  tweetText: string;
}

/** Manual transaction ingestion fallback payload */
export interface ManualEntrySupportDto {
  stripeSessionId: string;
  rawName: string;
  amount: number;
  creditVisibility?: CreditVisibility;
}

/** Public supporter credit display item */
export interface PublicSupporterCredit {
  id: string;
  safeName: string;
  tier: SupportTier;
  itemLabel: string;
  createdAt: string;
  tweetId?: string;
}

/** Query parameters for public supporter credits pagination */
export interface PublicSupporterCreditsQuery {
  page?: number;
  limit?: number;
}

/** Paginated response for public supporter credits */
export interface PublicSupporterCreditsResponse {
  credits: PublicSupporterCredit[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** Individual support plan presented on the public portal */
export interface PublicSupportPlanDto {
  tier: SupportTier;
  amount: number;
  currency: 'jpy';
  itemLabel: string;
  displayName: string;
  paymentUrl: string | null;
  available: boolean;
}

/** Public support plans API response */
export interface PublicSupportPlansResponse {
  plans: PublicSupportPlanDto[];
  contactEmail: string | null;
}

/**
 * Reward download metadata included in a verified support session response.
 */
export interface VerifiedSupportRewardInfo {
  readonly title: string;
  readonly thumbnailUrl: string;
  readonly downloadUrl: string;
  readonly expiresAt: string;
}

/** Successful session verification payload for post-checkout reward download */
export interface VerifySessionSuccessResponse {
  readonly valid: true;
  readonly tier: SupportTier;
  readonly itemLabel: string;
  /** Sanitized supporter display name, or null when the supporter opted out of public credit display. */
  readonly supporterName: string | null;
  /** Reward illustration metadata and download link when available within the 30-minute window. */
  readonly reward: VerifiedSupportRewardInfo | null;
  /** Indicates whether the 30-minute post-checkout reward download window has expired. */
  readonly isExpired: boolean;
}

/** Failed session verification payload */
export interface VerifySessionErrorResponse {
  readonly valid: false;
  readonly error: string;
}

/** Discriminated union of session verification API response */
export type VerifySessionResponse = VerifySessionSuccessResponse | VerifySessionErrorResponse;

// ---------------------------------------------------------------------------
// Portal & Character Branding Contracts
// ---------------------------------------------------------------------------

/** Visual color palette defining character branding on the web portal */
export interface PortalThemeColors {
  primary: string;
  primaryLight: string;
  primaryGlow: string;
  secondary: string;
  accent: string;
  background: string;
  backgroundCard: string;
  textPrimary: string;
  textSecondary: string;
}

/** External social media profiles and channels for the character */
export interface CharacterSocialLinks {
  xUrl: string;
  xHandle: string;
  youtubeUrl?: string;
  pixivUrl?: string;
  /** Official PixAI LoRA model URL for community fan-art generation. */
  pixaiUrl?: string;
  githubUrl?: string;
  kofiUrl?: string;
}

/** Asset paths referenced by the public portal templates */
export interface PortalAssetPaths {
  faviconSvg: string;
  faviconPng: string;
  ogpBanner: string;
  cutoutImage: string;
  portraitImage?: string;
  logoSvg: string;
}

/** Supporter section configuration */
export interface PortalSupportSectionConfig {
  enabled: boolean;
  title: string;
  description: string;
}

/**
 * Authoritative character and portal brand configuration.
 * Consumed by apps/portal-web to render the character-agnostic website.
 */
export interface PortalBrandConfig {
  characterId: string;
  characterName: string;
  characterEnglishName: string;
  displayName: string;
  englishName: string;
  headline: string;
  subheadline: string;
  description: string;
  organizationName: string;
  /** Real-world commercial seller/operator display name matching payment processor records (distinct from fictional `organizationName`). */
  legalOperatorName: string;
  organizationUrl: string;
  developerLabel: string;
  canonicalUrl: string;
  defaultHashtag: string;
  theme: PortalThemeColors;
  social: CharacterSocialLinks;
  assets: PortalAssetPaths;
  support: PortalSupportSectionConfig;
}

// ---------------------------------------------------------------------------
// Upstream External API Error Contracts
// ---------------------------------------------------------------------------

/**
 * Structured error representing an HTTP failure from an upstream external API
 * (such as the X API v2) or an internal microservice boundary.
 */
export class UpstreamApiError extends Error {
  /** HTTP status code returned by the upstream API (400-599). */
  readonly statusCode: number;

  /**
   * Initializes an UpstreamApiError with a status code and optional cause.
   * @param message Human-readable error message.
   * @param statusCode HTTP status code in the 400-599 range.
   * @param options Optional underlying Error cause.
   */
  constructor(message: string, statusCode: number, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'UpstreamApiError';
    this.statusCode = statusCode;
  }
}

/**
 * Extracts an {@link UpstreamApiError} from an unknown caught value when it carries
 * a valid HTTP error status code (400-599), such as an SDK `ApiError`.
 * Returns `null` for internal exceptions without an HTTP 4xx/5xx status code.
 *
 * @param error Caught error value from an SDK or service boundary.
 */
export function parseUpstreamApiError(error: unknown): UpstreamApiError | null {
  if (error instanceof UpstreamApiError) {
    return error;
  }
  if (!error || typeof error !== 'object') {
    return null;
  }
  const { status, statusCode, message, data } = error as {
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
    data?: { detail?: unknown; error?: unknown };
  };
  const code = typeof statusCode === 'number' ? statusCode : status;
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 599) {
    return null;
  }

  const rawDetail =
    typeof data?.detail === 'string' && data.detail.trim()
      ? data.detail.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : undefined;
  const resolvedMessage =
    rawDetail ?? (typeof message === 'string' && message.trim() ? message.trim() : '');

  return new UpstreamApiError(resolvedMessage, code, { cause: error });
}

// ============================================================================
// Rebecca Private Lounge Domain & BFF Contracts (Isolated from Public Bot/Admin)
// ============================================================================

/**
 * Subscription plan tier governing daily turn quotas in the Private Lounge.
 */
export type LoungeSubscriptionTier = 'FREE' | 'STANDARD';

/**
 * Lifecycle state of a user's Private Lounge subscription.
 */
export type LoungeSubscriptionStatus = 'NONE' | 'ACTIVE' | 'CANCELING' | 'PAST_DUE' | 'CANCELED';

/**
 * Account status for Private Lounge users.
 */
export type LoungeAccountStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETING';
/** Billing currency resolved by server Geo-IP or locked at initial Checkout. */
export type LoungeCurrency = 'JPY' | 'USD';
/** Currency recorded on a credit lot ('NONE' for promotional welcome grant). */
export type LoungeCreditCurrency = 'NONE' | LoungeCurrency;
/** Billing product catalog identifiers supported by Private Lounge. */
export type LoungeProductId =
  | 'WELCOME_BONUS_20'
  | 'TRIAL_TICKET_50'
  | 'CHARGE_TICKET_100'
  | 'STANDARD_MONTHLY';
/** Lifecycle status of an individual promotional or paid credit lot. */
export type LoungeCreditLotStatus = 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED' | 'REVOKED';
/** Quota ledger mutation classification for operational and audit traceability. */
export type LoungeQuotaDeltaType =
  | 'RESERVE_DAILY'
  | 'RESERVE_LOT'
  | 'COMPENSATION_REFUND'
  | 'GRANT_WELCOME'
  | 'GRANT_LOT'
  | 'DAILY_RESET'
  | 'REFUND_CLAWBACK'
  | 'UPGRADE_TOPUP';
/** Normalized order status derived directly from Stripe Charge / Refund / Dispute state. */
export type LoungeOrderStatus =
  | 'COMPLETED'
  | 'PARTIAL_REFUNDED'
  | 'REFUNDED'
  | 'DISPUTED'
  | 'FAILED'
  | 'PENDING';
/** Deep-link flow parameter supported when creating a Stripe Customer Portal session. */
export type LoungePortalFlow = 'default' | 'payment_method_update' | 'subscription_cancel';

/**
 * Canonical 8 dialogue languages supported across the platform.
 */
export type DialogueLanguage = 'ja' | 'en' | 'de' | 'pt' | 'es' | 'zh-HK' | 'vi' | 'th';

/**
 * Single Source of Truth list of canonical supported dialogue BCP-47 language codes.
 */
export const SUPPORTED_DIALOGUE_LANGUAGES: readonly DialogueLanguage[] = [
  'ja',
  'en',
  'de',
  'pt',
  'es',
  'zh-HK',
  'vi',
  'th',
] as const;

/**
 * Supported UI and conversational response languages in the Rebecca Private Lounge.
 */
export type LoungeLanguage = DialogueLanguage;

/**
 * Single Source of Truth list of Private Lounge supported BCP-47 language codes.
 */
export const LOUNGE_SUPPORTED_LANGUAGES: readonly LoungeLanguage[] = SUPPORTED_DIALOGUE_LANGUAGES;

/**
 * AI persona emotional state surfaced as icon expressions on chat turns.
 */
export type LoungeEmotionState =
  | 'NEUTRAL'
  | 'HAPPY'
  | 'TEASING'
  | 'SHY'
  | 'EXCITED'
  | 'THOUGHTFUL'
  | 'SURPRISED';

/**
 * Turn author role inside a Private Lounge chat session.
 */
export type LoungeSenderRole = 'USER' | 'ASSISTANT' | 'SYSTEM';

/**
 * Memory category for isolated Private Lounge episodic RAG memories.
 */
export type LoungeMemoryCategory = 'EPISODE' | 'PREFERENCE' | 'PROMISE' | 'NICKNAME';

/**
 * Current canonical positive integer version of the Private Lounge legal/privacy disclaimer.
 * Increment whenever material clauses change to trigger mandatory user re-consent on login/resume.
 */
export const CURRENT_LOUNGE_DISCLAIMER_VERSION = 1;

/**
 * Machine-readable API error code emitted when a user must accept an updated disclaimer before chatting.
 */
export const LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED =
  'DISCLAIMER_RECONSENT_REQUIRED' as const;

/** Machine-readable error code emitted when a user attachment exceeds the 5 MB raw upload ceiling. */
export const LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE =
  'ATTACHMENT_TOO_LARGE' as const;

/** Machine-readable error code emitted when an uploaded file is not a supported raster image (JPEG, PNG, WebP). */
export const LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE =
  'ATTACHMENT_UNSUPPORTED_TYPE' as const;

/** Machine-readable error code emitted when more than one image file is attached in a single turn. */
export const LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES =
  'ATTACHMENT_TOO_MANY_FILES' as const;

/** Machine-readable error code emitted when an uploaded image fails header or decoder integrity verification. */
export const LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT = 'ATTACHMENT_CORRUPT' as const;

/** Machine-readable error code emitted when an uploaded image exceeds 6000x6000 dimensions before decoding. */
export const LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED =
  'ATTACHMENT_DIMENSIONS_EXCEEDED' as const;

/** Machine-readable error code emitted when an attachment does not exist or is not owned by the caller. */
export const LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND =
  'ATTACHMENT_NOT_FOUND' as const;

/** Maximum raw image upload size in bytes permitted per Private Lounge chat turn (5 MiB). */
export const LOUNGE_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/** Maximum number of uploaded images permitted in a single Private Lounge chat turn. */
export const LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN = 1;

/** Maximum image edge width or height (px) inspected before pixel decoding to prevent memory-exhaustion DoS. */
export const LOUNGE_ATTACHMENT_MAX_PIXEL_EDGE = 6000;

/** Maximum total decoded pixels (`6000 * 6000`) allowed prior to WebP thumbnail conversion. */
export const LOUNGE_ATTACHMENT_MAX_PIXELS =
  LOUNGE_ATTACHMENT_MAX_PIXEL_EDGE * LOUNGE_ATTACHMENT_MAX_PIXEL_EDGE;

/** Maximum long-edge dimension (px) for persisted WebP chat thumbnails. */
export const LOUNGE_ATTACHMENT_THUMB_MAX_EDGE = 800;

/** Retention period (days) before uploaded Lounge attachments are eligible for automatic TTL cleanup. */
export const LOUNGE_ATTACHMENT_RETENTION_DAYS = 180;

/** Allowed MIME types accepted by client and server upload validators (SVG/GIF explicitly excluded). */
export const LOUNGE_ATTACHMENT_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

/** Union of supported user-uploadable image MIME types in Private Lounge. */
export type LoungeAttachmentAllowedMimeType =
  (typeof LOUNGE_ATTACHMENT_ALLOWED_MIME_TYPES)[number];

/**
 * Structured error payload returned by Private Lounge BFF endpoints.
 */
export interface LoungeApiErrorDto {
  error: string;
  code?: string;
  requiredDisclaimerVersion?: number;
  acceptedDisclaimerVersion?: number;
}

/**
 * Scroll-verified consent audit record captured during Private Lounge Sign-Up or Re-Consent.
 */
export interface LoungeUserDisclaimerConsent {
  /** Positive integer version (`>= 1`) of the accepted legal/privacy disclaimer. */
  disclaimerVersion: number;
  /** Confirms user read and accepted Gemini API learning/improvement terms. */
  agreedToGeminiTrainingUsage: boolean;
  /** Confirms user agreed not to transmit PII, credentials, or sensitive data. */
  agreedToZeroPiiProhibition: boolean;
  /** Confirms user acknowledged strict isolation from public social timeline posts. */
  agreedToOneWayMemoryIsolation: boolean;
  /** Confirms user represents non-EEA/UK/Switzerland location/residency while Phase 2 EEA is disabled. */
  agreedToNonEeaEligibility?: boolean;
  /** ISO 8601 timestamp recorded when disclaimer box reached 100% scroll depth. */
  scrolledToBottomAt: string;
  /** ISO 8601 timestamp recorded when the sign-up or re-consent checkbox was submitted. */
  consentedAt: string;
}

/**
 * Public HTTP profile projection for an isolated Private Lounge end user (`lounge_users`).
 * Internal Dreaming fields (`coreProfile`, `episodicBuffer`, `lastDreamedAt`) remain server-only on `LoungeUserDoc`.
 */
export interface LoungeUser {
  uid: string;
  xUserId: string;
  xHandle: string;
  displayName: string;
  avatarUrl: string;
  status: LoungeAccountStatus;
  language: LoungeLanguage;
  timezone: string;
  /** Indicates whether post-X-link Language & Timezone onboarding confirmation has completed. */
  onboardingCompleted: boolean;
  disclaimerConsent: LoungeUserDisclaimerConsent;
  /** Server-determined ISO 3166-1 alpha-2 country code (e.g. Geo-IP or Stripe Checkout). */
  countryCode?: string;
  /** True when Geo-IP / billing origin is in EEA, UK, or Switzerland (Phase 2 gate). */
  isEeaResident?: boolean;
  /** Server-locked billing currency ('JPY' for JP, 'USD' otherwise; never driven by UI language). */
  preferredCurrency?: LoungeCurrency;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string;
}

/**
 * Request DTO confirming irreversible account deletion and no refund for unused paid turns.
 */
export interface LoungeDeleteAccountRequestDto {
  confirmedIrreversibleDeletion: boolean;
  confirmedNoRefundForRemainingTurns: boolean;
}

/**
 * Request DTO updating Private Lounge language, timezone preferences, and onboarding completion status.
 */
export interface LoungeUpdatePreferencesRequestDto {
  language?: LoungeLanguage;
  timezone?: string;
  completeOnboarding?: boolean;
}

/**
 * Request DTO submitting scroll-verified user acceptance of an updated disclaimer version.
 */
export interface LoungeUpdateDisclaimerConsentRequestDto {
  disclaimerConsent: LoungeUserDisclaimerConsent;
}

/**
 * Isolated webhook / background event idempotency record (`lounge_processed_events`).
 */
export interface LoungeProcessedEvent {
  eventId: string;
  eventType: string;
  uid?: string;
  /** Deterministic resource target identifier (`cs_...`, `in_...`, or `cus_...`). */
  targetId?: string;
  processedAt: string;
  /** ISO 8601 expiration timestamp backing the 90-day Firestore TTL policy. */
  expireAt?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_processed_events` documents.
 */
export type LoungeProcessedEventDoc = LoungeProcessedEvent;

/**
 * Persisted Firestore schema shape for `lounge_users` documents including internal Dreaming memory fields.
 */
export interface LoungeUserDoc extends LoungeUser {
  /** Structured long-term user profile consolidated via independent Private Lounge Dreaming. */
  coreProfile?: UserCoreProfile;
  /** Sliding window of raw conversation entries pending Private Lounge Dreaming consolidation. */
  episodicBuffer?: ConversationLogEntry[];
  /** ISO 8601 datetime of the last completed Private Lounge Dreaming consolidation. */
  lastDreamedAt?: string;
}

/**
 * Public client-facing subscription and hybrid quota projection (`lounge_subscriptions`).
 * Strips Stripe internal identifiers and server-only daily counters before serialization.
 */
export interface LoungeSubscription {
  uid: string;
  tier: LoungeSubscriptionTier;
  status: LoungeSubscriptionStatus;
  /** Locked checkout billing currency (assigned at Geo-IP resolution or initial Checkout). */
  billingCurrency?: LoungeCurrency;
  /** Configured daily allowance: `3` for FREE/PAST_DUE/CANCELED, `50` for STANDARD ACTIVE/CANCELING. */
  dailyTurnQuota: number;
  /** Remaining turns from today's non-rollover daily allowance (`0..dailyTurnQuota`). */
  dailyRemainingTurns: number;
  /** Materialized sum of `remainingTurns` across non-expired `ACTIVE` credit lots. */
  purchasedRemainingTurns: number;
  /** Unified remaining turns presented to the user (`dailyRemainingTurns + purchasedRemainingTurns`). */
  remainingChatTurns: number;
  /** Earliest expiration ISO 8601 timestamp across `ACTIVE` credit lots, or `null` when none exist. */
  earliestLotExpiresAt: string | null;
  /** ISO 8601 timestamp when daily quota was last reset. */
  lastDailyResetAt: string;
  /** IANA timezone string active during the last daily quota reset (for TZ-change clamping). */
  lastQuotaResetTimezone: string;
  /** Monotonic ISO 8601 timestamp for the next local-midnight daily quota reset. */
  nextDailyResetAt: string;
  /** Subscription billing period end derived from `subscription.items.data[0].current_period_end`. */
  currentPeriodEnd: string;
  /** Cached one-time trial ticket eligibility flag (`true` once consumed or blocked). */
  trialTicketUsed: boolean;
  /** True when the active Stripe subscription is scheduled to cancel at `currentPeriodEnd`. */
  cancelAtPeriodEnd: boolean;
  updatedAt: string;
}

/**
 * Full Firestore-persisted Private Lounge subscription & quota document (`lounge_subscriptions`).
 */
export interface LoungeSubscriptionDoc extends LoungeSubscription {
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  stripeScheduleId?: string;
  /** Last processed Stripe invoice ID (`in_...`) guarding against stale invoice replay. */
  lastProcessedInvoiceId?: string;
  /** Server-only daily turns consumed during the current quota day (`0..dailyTurnQuota`). */
  todaysConsumedDailyTurns: number;
  /** Server-only search_web turns consumed during the current quota day. */
  todaysSearchCount?: number;
}

/**
 * Projects a server-side `LoungeSubscriptionDoc` into a browser-safe `LoungeSubscription` DTO.
 */
export function toPublicLoungeSubscription(doc: LoungeSubscriptionDoc): LoungeSubscription {
  return {
    uid: doc.uid,
    tier: doc.tier,
    status: doc.status,
    ...(doc.billingCurrency !== undefined ? { billingCurrency: doc.billingCurrency } : {}),
    dailyTurnQuota: doc.dailyTurnQuota,
    dailyRemainingTurns: doc.dailyRemainingTurns,
    purchasedRemainingTurns: doc.purchasedRemainingTurns,
    remainingChatTurns: doc.remainingChatTurns,
    earliestLotExpiresAt: doc.earliestLotExpiresAt,
    lastDailyResetAt: doc.lastDailyResetAt,
    lastQuotaResetTimezone: doc.lastQuotaResetTimezone,
    nextDailyResetAt: doc.nextDailyResetAt,
    currentPeriodEnd: doc.currentPeriodEnd,
    trialTicketUsed: doc.trialTicketUsed,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Domain model for an isolated Private Lounge conversation thread (`lounge_sessions`).
 */
export interface LoungeSession {
  id: string;
  uid: string;
  title: string;
  messageCount: number;
  currentEmotion: LoungeEmotionState;
  publicXMemorySyncedAt: string;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_sessions` documents.
 */
export type LoungeSessionDoc = LoungeSession;

/**
 * Token metering snapshot stored on assistant replies in Private Lounge sessions.
 */
export interface LoungeTokenUsage {
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

/**
 * Domain model for an individual chat message in `lounge_messages`.
 */
export interface LoungeMessage {
  id: string;
  sessionId: string;
  uid: string;
  role: LoungeSenderRole;
  content: string;
  emotion: LoungeEmotionState;
  /** Associated user-uploaded attachment ID fetched via authenticated BFF proxy. */
  attachmentId?: string;
  /** Stored thumbnail MIME type (e.g. `image/webp`) when `attachmentId` is present. */
  attachmentMimeType?: string;
  imageAssetId?: string;
  imageUrl?: string;
  tokenUsage?: LoungeTokenUsage;
  createdAt: string;
}

/**
 * Persisted Firestore schema shape for `lounge_messages` documents.
 */
export interface LoungeMessageDoc extends LoungeMessage {
  /** Optional internal persona inner monologue stored for working-memory continuity (stripped from public DTOs). */
  thought?: string;
  /** Internal structured visual summary of the user's attached image stored for multi-turn text continuity (stripped from public DTOs). */
  attachmentSummary?: string;
  /** Internal caption of the displayed assistant illustration stored for multi-turn continuity (stripped from public DTOs). */
  imageCaption?: string;
}

/**
 * Persisted Firestore metadata for user-uploaded chat thumbnails in `lounge_attachments` (`180d` TTL).
 */
export interface LoungeAttachmentDoc {
  id: string;
  uid: string;
  sessionId: string;
  messageId: string;
  gcsPath: string;
  mimeType: 'image/webp';
  width: number;
  height: number;
  byteSize: number;
  createdAt: string;
  expireAt: string;
}

/**
 * Projects an internal `LoungeMessageDoc` into a public `LoungeMessage` DTO without exposing internal thoughts or summaries.
 */
export function toPublicLoungeMessage(doc: LoungeMessageDoc): LoungeMessage {
  return {
    id: doc.id,
    sessionId: doc.sessionId,
    uid: doc.uid,
    role: doc.role,
    content: doc.content,
    emotion: doc.emotion,
    ...(doc.attachmentId !== undefined ? { attachmentId: doc.attachmentId } : {}),
    ...(doc.attachmentMimeType !== undefined
      ? { attachmentMimeType: doc.attachmentMimeType }
      : {}),
    ...(doc.imageAssetId !== undefined ? { imageAssetId: doc.imageAssetId } : {}),
    ...(doc.imageUrl !== undefined ? { imageUrl: doc.imageUrl } : {}),
    ...(doc.tokenUsage !== undefined ? { tokenUsage: doc.tokenUsage } : {}),
    createdAt: doc.createdAt,
  };
}

/**
 * Domain model for private RAG memories in `lounge_rag_memories` (never written to Public X).
 */
export interface LoungeRagMemory {
  id: string;
  uid: string;
  sessionId: string;
  category: LoungeMemoryCategory;
  summary: string;
  embedding: number[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Persisted Firestore schema shape for `lounge_rag_memories` documents.
 */
export type LoungeRagMemoryDoc = LoungeRagMemory;

/**
 * Independent Private Lounge memory snapshot for a single user (`lounge_*` collections only).
 */
export interface LoungePrivateMemorySnapshot {
  readonly coreProfile: UserCoreProfile;
  readonly recentRawMessages: readonly LoungeMessageDoc[];
  readonly vectorMemories: readonly LoungeRagMemory[];
  readonly lastDreamedAt?: string;
  /** Timestamp of the user's most recent completed assistant reply in Private Lounge (for absence detection). */
  readonly lastReplyAt?: string;
}

/**
 * Read-only Public X Bot memory snapshot injected into Private Lounge prompts without reverse write-back.
 * Combines the user's Public X history/profile with Rebecca's Layer 1/2/3 self-post memories.
 */
export interface LoungePublicXMemorySnapshot {
  readonly xUserId: string;
  readonly xDisplayName?: string;
  readonly xUsername?: string;
  readonly lastPublicReplyAt?: string;
  readonly userStructuredProfile: UserCoreProfile | null;
  readonly userRecentTurns: readonly ConversationLogEntry[];
  readonly userVectorMemories: readonly string[];
  readonly personaLayer1ExtendedPrompt: string;
  readonly personaLayer2TimelineSummary: string;
  readonly personaLayer3RecentPosts: readonly string[];
  readonly syncedAt: string;
}

/**
 * Domain model for an unlocked Bot illustration displayed in a session and saved to Gallery (`lounge_gallery`).
 */
export interface LoungeGalleryItem {
  id: string;
  uid: string;
  assetId: string;
  imageUrl: string;
  unlocked: boolean;
  unlockedAt?: string;
  sourceSessionId?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_gallery` documents.
 */
export type LoungeGalleryItemDoc = LoungeGalleryItem;

/**
 * Request DTO submitted when onboarding a new X-linked user with scroll-gated disclaimer consent.
 */
export interface LoungeSignUpRequestDto {
  idToken: string;
  xOAuthCode?: string;
  disclaimerConsent: LoungeUserDisclaimerConsent;
  language?: LoungeLanguage;
  timezone?: string;
}

/**
 * Request DTO submitted when signing in an existing Private Lounge user.
 */
export interface LoungeLoginRequestDto {
  idToken: string;
  xOAuthCode?: string;
}

/**
 * Request DTO submitted to start a BFF-managed X OAuth 2.0 PKCE authorization redirect.
 * PKCE `code_verifier` and CSRF `state` remain strictly server-side in an `HttpOnly` sealed cookie.
 */
export interface LoungeXOAuth2AuthorizeRequestDto {
  redirectUri: string;
  emuXUser?: string;
}

/**
 * Response DTO containing the X OAuth 2.0 authorization redirect URL built by the BFF.
 */
export interface LoungeXOAuth2AuthorizeResponseDto {
  authorizeUrl: string;
}

/**
 * Request DTO submitted to exchange an X OAuth 2.0 callback authorization code and CSRF state
 * paired with the server-sealed `HttpOnly` PKCE cookie for a Firebase Custom Token.
 */
export interface LoungeXOAuth2ExchangeRequestDto {
  code: string;
  state: string;
}

/**
 * Response DTO containing a short-lived Firebase Custom Token minted from verified X OAuth 2.0 identity.
 */
export interface LoungeXOAuth2ExchangeResponseDto {
  customToken: string;
}

/**
 * Authenticated Private Lounge session state returned by `/api/v1/lounge/auth/*`.
 */
export interface LoungeAuthSessionDto {
  user: LoungeUser;
  appVersion: string;
  issuedAt: string;
}

/**
 * Persona display branding and emotion-reactive chat avatar paths surfaced dynamically from `@rebecca/persona`.
 */
export interface LoungePersonaBranding {
  displayName: string;
  englishName: string;
  brandName: string;
  avatarPath: string;
  chatIconPath: string;
  emotionAvatarPaths: Record<LoungeEmotionState, string>;
}

/**
 * Authoritative portal URLs hosting static legal disclosures linked from Private Lounge UI.
 */
export interface LoungeLegalUrlsDto {
  tosUrl: string;
  privacyUrl: string;
  legalUrl: string;
}

/**
 * Public Firebase Web SDK bootstrap configuration returned by `/api/v1/lounge/config`.
 */
export interface LoungeFirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  tenantId?: string;
}

/**
 * Runtime shell configuration payload returned by `GET /api/v1/lounge/config`.
 */
export interface LoungeRuntimeConfigDto {
  appVersion: string;
  disclaimerVersion: number;
  persona: LoungePersonaBranding;
  legalUrls?: LoungeLegalUrlsDto;
  firebase?: LoungeFirebaseWebConfig;
  useEmulators?: boolean;
  production?: boolean;
  phase2EeaEnabled?: boolean;
  /** True when at least one Stripe product Price ID and Stripe gateway are configured on the server. */
  billingEnabled?: boolean;
  /** Obfuscated support contact email (`[at mark]`) mirroring Portal Web `/api/v1/support/plans`, or `null` when unset. */
  contactEmail?: string | null;
  /** Public X OAuth 2.0 client identifier enabling PKCE authorization code flow when configured. */
  xOAuth2ClientId?: string;
  /** Local Auth Emulator OAuth 2.0 authorize endpoint (honored strictly on local loopback origins outside production). */
  xOAuth2AuthorizeEndpoint?: string;
}

/**
 * Summary payload combining profile, subscription tier, remaining turns, and gallery progress.
 */
export interface LoungeAccountSummaryDto {
  user: LoungeUser;
  subscription: LoungeSubscription;
  persona?: LoungePersonaBranding;
  unlockedGalleryCount: number;
  totalGalleryCount: number;
  appVersion: string;
}

/**
 * Request DTO for sending a user message in the user's persistent Private Lounge session.
 */
export interface LoungeSendMessageRequestDto {
  content: string;
}

/**
 * Response DTO returning persisted user prompt, assistant reply (with optional illustration), and quota state.
 */
export interface LoungeSendMessageResponseDto {
  session: LoungeSession;
  userMessage: LoungeMessage;
  assistantMessage: LoungeMessage;
  remainingChatTurns: number;
  subscription?: LoungeSubscription;
  unlockedGalleryItem?: LoungeGalleryItem;
}

/**
 * Shared bounded pagination query contract used across Private Lounge list endpoints
 * (`GET /api/v1/lounge/session/messages` and `GET /api/v1/lounge/gallery`).
 */
export interface LoungePaginationQueryDto {
  /** 1-based page number (`>= 1`, defaults to `1`). */
  page?: number;
  /** Maximum items per page clamped to `[1, 100]`. */
  limit?: number;
  /** Optional opaque document cursor (e.g., oldest loaded message ID for backward chat paging). */
  cursor?: string;
}

/**
 * Standardized Private Lounge pagination metadata extending the repository `PaginationMeta` contract.
 */
export interface LoungePaginationMeta extends PaginationMeta {
  /** Cursor for fetching the next page when available, or `null` at the boundary. */
  nextCursor: string | null;
  /** Indicates whether additional pages remain beyond `currentPage`. */
  hasMore: boolean;
}

/**
 * Unified Private Lounge paginated response envelope shared across Chat history and Gallery APIs.
 */
export interface LoungePaginatedResponseDto<T> extends PaginatedResponse<T> {
  data: T[];
  meta: LoungePaginationMeta;
}

/**
 * Paginated list response for `/api/v1/lounge/session/messages`.
 * Each page paginates backward from newest turns while returning `data` ordered chronologically (`[oldest..newest]`).
 */
export type LoungeMessageListResponseDto = LoungePaginatedResponseDto<LoungeMessage>;

/**
 * Collection-wide unlock counters included alongside paginated Gallery items.
 */
export interface LoungeGallerySummaryDto {
  unlockedCount: number;
  totalCount: number;
}

/**
 * Paginated list response for `/api/v1/lounge/gallery`, extending the shared `LoungePaginatedResponseDto`.
 */
export interface LoungeGalleryListResponseDto extends LoungePaginatedResponseDto<LoungeGalleryItem> {
  summary: LoungeGallerySummaryDto;
}



/**
 * Public client-facing representation of a non-zero or historical credit lot.
 * Excludes server-only Stripe PaymentIntent identifiers.
 */
export interface LoungeCreditLot {
  id: string;
  uid: string;
  productId: Extract<LoungeProductId, 'WELCOME_BONUS_20' | 'TRIAL_TICKET_50' | 'CHARGE_TICKET_100'>;
  isPaid: boolean;
  initialTurns: number;
  remainingTurns: number;
  currency: LoungeCreditCurrency;
  /** Price paid in minor currency units (`0` for welcome bonus, integer yen for JPY, cents for USD). */
  unitAmount: number;
  status: LoungeCreditLotStatus;
  /** Anchored strictly to Stripe `PaymentIntent.created` (ISO 8601), or grant time for free lots. */
  purchasedAt: string;
  /** Expiration timestamp (`purchasedAt + 180 days`) in ISO 8601. */
  expiresAt: string;
}

/**
 * Full Firestore-persisted document in `lounge_credit_lots`.
 * Indexed by composite `(uid, status, expiresAt)` for FIFO consumption/expiry, composite `(uid, stripePaymentIntentId)`
 * for owner-scoped order joins, and single-field `stripePaymentIntentId` for Stripe refund/dispute webhook attribution.
 */
export interface LoungeCreditLotDoc extends LoungeCreditLot {
  stripePaymentIntentId?: string;
}

/**
 * Projects a server `LoungeCreditLotDoc` to a safe client `LoungeCreditLot`.
 */
export function toPublicLoungeCreditLot(doc: LoungeCreditLotDoc): LoungeCreditLot {
  return {
    id: doc.id,
    uid: doc.uid,
    productId: doc.productId,
    isPaid: doc.isPaid,
    initialTurns: doc.initialTurns,
    remainingTurns: doc.remainingTurns,
    currency: doc.currency,
    unitAmount: doc.unitAmount,
    status: doc.status,
    purchasedAt: doc.purchasedAt,
    expiresAt: doc.expiresAt,
  };
}

/**
 * Operational quota audit ledger record persisted in `lounge_quota_ledger` with a 180-day Firestore TTL.
 */
export interface LoungeQuotaLedgerDoc {
  id: string;
  uid: string;
  deltaType: LoungeQuotaDeltaType;
  deltaDaily: number;
  deltaPurchased: number;
  balanceTotalAfter: number;
  lotId?: string;
  referenceId: string;
  createdAt: string;
  /** ISO 8601 expiration timestamp backing the 180-day Firestore TTL policy. */
  expireAt: string;
}

/**
 * Non-PII anti-fraud grant tracker persisted in `lounge_trial_grants`.
 * Never stores `uid`, X handles, or Stripe session/customer IDs so deleted users remain anonymized.
 */
export interface LoungeTrialGrantDoc {
  /** Keyed by `HMAC-SHA256(secret[keyVersion], xUserId)`. */
  xUserIdHash: string;
  /** Keyring version (`>= 1`) used to compute `xUserIdHash`. */
  keyVersion: number;
  riskStatus: 'OK' | 'DISPUTE_BLOCKED';
  welcomeBonusGrantedAt?: string;
  trialTicketGrantedAt?: string;
  /** ISO 8601 retention limit (e.g. 3 years anti-abuse retention). */
  retainUntil: string;
}

/**
 * Purchaser-selectable product catalog entry rendered in Billing Tab 1.
 */
export interface LoungeBillingProductDto {
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
  mode: 'payment' | 'subscription';
  currency: LoungeCurrency;
  unitAmountMinor: number;
  formattedPrice: string;
  grantedTurns: number;
  /** Lot validity in days (`180` for one-time tickets; `null` for daily-resetting subscription). */
  validityDays: number | null;
  taxInclusive: boolean;
  promotionCodesAllowed: boolean;
  /** True when a Stripe Price ID and Stripe gateway are configured for this product & currency on the server. */
  available: boolean;
  eligible: boolean;
  ineligibleReason?:
    | 'COMING_SOON'
    | 'TRIAL_ALREADY_USED'
    | 'SUBSCRIPTION_ALREADY_ACTIVE'
    | 'GEO_BLOCKED';
}

/**
 * Catalog and eligibility payload returned by `GET /api/v1/lounge/billing/catalog`.
 */
export interface LoungeBillingCatalogDto {
  currency: LoungeCurrency;
  currencyLocked: boolean;
  countryCode: string;
  isEeaResident: boolean;
  phase2EeaEnabled: boolean;
  trialEligible: boolean;
  subscriptionStatus: LoungeSubscriptionStatus;
  products: LoungeBillingProductDto[];
}

/**
 * Request DTO creating a Stripe Checkout Session (`POST /api/v1/lounge/billing/checkout`).
 * All ASCT disclosure checkboxes default to unchecked client-side and must be `true`.
 */
export interface LoungeCreateCheckoutRequestDto {
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
  acceptedPurchaseDisclosure: boolean;
  acceptedAutoRenewalOptIn: boolean;
  confirmedAdultOrParentalConsent: boolean;
  euDigitalWaiverAccepted?: boolean;
}

/**
 * Response DTO returning the hosted Stripe Checkout redirect URL and masked session ID.
 */
export interface LoungeCreateCheckoutResponseDto {
  checkoutUrl: string;
  sessionIdMasked: string;
}

/**
 * Request DTO for immediate post-Checkout verification (`POST /api/v1/lounge/billing/checkout/verify`).
 */
export interface LoungeVerifyCheckoutRequestDto {
  sessionId: string;
}

/**
 * Response DTO returning updated quota projection after synchronous Checkout verification.
 */
export interface LoungeVerifyCheckoutResponseDto {
  subscription: LoungeSubscription;
  verified: boolean;
  autoRefundedConflict?: boolean;
}

/**
 * Request DTO generating a deep-linked Stripe Customer Portal URL (`POST /api/v1/lounge/billing/portal`).
 */
export interface LoungeCreatePortalRequestDto {
  flow: LoungePortalFlow;
}

/**
 * Response DTO containing the single-use Stripe Customer Portal URL.
 */
export interface LoungeCreatePortalResponseDto {
  portalUrl: string;
}

/**
 * Detailed turn-bucket breakdown rendered inside Billing Tab 2 (`Subscription Management`).
 */
export interface LoungeQuotaBreakdownDto {
  dailyTurnQuota: number;
  dailyRemainingTurns: number;
  purchasedRemainingTurns: number;
  remainingChatTurns: number;
  activeLots: LoungeCreditLot[];
  nextDailyResetAt: string;
  consumptionOrder: readonly ['DAILY', 'LOT_FIFO'];
  phase2EuWithdrawalEligible?: boolean;
}

/**
 * Proactive non-intrusive reminder when an active ticket lot expires within 14 days.
 */
export interface LoungeExpiringLotWarningDto {
  hoursRemaining: number;
  expiringTurns: number;
  expiresAt: string;
}

/**
 * Detailed subscription and quota breakdown payload returned by `GET /api/v1/lounge/billing/subscription`.
 */
export interface LoungeSubscriptionDetailResponseDto {
  subscription: LoungeSubscription;
  quotaBreakdown: LoungeQuotaBreakdownDto;
  expiringSoonWarning?: LoungeExpiringLotWarningDto;
}

/**
 * Response DTO returning synchronized subscription state after resuming a cancel-scheduled subscription
 * (`POST /api/v1/lounge/billing/subscription/resume`).
 */
export interface LoungeResumeSubscriptionResponseDto {
  subscription: LoungeSubscription;
  resumed: boolean;
}

/**
 * Request DTO for Phase 2 EEA statutory 14-day electronic withdrawal (`POST /api/v1/lounge/billing/eu-withdrawal`).
 */
export interface LoungeEuWithdrawalRequestDto {
  targetType: 'SUBSCRIPTION' | 'CREDIT_LOT';
  targetId: string;
  confirmedWithdrawal: boolean;
}

/**
 * Response DTO confirming Phase 2 EEA withdrawal execution, Stripe refund, and in-app/Stripe confirmation channel.
 */
export interface LoungeEuWithdrawalResponseDto {
  withdrawnAt: string;
  refundId: string;
  refundedAmountMinor: number;
  currency: LoungeCurrency;
  revokedTurns: number;
  confirmationChannel: 'STRIPE_RECEIPT_AND_IN_APP';
  subscription: LoungeSubscription;
}

/**
 * Normalized Stripe Charge order record serialized by `GET /api/v1/lounge/billing/orders`.
 */
export interface LoungeBillingOrderItemDto {
  chargeId: string;
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'> | 'UNKNOWN';
  status: LoungeOrderStatus;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: LoungeCurrency;
  createdAt: string;
  receiptAvailable: boolean;
  remainingTurns?: number;
  initialTurns?: number;
  lotStatus?: LoungeCreditLotStatus;
  expiresAt?: string;
}

/**
 * Cursor-paginated purchase history response returned by `GET /api/v1/lounge/billing/orders`.
 */
export interface LoungeBillingOrdersResponseDto {
  orders: LoungeBillingOrderItemDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Response DTO returning an ownership-verified Stripe hosted receipt URL.
 */
export interface LoungeBillingReceiptResponseDto {
  receiptUrl: string;
}

export * from './imageAssets.utils';
