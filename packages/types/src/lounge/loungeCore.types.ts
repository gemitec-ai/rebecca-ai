/**
 * @fileoverview Core Rebecca Private Lounge domain enums, constants, user/subscription docs, and system counter types.
 */

import type { ConversationLogEntry, UserCoreProfile } from '../bot.types';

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
 * Canonical 9 dialogue languages supported across the platform.
 */
export type DialogueLanguage = 'ja' | 'en' | 'de' | 'pt' | 'es' | 'zh-HK' | 'vi' | 'th' | 'ko';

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
  'ko',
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

/** Machine-readable error code emitted when an operation is blocked for a suspended account. */
export const LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED = 'ACCOUNT_SUSPENDED' as const;

/** Machine-readable error code emitted when an operation is blocked because the account is being deleted. */
export const LOUNGE_ERROR_CODE_ACCOUNT_DELETING = 'ACCOUNT_DELETING' as const;

/** Machine-readable error code emitted when self-deletion is temporarily held for dispute/compliance preservation. */
export const LOUNGE_ERROR_CODE_ACCOUNT_DELETION_HELD = 'ACCOUNT_DELETION_HELD' as const;

/** Operational classification describing why a Private Lounge account was suspended. */
export type LoungeSuspensionCategory =
  | 'TOS_VIOLATION'
  | 'DISPUTE_HOLD'
  | 'COMPLIANCE_INVESTIGATION';

/** Originator of a Private Lounge account suspension event. */
export type LoungeSuspensionSource = 'ADMIN' | 'STRIPE_DISPUTE';

/** Stripe subscription cancellation strategy applied when an administrator suspends a user. */
export type LoungeSuspensionSubscriptionAction =
  | 'cancel_at_period_end'
  | 'cancel_immediately';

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

/** Machine-readable error code emitted when a requested message ID is malformed, missing, or not owned by the caller. */
export const LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND =
  'MESSAGE_NOT_FOUND' as const;

/** Machine-readable error code emitted when attempting to delete a non-`USER` (`ASSISTANT` or `SYSTEM`) message. */
export const LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN =
  'MESSAGE_DELETE_FORBIDDEN' as const;

/** Machine-readable error code emitted when message deletion conflicts with an active in-flight chat turn. */
export const LOUNGE_ERROR_CODE_TURN_IN_PROGRESS =
  'TURN_IN_PROGRESS' as const;

/** Machine-readable error code emitted when new paid purchases and subscription resumes are paused. */
export const LOUNGE_ERROR_CODE_NEW_PURCHASES_PAUSED =
  'NEW_PURCHASES_PAUSED' as const;

/** Machine-readable error code emitted when the global daily new sign-up cap is reached or paused (`0`). */
export const LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED =
  'DAILY_SIGNUP_CAP_REACHED' as const;

/** Machine-readable error code emitted when direct origin access bypasses the configured edge secret header. */
export const LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED =
  'EDGE_AUTH_REQUIRED' as const;

/** Maximum allowed value for the configurable global daily new sign-up cap override. */
export const LOUNGE_DAILY_SIGNUP_CAP_MAX = 100_000 as const;

/** Singleton Firestore document ID holding persistent Private Lounge runtime settings. */
export const LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID = 'global' as const;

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
  /** Safe client-facing category explaining why the account is suspended (internal notes stripped). */
  suspensionCategory?: LoungeSuspensionCategory;
  /** True when the account is suspended due to a Stripe payment dispute or dispute hold. */
  isDisputeSuspension?: boolean;
  /** True when self-service account withdrawal is temporarily held for dispute/compliance evidence preservation. */
  deletionHeld?: boolean;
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
  /** ISO 8601 timestamp when the account transitioned into `SUSPENDED`. Server-only. */
  suspendedAt?: string;
  /** Admin Firebase UID or `'SYSTEM'` that triggered the suspension. Server-only. */
  suspendedBy?: string;
  /** Originator (`ADMIN` or `STRIPE_DISPUTE`) of the active suspension. Server-only. */
  suspensionSource?: LoungeSuspensionSource;
  /** Internal operational note (max 300 chars; must never contain PII or private chat text). Server-only. */
  suspensionReason?: string;
  /** Optional ISO 8601 bounded hold deadline for `DISPUTE_HOLD` / `COMPLIANCE_INVESTIGATION`. Server-only. */
  deletionHoldUntil?: string;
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
  /** Subscription billing period end derived from `subscription.items.data[0].current_period_end`, or `null` for never-subscribed (`NONE`) accounts. */
  currentPeriodEnd: string | null;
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
 * Distributed UTC daily counter stored in `lounge_system_counters` (e.g., `daily_signups_YYYY-MM-DD`).
 * Enforces cross-instance capacity caps atomically inside Firestore transactions with a 30-day TTL.
 */
export interface LoungeSystemCounterDoc {
  /** Document ID matching the scoped counter key (e.g., `daily_signups_2026-12-26`). */
  id: string;
  /** UTC calendar date in `YYYY-MM-DD` format. */
  dateUtc: string;
  /** Non-negative integer count recorded for `dateUtc`. */
  count: number;
  /** ISO 8601 timestamp of the most recent transactional increment. */
  updatedAt: string;
  /** ISO 8601 expiration timestamp for Firestore TTL cleanup (30 days after update). */
  expireAt: string;
}

/**
 * Persistent (non-TTL) Private Lounge runtime settings singleton (`lounge_runtime_settings/global`).
 * Enables instant cross-instance admin overrides without Cloud Run redeployment.
 */
export interface LoungeRuntimeSettingsDoc {
  /** Singleton document ID (`'global'`). */
  id: string;
  /**
   * Optional daily new sign-up cap override (`null` = fall back to env var, `0` = pause new sign-ups,
   * `1..100000` = explicit daily limit).
   */
  globalDailySignupCap: number | null;
  /** ISO 8601 timestamp of the most recent admin update. */
  updatedAt: string;
  /** Firebase Auth UID of the administrator who last updated this record. */
  updatedBy: string;
}
