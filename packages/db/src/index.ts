/**
 * @rebecca/db – Collection names, Firestore converters, and typed collection references.
 *
 * DESIGN PRINCIPLES:
 *  - Zero initialisation: this package never calls `new Firestore()`.
 *    The caller (app layer) owns the Firestore instance and passes it in.
 *  - Single source of truth for collection name strings.
 *    Eliminating magic string literals prevents typos and eases renames.
 *  - Full type-safety via FirestoreDataConverter<T>.
 *    Every read/write goes through a converter, so TypeScript catches
 *    mismatches at compile time rather than at runtime.
 *  - Timestamp ↔ ISO-string bridge:
 *    `@rebecca/types` exposes Firestore-agnostic ISO strings for fields
 *    that are stored as Firestore Timestamps on disk (expireAt, lastUsedAt,
 *    lastInteractionAt).  Converters handle the translation transparently.
 */

import type { Firestore } from '@google-cloud/firestore';
import type { ProcessedEvent } from '@rebecca/types';
import { COLLECTIONS, type RewardImageDoc, type SupportTransactionDoc } from './schema';
import { makePassThroughConverter } from './converters/converter.helpers';
import {
  adminUserConverter,
  campaignDocConverter,
  conversationLogConverter,
  imageDocConverter,
  listInteractionConverter,
  personaConverter,
  processedFollowerConverter,
  ragMemoryConverter,
  rateLimitConverter,
  timelinePostConverter,
  userConverter,
} from './converters/bot.converters';
import {
  loungeAnnouncementConverter,
  loungeAnnouncementReadConverter,
  loungeAttachmentConverter,
  loungeCreditLotConverter,
  loungeGalleryConverter,
  loungeMessageConverter,
  loungeProcessedEventConverter,
  loungeQuotaLedgerConverter,
  loungeRagMemoryConverter,
  loungeRuntimeSettingsConverter,
  loungeSessionConverter,
  loungeSubscriptionConverter,
  loungeSystemCounterConverter,
  loungeTrialGrantConverter,
  loungeUserConverter,
} from './converters/lounge.converters';

// ---------------------------------------------------------------------------
// Public API: getCollections()
// ---------------------------------------------------------------------------

/**
 * Returns a map of fully-typed Firestore CollectionReferences, each bound
 * to the appropriate data converter.
 *
 * Usage:
 * ```ts
 * const db = new Firestore({ projectId });
 * const { users, conversationLogs, images } = getCollections(db);
 *
 * // Read – fully typed
 * const snap = await users.doc(userId).get();
 * const user: FirestoreUser = snap.data()!;
 *
 * // Write – type-checked against FirestoreUser
 * await users.doc(userId).set(newUser, { merge: true });
 * ```
 *
 * @param db - A live Firestore instance, provided by the application layer.
 * @returns An object containing typed collection references for the database.
 */
