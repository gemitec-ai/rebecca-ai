/**
 * @rebecca/db/schema – Firestore collection identifiers and schema constants.
 *
 * DESIGN NOTE:
 * This file is purely declarative and contains ZERO imports from `@google-cloud/firestore`
 * or gRPC. It can be safely imported anywhere (including unit tests, middleware, or CLI tools)
 * without triggering gRPC initialization or runtime side effects.
 */

/** All Firestore collection identifiers used across the Rebecca AI system. */
export const COLLECTIONS = {
  /** Primary user documents: profiles, episodic buffers, working memory. */
  USERS: 'users',

  /** TTL-based raw conversation logs (5-year expiry). */
  CONVERSATION_LOGS: 'conversation_logs',

  /** TTL-based timeline post history (5-year expiry). */
  TIMELINE_HISTORY: 'timeline_history',

  /** Vector-indexed RAG memory entries per user. */
  RAG_MEMORIES: 'rag_memories',

  /**
   * Rate-limit counters (global daily, user daily, user per-minute).
   * Doc IDs follow the pattern: `global_<date>`, `user_<id>_<date>`, etc.
   */
  RATE_LIMITS: 'rate_limits',

  /**
   * System singleton documents.
   * Known doc IDs: `persona`, `x_api_state`.
   */
  SYSTEM: 'system',

  /**
   * System-wide statistics (e.g., daily active users).
   * Known doc IDs: `dau_<YYYY-MM-DD>`.
   */
  SYSTEM_STATS: 'system_stats',

  /**
   * Idempotency log: records mention tweet IDs that have been processed.
   * Doc ID = tweet ID.
   */
  PROCESSED_MENTIONS: 'processed_mentions',

  /**
   * Vector-indexed image asset metadata.
   * Doc ID = image hash (SHA-256 or similar).
   */
  IMAGES: 'images',

  /**
   * Tracks followers that have been through the onboarding pipeline.
   * Doc ID = follower's X user ID.
   */
  PROCESSED_FOLLOWERS: 'processed_followers',

  /**
   * Tracks the last list-interaction timestamp per user.
   * Doc ID = X user ID.
   */
  LIST_INTERACTION_HISTORY: 'list_interaction_history',

  /**
   * Authorized dashboard administrators for RBAC.
   * Doc ID = Firebase Auth UID.
   */
  ADMIN_USERS: 'admin_users',

  /**
   * Idempotency log: records Eventarc event IDs processed by Cloud Functions.
   * Doc ID = Eventarc eventId.
   */
  PROCESSED_EVENTS: 'processed_events',

  /**
   * Campaigns: Multi-day narrative event projects.
   * Doc ID = `camp_<timestamp>_<uuid>`.
   */
  CAMPAIGNS: 'campaigns',

  /**
   * Digital reward illustration catalog for tipping/sponsorships.
   * Doc ID = reward image UUID.
   */
  REWARD_IMAGES: 'reward_images',

  /**
   * Sponsor/Tipping transaction records and public credit source.
   * Doc ID = transaction UUID.
   */
  SUPPORT_TRANSACTIONS: 'support_transactions',

  /**
   * Isolated Private Lounge end-user profiles and scroll-verified consent records.
   * Doc ID = Firebase Auth UID (`uid`).
   */
  LOUNGE_USERS: 'lounge_users',

  /**
   * Isolated Private Lounge subscription tiers and daily chat quota states.
   * Doc ID = Firebase Auth UID (`uid`).
   */
  LOUNGE_SUBSCRIPTIONS: 'lounge_subscriptions',

  /**
   * Isolated Private Lounge single persistent conversation session per user.
   * Doc ID = Firebase Auth UID (`uid`, 1 persistent 1-on-1 session per registered Lounge user).
   */
  LOUNGE_SESSIONS: 'lounge_sessions',

  /**
   * Isolated Private Lounge chat turn history (user and assistant messages).
   * Doc ID = Message UUID.
   */
  LOUNGE_MESSAGES: 'lounge_messages',

  /**
   * Isolated Private Lounge episodic RAG memories (never written back to Public X memory).
   * Doc ID = Memory UUID.
   */
  LOUNGE_RAG_MEMORIES: 'lounge_rag_memories',

  /**
   * Isolated Private Lounge gallery items unlocked during chat sessions.
   * Doc ID = `<uid>_<assetId>`.
   */
  LOUNGE_GALLERY: 'lounge_gallery',

  /**
   * Isolated Private Lounge Stripe/webhook idempotency guard records.
   * Doc ID = Event UUID / Stripe Event ID.
   */
  LOUNGE_PROCESSED_EVENTS: 'lounge_processed_events',
  /**
   * Isolated Private Lounge promotional and paid turn credit lots (`welcome_{uid}` or `cs_...`).
   */
  LOUNGE_CREDIT_LOTS: 'lounge_credit_lots',
  /**
   * Isolated Private Lounge 180-day TTL operational quota mutation audit ledger.
   */
  LOUNGE_QUOTA_LEDGER: 'lounge_quota_ledger',
  /**
   * Non-PII HMAC anti-fraud grant registry preventing welcome/trial abuse across re-registrations.
   */
  LOUNGE_TRIAL_GRANTS: 'lounge_trial_grants',
  /**
   * Isolated Private Lounge user-uploaded WebP thumbnail ownership metadata (180-day TTL).
   */
  LOUNGE_ATTACHMENTS: 'lounge_attachments',
  /**
   * Isolated Private Lounge distributed UTC daily counters (e.g., `daily_signups_YYYY-MM-DD`, 30-day TTL).
   */
  LOUNGE_SYSTEM_COUNTERS: 'lounge_system_counters',
  /**
   * Persistent (non-TTL) Private Lounge runtime settings singleton (`global`).
   */
  LOUNGE_RUNTIME_SETTINGS: 'lounge_runtime_settings',
  /**
   * Admin-authored in-app Private Lounge announcements (Markdown body, severity, locale).
   */
  LOUNGE_ANNOUNCEMENTS: 'lounge_announcements',
  /**
   * Per-user read receipts for Private Lounge announcements (`${uid}_${announcementId}`).
   */
  LOUNGE_ANNOUNCEMENT_READS: 'lounge_announcement_reads',
} as const;

