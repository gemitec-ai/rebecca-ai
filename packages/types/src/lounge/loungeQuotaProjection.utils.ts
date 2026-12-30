/**
 * @fileoverview Pure, non-mutating read-only projection of Private Lounge effective quotas and subscription state.
 * Shared across `lounge-backend` and `dashboard-backend` without introducing cross-app imports.
 */

import type { LoungeCreditLotDoc } from './loungeBilling.types';
import type {
  LoungeSubscriptionDoc,
  LoungeSubscriptionStatus,
  LoungeSubscriptionTier,
} from './loungeCore.types';

/** Default daily turn quota per Private Lounge tier. */
const EFFECTIVE_DAILY_QUOTA_BY_TIER = {
  FREE: 3,
  STANDARD: 50,
} as const;

/** Read-only effective subscription and quota projection computed against a reference timestamp. */
export interface EffectiveLoungeQuotaProjection {
  readonly tier: LoungeSubscriptionTier;
  readonly status: LoungeSubscriptionStatus;
  readonly cancelAtPeriodEnd: boolean;
  readonly dailyTurnQuota: number;
  readonly dailyRemainingTurns: number;
  readonly purchasedRemainingTurns: number;
  readonly remainingChatTurns: number;
  readonly earliestLotExpiresAt: string | null;
  readonly activeLots: LoungeCreditLotDoc[];
}

/** Computes effective daily turn quota for a tier and subscription status pair. */
function resolveProjectedDailyQuota(
  tier: LoungeSubscriptionTier,
  status: LoungeSubscriptionStatus,
): number {
  if (tier === 'STANDARD' && (status === 'ACTIVE' || status === 'CANCELING')) {
    return EFFECTIVE_DAILY_QUOTA_BY_TIER.STANDARD;
  }
  return EFFECTIVE_DAILY_QUOTA_BY_TIER.FREE;
}

/**
 * Projects a Private Lounge subscription's effective tier, status, daily remaining turns,
 * and unexpired credit lot sum at `now` WITHOUT mutating Firestore or issuing lazy writebacks.
 */
export function projectEffectiveLoungeQuota(
  sub: Pick<
    LoungeSubscriptionDoc,
    | 'tier'
    | 'status'
    | 'cancelAtPeriodEnd'
    | 'currentPeriodEnd'
    | 'dailyTurnQuota'
    | 'dailyRemainingTurns'
    | 'todaysConsumedDailyTurns'
    | 'nextDailyResetAt'
  >,
  lots: ReadonlyArray<LoungeCreditLotDoc>,
  now: Date = new Date(),
): EffectiveLoungeQuotaProjection {
  const nowMs = now.getTime();
  let tier: LoungeSubscriptionTier = sub.tier;
  let status: LoungeSubscriptionStatus = sub.status;
  let cancelAtPeriodEnd = sub.cancelAtPeriodEnd;
  let dailyTurnQuota = sub.dailyTurnQuota;
  let dailyRemainingTurns = sub.dailyRemainingTurns;

  const periodEndMs =
    sub.currentPeriodEnd === null ? Number.NaN : Date.parse(sub.currentPeriodEnd);
  if (status === 'CANCELING' && Number.isFinite(periodEndMs) && nowMs >= periodEndMs) {
    tier = 'FREE';
    status = 'CANCELED';
    cancelAtPeriodEnd = false;
    dailyTurnQuota = EFFECTIVE_DAILY_QUOTA_BY_TIER.FREE;
    dailyRemainingTurns = Math.max(0, dailyTurnQuota - sub.todaysConsumedDailyTurns);
  }

  const activeLots = lots
    .filter(
      (lot) =>
        lot.status === 'ACTIVE' &&
        lot.remainingTurns > 0 &&
        Date.parse(lot.expiresAt) > nowMs,
    )
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));

  const purchasedRemainingTurns = activeLots.reduce((sum, lot) => sum + lot.remainingTurns, 0);
  const earliestLotExpiresAt = activeLots.length > 0 ? activeLots[0].expiresAt : null;

  const resetDueMs = Date.parse(sub.nextDailyResetAt);
  if (!Number.isFinite(resetDueMs) || nowMs >= resetDueMs) {
    dailyTurnQuota = resolveProjectedDailyQuota(tier, status);
    dailyRemainingTurns = dailyTurnQuota;
  }

  return {
    tier,
    status,
    cancelAtPeriodEnd,
    dailyTurnQuota,
    dailyRemainingTurns,
    purchasedRemainingTurns,
    remainingChatTurns: dailyRemainingTurns + purchasedRemainingTurns,
    earliestLotExpiresAt,
    activeLots,
  };
}