export function getCollections(db: Firestore) {
  return {
    /** Typed user documents. */
    users: db
      .collection(COLLECTIONS.USERS)
      .withConverter(userConverter),

    /** Typed raw conversation log documents (5-year TTL). */
    conversationLogs: db
      .collection(COLLECTIONS.CONVERSATION_LOGS)
      .withConverter(conversationLogConverter),

    /** Typed timeline post history documents (5-year TTL). */
    timelineHistory: db
      .collection(COLLECTIONS.TIMELINE_HISTORY)
      .withConverter(timelinePostConverter),

    /** Typed RAG memory documents with vector embeddings. */
    ragMemories: db
      .collection(COLLECTIONS.RAG_MEMORIES)
      .withConverter(ragMemoryConverter),

    /** Typed image asset metadata documents with vector embeddings. */
    images: db
      .collection(COLLECTIONS.IMAGES)
      .withConverter(imageDocConverter),

    /** Typed processed-follower idempotency documents. */
    processedFollowers: db
      .collection(COLLECTIONS.PROCESSED_FOLLOWERS)
      .withConverter(processedFollowerConverter),

    /** Typed list-interaction history documents. */
    listInteractionHistory: db
      .collection(COLLECTIONS.LIST_INTERACTION_HISTORY)
      .withConverter(listInteractionConverter),

    /**
     * Pass-through rate-limit counter documents.
     * Doc IDs use patterns such as `global_<date>`, `user_<id>_<date>`, etc.
     */
    rateLimits: db
      .collection(COLLECTIONS.RATE_LIMITS)
      .withConverter(rateLimitConverter),

    /**
     * Pass-through system singleton documents.
     * Known doc IDs: `persona`, `x_api_state`.
     */
    system: db
      .collection(COLLECTIONS.SYSTEM)
      .withConverter(personaConverter),

    /**
     * Pass-through system statistics documents.
     * Known doc IDs: `dau_<YYYY-MM-DD>`.
     */
    systemStats: db
      .collection(COLLECTIONS.SYSTEM_STATS)
      .withConverter(makePassThroughConverter<Record<string, unknown>>()),

    /**
     * Pass-through processed-mention idempotency documents.
     * Doc ID = tweet ID.
     */
    processedMentions: db
      .collection(COLLECTIONS.PROCESSED_MENTIONS)
      .withConverter(makePassThroughConverter<Record<string, unknown>>()),

    /**
     * Validated admin users documents for RBAC.
     * Doc ID = Firebase Auth UID.
     */
    adminUsers: db
      .collection(COLLECTIONS.ADMIN_USERS)
      .withConverter(adminUserConverter),

    /**
     * Pass-through processed Eventarc events idempotency documents.
     * Doc ID = Eventarc eventId.
     */
    processedEvents: db
      .collection(COLLECTIONS.PROCESSED_EVENTS)
      .withConverter(makePassThroughConverter<ProcessedEvent>()),

    /**
     * Typed campaign narrative event documents.
     * Doc ID = `camp_<timestamp>_<uuid>`.
     */
    campaigns: db
      .collection(COLLECTIONS.CAMPAIGNS)
      .withConverter(campaignDocConverter),

    /**
     * Pass-through reward image documents.
     * Doc ID = reward image UUID.
     */
    rewardImages: db
      .collection(COLLECTIONS.REWARD_IMAGES)
      .withConverter(makePassThroughConverter<RewardImageDoc>()),

    /** Typed support & tipping transaction documents (`support_transactions`). */
    supportTransactions: db
      .collection(COLLECTIONS.SUPPORT_TRANSACTIONS)
      .withConverter(makePassThroughConverter<SupportTransactionDoc>()),

    /** Typed isolated Private Lounge user profile documents (`lounge_users`). */
    loungeUsers: db
      .collection(COLLECTIONS.LOUNGE_USERS)
      .withConverter(loungeUserConverter),

    /** Typed isolated Private Lounge subscription & quota documents (`lounge_subscriptions`). */
    loungeSubscriptions: db
      .collection(COLLECTIONS.LOUNGE_SUBSCRIPTIONS)
      .withConverter(loungeSubscriptionConverter),

    /** Typed isolated Private Lounge session documents (`lounge_sessions`). */
    loungeSessions: db
      .collection(COLLECTIONS.LOUNGE_SESSIONS)
      .withConverter(loungeSessionConverter),

    /** Typed isolated Private Lounge chat message documents (`lounge_messages`). */
    loungeMessages: db
      .collection(COLLECTIONS.LOUNGE_MESSAGES)
      .withConverter(loungeMessageConverter),

    /** Typed isolated Private Lounge RAG memory documents (`lounge_rag_memories`). */
    loungeRagMemories: db
      .collection(COLLECTIONS.LOUNGE_RAG_MEMORIES)
      .withConverter(loungeRagMemoryConverter),

    /** Typed isolated Private Lounge gallery illustration documents (`lounge_gallery`). */
    loungeGallery: db
      .collection(COLLECTIONS.LOUNGE_GALLERY)
      .withConverter(loungeGalleryConverter),

    /** Typed isolated Private Lounge event idempotency documents (`lounge_processed_events`). */
    loungeProcessedEvents: db
      .collection(COLLECTIONS.LOUNGE_PROCESSED_EVENTS)
      .withConverter(loungeProcessedEventConverter),
    /** Typed isolated Private Lounge credit lot documents (`lounge_credit_lots`). */
    loungeCreditLots: db
      .collection(COLLECTIONS.LOUNGE_CREDIT_LOTS)
      .withConverter(loungeCreditLotConverter),
    /** Typed isolated Private Lounge 180-day TTL quota ledger documents (`lounge_quota_ledger`). */
    loungeQuotaLedger: db
      .collection(COLLECTIONS.LOUNGE_QUOTA_LEDGER)
      .withConverter(loungeQuotaLedgerConverter),
    /** Typed non-PII HMAC anti-fraud trial/welcome grant records (`lounge_trial_grants`). */
    loungeTrialGrants: db
      .collection(COLLECTIONS.LOUNGE_TRIAL_GRANTS)
      .withConverter(loungeTrialGrantConverter),
    /** Typed isolated Private Lounge user attachment ownership records (`lounge_attachments`). */
    loungeAttachments: db
      .collection(COLLECTIONS.LOUNGE_ATTACHMENTS)
      .withConverter(loungeAttachmentConverter),
    /** Typed isolated Private Lounge distributed UTC daily counters (`lounge_system_counters`). */
    loungeSystemCounters: db
      .collection(COLLECTIONS.LOUNGE_SYSTEM_COUNTERS)
      .withConverter(loungeSystemCounterConverter),
    /** Typed persistent (non-TTL) Private Lounge runtime settings (`lounge_runtime_settings`). */
    loungeRuntimeSettings: db
      .collection(COLLECTIONS.LOUNGE_RUNTIME_SETTINGS)
      .withConverter(loungeRuntimeSettingsConverter),
    /** Typed admin-authored Private Lounge announcements (`lounge_announcements`). */
    loungeAnnouncements: db
      .collection(COLLECTIONS.LOUNGE_ANNOUNCEMENTS)
      .withConverter(loungeAnnouncementConverter),
    /** Typed per-user announcement read receipts (`lounge_announcement_reads`). */
    loungeAnnouncementReads: db
      .collection(COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS)
      .withConverter(loungeAnnouncementReadConverter),
  } as const;
}

/** Type alias for the return value of `getCollections`. */
export type DbCollections = ReturnType<typeof getCollections>;

export * from './converters/bot.converters';
export * from './converters/lounge.converters';
export * from './loungeScopedDb.helpers';
export * from './schema';
