/**
 * @fileoverview Admin Dashboard Private Lounge account management and suspension control DTOs.
 */

import type { LoungeCreditLot } from './loungeBilling.types';
import type {
  LoungeAccountStatus,
  LoungeSubscriptionStatus,
  LoungeSubscriptionTier,
  LoungeSuspensionCategory,
  LoungeSuspensionSource,
  LoungeSuspensionSubscriptionAction,
} from './loungeCore.types';
import type { LoungePaginatedResponseDto } from './loungeSession.types';

/** Maximum character count permitted for an internal suspension reason note. */
export const LOUNGE_SUSPENSION_REASON_MAX_LENGTH = 300;

/** Default bounded hold window (days) applied to `DISPUTE_HOLD` and `COMPLIANCE_INVESTIGATION` suspensions. */
export const LOUNGE_DELETION_HOLD_DAYS = 90;

/** Filter status options accepted by `GET /api/v1/lounge/users`. */
export type LoungeAdminUserStatusFilter = 'ALL' | LoungeAccountStatus;

/** Filter tier options accepted by `GET /api/v1/lounge/users`. */
export type LoungeAdminUserTierFilter = 'ALL' | LoungeSubscriptionTier;

/**
 * Privacy-minimized Private Lounge account summary row returned to the Admin Dashboard.
 * Excludes Stripe IDs, card data, chat transcripts, Dreaming profiles, RAG memories, and images.
 */
export interface LoungeAdminUserSummaryDto {
  uid: string;
  xHandle: string;
  displayName: string;
  avatarUrl: string;
  status: LoungeAccountStatus;
  suspensionCategory?: LoungeSuspensionCategory;
  suspensionSource?: LoungeSuspensionSource;
  tier: LoungeSubscriptionTier;
  subscriptionStatus: LoungeSubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  /** ISO 8601 billing period end, or `null` when the user has never held a subscription (`NONE`). */
  currentPeriodEnd: string | null;
  dailyRemainingTurns: number;
  dailyTurnQuota: number;
  purchasedRemainingTurns: number;
  remainingChatTurns: number;
  earliestLotExpiresAt: string | null;
  trialTicketUsed: boolean;
  unlockedGalleryCount: number;
  createdAt: string;
  lastLoginAt: string;
}

/**
 * Detailed Private Lounge account payload rendered inside the Admin Dashboard Right Drawer.
 * Includes sanitized credit lot records and server-only suspension audit metadata.
 */
export interface LoungeAdminUserDetailDto extends LoungeAdminUserSummaryDto {
  activeLots: LoungeCreditLot[];
  historicalLots: LoungeCreditLot[];
  suspendedAt?: string;
  suspendedBy?: string;
  suspensionReason?: string;
  deletionHoldUntil?: string;
}

/** Paginated Admin Dashboard Private Lounge account list envelope. */
export interface LoungeAdminUserListResponseDto
  extends LoungePaginatedResponseDto<LoungeAdminUserSummaryDto> {
  /** True when a fallback search scan hit its bounded safety ceiling before matching all accounts. */
  searchTruncated?: boolean;
}

/** Request payload sent to Admin BFF `POST /api/v1/lounge/users/:uid/suspend`. */
export interface LoungeAdminSuspendRequestDto {
  suspensionCategory: LoungeSuspensionCategory;
  subscriptionAction: LoungeSuspensionSubscriptionAction;
  reason?: string;
}

/** Internal OIDC request payload forwarded from Admin BFF to Lounge BFF suspend endpoint. */
export interface LoungeInternalSuspendRequestDto extends LoungeAdminSuspendRequestDto {
  adminUid: string;
}

/** Request payload sent to Admin BFF `POST /api/v1/lounge/users/:uid/unsuspend`. */
export interface LoungeAdminUnsuspendRequestDto {
  confirmDisputeOverride?: boolean;
}

/** Internal OIDC request payload forwarded from Admin BFF to Lounge BFF unsuspend endpoint. */
export interface LoungeInternalUnsuspendRequestDto extends LoungeAdminUnsuspendRequestDto {
  adminUid: string;
}

/** Outcome payload returned by internal Lounge suspend/unsuspend endpoints. */
export interface LoungeInternalSuspensionActionResponseDto {
  uid: string;
  status: LoungeAccountStatus;
  alreadyApplied: boolean;
  suspendedAt?: string;
  suspendedBy?: string;
  suspensionCategory?: LoungeSuspensionCategory;
  suspensionSource?: LoungeSuspensionSource;
  suspensionReason?: string;
  deletionHoldUntil?: string;
  subscriptionStatus?: LoungeSubscriptionStatus;
  cancelAtPeriodEnd?: boolean;
}

/** Admin Dashboard representation of persistent global daily sign-up cap settings and today's count. */
export interface LoungeAdminSignupCapSettingsDto {
  /** Admin override stored in Firestore (`null` = env default, `0` = paused, `1..100000` = override). */
  overrideCap: number | null;
  /** Number of new sign-ups recorded for `dateUtc` in `lounge_system_counters`. */
  todaySignupCount: number;
  /** UTC calendar date (`YYYY-MM-DD`) corresponding to `todaySignupCount`. */
  dateUtc: string;
  /** ISO 8601 timestamp of the last override update, or `null` if never overridden. */
  updatedAt: string | null;
  /** Firebase Auth UID of the admin who last updated the override, or `null` if never overridden. */
  updatedBy: string | null;
}

/** Request payload for updating `lounge_runtime_settings/global`. */
export interface UpdateLoungeAdminSignupCapRequestDto {
  /** `null` resets to env default; `0` pauses new sign-ups; `1..100000` sets an explicit daily cap. */
  globalDailySignupCap: number | null;
}