/** Union type of all canonical Firestore collection names managed by `@rebecca/db`. */
export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

// ---------------------------------------------------------------------------
// Database Model Types (Physical Firestore Document Schemas)
// ---------------------------------------------------------------------------

import type {
  AssetStatus,
  FollowerListStatus,
  AdminUser,
  ProcessedEvent,
  FirestoreUser,
  RagMemory,
  RawConversationLog,
  PostType,
  PollVotingStatus,
  PollResultStatus,
  PollOption,
  PollData,
  TimelinePost,
  CampaignStatus,
  SlotTimePeriod,
  CampaignSlotStatus,
  CampaignSlot,
  CampaignDoc,
  CampaignDocWithId,
  RewardImageDoc,
  SupportTransactionDoc,
  SupportTier,
  SupportTransactionStatus,
  CreditVisibility,
} from '@rebecca/types';

export type {
  AdminUser,
  ProcessedEvent,
  FirestoreUser,
  RagMemory,
  RawConversationLog,
  PostType,
  PollVotingStatus,
  PollResultStatus,
  PollOption,
  PollData,
  TimelinePost,
  CampaignStatus,
  SlotTimePeriod,
  CampaignSlotStatus,
  CampaignSlot,
  CampaignDoc,
  CampaignDocWithId,
  RewardImageDoc,
  SupportTransactionDoc,
  SupportTier,
  SupportTransactionStatus,
  CreditVisibility,
};

/** Rate-limit tracking document for a user within a time window. */
export interface RateLimitDoc {
  count: number;
}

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

export type {
  ConversationLogEntry,
  UserCoreProfile,
  LoungeAccountStatus,
  LoungeAdminAnnouncementItemDto,
  LoungeAdminAnnouncementListResponseDto,
  LoungeAdminSignupCapSettingsDto,
  LoungeAdminSuspendRequestDto,
  LoungeAdminUnsuspendRequestDto,
  LoungeAdminUserDetailDto,
  LoungeAdminUserListResponseDto,
  LoungeAdminUserStatusFilter,
  LoungeAdminUserSummaryDto,
  LoungeAdminUserTierFilter,
  LoungeAnnouncementContentLocale,
  LoungeAnnouncementDoc,
  LoungeAnnouncementItemDto,
  LoungeAnnouncementListResponseDto,
  LoungeAnnouncementReadDoc,
  LoungeAnnouncementSeverity,
  LoungeAnnouncementSourceLocale,
  LoungeAnnouncementTranslation,
  LoungeAnnouncementTranslations,
  LoungeAttachmentDoc,
  LoungeCreateAnnouncementRequestDto,
  LoungeTranslateAnnouncementRequestDto,
  LoungeTranslateAnnouncementResponseDto,
  LoungeCreditCurrency,
  LoungeCreditLot,
  LoungeCreditLotDoc,
  LoungeCreditLotStatus,
  LoungeCurrency,
  LoungeDeleteAccountRequestDto,
  LoungeEmotionState,
  LoungeGalleryItemDoc,
  LoungeInternalSuspendRequestDto,
  LoungeInternalSuspensionActionResponseDto,
  LoungeInternalUnsuspendRequestDto,
  LoungeLanguage,
  LoungeMarkAnnouncementsReadRequestDto,
  LoungeMarkAnnouncementsReadResponseDto,
  LoungeMemoryCategory,
  LoungeMessageDoc,
  LoungeOrderStatus,
  LoungePortalFlow,
  LoungePrivateMemorySnapshot,
  LoungeProcessedEventDoc,
  LoungeProductId,
  LoungePublicXMemorySnapshot,
  LoungeQuotaDeltaType,
  LoungeQuotaLedgerDoc,
  LoungeRagMemoryDoc,
  LoungeRuntimeSettingsDoc,
  LoungeSafetySignal,
  LoungeSafetyState,
  LoungeSenderRole,
  LoungeSessionDoc,
  LoungeSubscription,
  LoungeSubscriptionDoc,
  LoungeSubscriptionStatus,
  LoungeSubscriptionTier,
  LoungeSupportRegionHint,
  LoungeSupportResourceDirective,
  LoungeSuspensionCategory,
  LoungeSuspensionSource,
  LoungeSuspensionSubscriptionAction,
  LoungeSystemCounterDoc,
  LoungeTokenUsage,
  LoungeTrialGrantDoc,
  LoungeUnreadAnnouncementsResponseDto,
  LoungeUpdateAnnouncementRequestDto,
  LoungeUser,
  LoungeUserDisclaimerConsent,
  LoungeUserDoc,
  UpdateLoungeAdminSignupCapRequestDto,
} from '@rebecca/types';
export {
  toPublicLoungeAnnouncement,
  toPublicLoungeCreditLot,
  toPublicLoungeSession,
  toPublicLoungeSubscription,
} from '@rebecca/types';

