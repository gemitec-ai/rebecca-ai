/**
 * @fileoverview Admin user, event idempotency, Dashboard BFF DTOs, Copilot, and supporter models.
 */

import type { AssetStatus, PollData, PostStatus, UserStatus } from './bot.types';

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

