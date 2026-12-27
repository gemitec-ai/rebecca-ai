import type { Firestore, Transaction } from '@google-cloud/firestore';
import type { DbCollections } from '@rebecca/db';
import type {
  LoungeInternalSuspensionActionResponseDto,
  LoungeSubscriptionDoc,
  LoungeSuspensionCategory,
  LoungeSuspensionSubscriptionAction,
  LoungeUserDoc,
} from '@rebecca/types';
import { LoungeConflictError, LoungeNotFoundError } from '../../../utils/errors';
import { LOUNGE_DAILY_QUOTA_BY_TIER } from '../../billing/domain/loungeCatalog.constants';

/**
 * Current user and optional subscription snapshot loaded before Stripe mutations.
 */
export interface LoungeInternalAdminAccountSnapshot {
  readonly user: LoungeUserDoc;
  readonly subscription?: LoungeSubscriptionDoc;
}

/**
 * Transactional parameters for transitioning a Private Lounge account into `SUSPENDED`.
 */
export interface ApplyLoungeSuspensionParams {
  readonly adminUid: string;
  readonly suspensionCategory: LoungeSuspensionCategory;
  readonly subscriptionAction: LoungeSuspensionSubscriptionAction;
  readonly reason?: string;
  readonly stoppedStripe: boolean;
  readonly nowIso: string;
  readonly deletionHoldUntil?: string;
}

/**
 * Transactional parameters for restoring a `SUSPENDED` Private Lounge account to `ACTIVE`.
 */
export interface ApplyLoungeUnsuspensionParams {
  readonly adminUid: string;
  readonly confirmDisputeOverride?: boolean;
  readonly nowIso: string;
}

/**
 * Persistence boundary encapsulating Firestore reads and atomic suspension transactions
 * for OIDC-protected internal admin operations on `lounge-backend`.
 */
export interface ILoungeInternalAdminRepository {
  /**
   * Loads the current user document and optional subscription document without mutating state.
   */
  findAccountSnapshot(uid: string): Promise<LoungeInternalAdminAccountSnapshot | null>;
  /**
   * Atomically transitions the user document to `SUSPENDED` and reflects any Stripe
   * cancellation in the subscription document.
   *
   * @throws LoungeNotFoundError When the target user document does not exist.
   * @throws LoungeConflictError When the target user is currently in `DELETING` state.
   */
  applySuspensionTransaction(
    uid: string,
    params: ApplyLoungeSuspensionParams,
  ): Promise<LoungeInternalSuspensionActionResponseDto>;
  /**
   * Atomically restores a `SUSPENDED` user document to `ACTIVE` without extending any
   * 60-day `lounge_credit_lots.expiresAt` timestamps.
   *
   * @throws LoungeNotFoundError When the target user document does not exist.
   * @throws LoungeConflictError When the user is `DELETING` or a `STRIPE_DISPUTE` suspension
   *   lacks explicit `confirmDisputeOverride`.
   */
  applyUnsuspensionTransaction(
    uid: string,
    params: ApplyLoungeUnsuspensionParams,
  ): Promise<LoungeInternalSuspensionActionResponseDto>;
}

function buildRestoredActiveUser(user: LoungeUserDoc, nowIso: string): LoungeUserDoc {
  return {
    uid: user.uid,
    xUserId: user.xUserId,
    xHandle: user.xHandle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    status: 'ACTIVE',
    language: user.language,
    timezone: user.timezone,
    onboardingCompleted: user.onboardingCompleted,
    disclaimerConsent: user.disclaimerConsent,
    ...(user.countryCode !== undefined ? { countryCode: user.countryCode } : {}),
    ...(user.isEeaResident !== undefined ? { isEeaResident: user.isEeaResident } : {}),
    ...(user.preferredCurrency !== undefined
      ? { preferredCurrency: user.preferredCurrency }
      : {}),
    ...(user.coreProfile !== undefined ? { coreProfile: user.coreProfile } : {}),
    ...(user.episodicBuffer !== undefined ? { episodicBuffer: user.episodicBuffer } : {}),
    ...(user.lastDreamedAt !== undefined ? { lastDreamedAt: user.lastDreamedAt } : {}),
    ...(user.unlockedGalleryCount !== undefined
      ? { unlockedGalleryCount: user.unlockedGalleryCount }
      : {}),
    createdAt: user.createdAt,
    updatedAt: nowIso,
    lastLoginAt: user.lastLoginAt,
  };
}

/**
 * Firestore repository implementing atomic account suspension and unsuspension transactions.
 */
export class LoungeInternalAdminRepository implements ILoungeInternalAdminRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<DbCollections, 'loungeUsers' | 'loungeSubscriptions'>,
  ) {}

  /** @inheritdoc */
  public async findAccountSnapshot(
    uid: string,
  ): Promise<LoungeInternalAdminAccountSnapshot | null> {
    const userRef = this.collections.loungeUsers.doc(uid);
    const subRef = this.collections.loungeSubscriptions.doc(uid);
    const [userSnap, subSnap] = await Promise.all([userRef.get(), subRef.get()]);
    const user = userSnap.data();
    if (!userSnap.exists || !user) {
      return null;
    }
    const subscription = subSnap.exists ? subSnap.data() : undefined;
    return subscription !== undefined ? { user, subscription } : { user };
  }

  /** @inheritdoc */
  public async applySuspensionTransaction(
    uid: string,
    params: ApplyLoungeSuspensionParams,
  ): Promise<LoungeInternalSuspensionActionResponseDto> {
    const userRef = this.collections.loungeUsers.doc(uid);
    const subRef = this.collections.loungeSubscriptions.doc(uid);

    return this.firestore.runTransaction(
      async (tx: Transaction): Promise<LoungeInternalSuspensionActionResponseDto> => {
        const [userSnap, subSnap] = await Promise.all([tx.get(userRef), tx.get(subRef)]);
        const user = userSnap.data();
        if (!userSnap.exists || !user) {
          throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
        }
        if (user.status === 'DELETING') {
          throw new LoungeConflictError(
            'Cannot suspend an account that is currently being deleted',
          );
        }
        const sub = subSnap.exists ? subSnap.data() : undefined;

        if (user.status === 'SUSPENDED' && !params.stoppedStripe) {
          return {
            uid,
            status: 'SUSPENDED',
            alreadyApplied: true,
            ...(user.suspendedAt !== undefined ? { suspendedAt: user.suspendedAt } : {}),
            ...(user.suspendedBy !== undefined ? { suspendedBy: user.suspendedBy } : {}),
            ...(user.suspensionCategory !== undefined
              ? { suspensionCategory: user.suspensionCategory }
              : {}),
            ...(user.suspensionSource !== undefined
              ? { suspensionSource: user.suspensionSource }
              : {}),
            ...(user.suspensionReason !== undefined
              ? { suspensionReason: user.suspensionReason }
              : {}),
            ...(user.deletionHoldUntil !== undefined
              ? { deletionHoldUntil: user.deletionHoldUntil }
              : {}),
            ...(sub
              ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd }
              : {}),
          };
        }

        const nextUser: LoungeUserDoc = {
          uid: user.uid,
          xUserId: user.xUserId,
          xHandle: user.xHandle,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          status: 'SUSPENDED',
          language: user.language,
          timezone: user.timezone,
          onboardingCompleted: user.onboardingCompleted,
          disclaimerConsent: user.disclaimerConsent,
          ...(user.countryCode !== undefined ? { countryCode: user.countryCode } : {}),
          ...(user.isEeaResident !== undefined ? { isEeaResident: user.isEeaResident } : {}),
          ...(user.preferredCurrency !== undefined
            ? { preferredCurrency: user.preferredCurrency }
            : {}),
          ...(user.coreProfile !== undefined ? { coreProfile: user.coreProfile } : {}),
          ...(user.episodicBuffer !== undefined ? { episodicBuffer: user.episodicBuffer } : {}),
          ...(user.lastDreamedAt !== undefined ? { lastDreamedAt: user.lastDreamedAt } : {}),
          ...(user.unlockedGalleryCount !== undefined
            ? { unlockedGalleryCount: user.unlockedGalleryCount }
            : {}),
          suspendedAt:
            user.status === 'SUSPENDED' && user.suspendedAt ? user.suspendedAt : params.nowIso,
          suspendedBy: params.adminUid,
          suspensionCategory: params.suspensionCategory,
          suspensionSource: 'ADMIN',
          ...(params.reason !== undefined ? { suspensionReason: params.reason } : {}),
          ...(params.deletionHoldUntil !== undefined
            ? { deletionHoldUntil: params.deletionHoldUntil }
            : {}),
          createdAt: user.createdAt,
          updatedAt: params.nowIso,
          lastLoginAt: user.lastLoginAt,
        };
        tx.set(userRef, nextUser);

        let nextSubStatus = sub?.status;
        let nextCancelAtPeriodEnd = sub?.cancelAtPeriodEnd;
        if (sub && params.stoppedStripe) {
          const updatedSub: LoungeSubscriptionDoc =
            params.subscriptionAction === 'cancel_immediately'
              ? {
                  ...sub,
                  tier: 'FREE',
                  status: 'CANCELED',
                  cancelAtPeriodEnd: false,
                  dailyTurnQuota: LOUNGE_DAILY_QUOTA_BY_TIER.FREE,
                  dailyRemainingTurns: Math.max(
                    0,
                    LOUNGE_DAILY_QUOTA_BY_TIER.FREE - sub.todaysConsumedDailyTurns,
                  ),
                  remainingChatTurns:
                    Math.max(0, LOUNGE_DAILY_QUOTA_BY_TIER.FREE - sub.todaysConsumedDailyTurns) +
                    sub.purchasedRemainingTurns,
                  updatedAt: params.nowIso,
                }
              : {
                  ...sub,
                  status: 'CANCELING',
                  cancelAtPeriodEnd: true,
                  updatedAt: params.nowIso,
                };
          tx.set(subRef, updatedSub);
          nextSubStatus = updatedSub.status;
          nextCancelAtPeriodEnd = updatedSub.cancelAtPeriodEnd;
        }

        return {
          uid,
          status: 'SUSPENDED',
          alreadyApplied: user.status === 'SUSPENDED',
          suspendedAt: nextUser.suspendedAt,
          suspendedBy: nextUser.suspendedBy,
          suspensionCategory: nextUser.suspensionCategory,
          suspensionSource: nextUser.suspensionSource,
          ...(nextUser.suspensionReason !== undefined
            ? { suspensionReason: nextUser.suspensionReason }
            : {}),
          ...(nextUser.deletionHoldUntil !== undefined
            ? { deletionHoldUntil: nextUser.deletionHoldUntil }
            : {}),
          ...(nextSubStatus !== undefined ? { subscriptionStatus: nextSubStatus } : {}),
          ...(nextCancelAtPeriodEnd !== undefined
            ? { cancelAtPeriodEnd: nextCancelAtPeriodEnd }
            : {}),
        };
      },
    );
  }

  /** @inheritdoc */
  public async applyUnsuspensionTransaction(
    uid: string,
    params: ApplyLoungeUnsuspensionParams,
  ): Promise<LoungeInternalSuspensionActionResponseDto> {
    const userRef = this.collections.loungeUsers.doc(uid);
    const subRef = this.collections.loungeSubscriptions.doc(uid);

    return this.firestore.runTransaction(
      async (tx: Transaction): Promise<LoungeInternalSuspensionActionResponseDto> => {
        const [userSnap, subSnap] = await Promise.all([tx.get(userRef), tx.get(subRef)]);
        const user = userSnap.data();
        if (!userSnap.exists || !user) {
          throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
        }
        if (user.status === 'DELETING') {
          throw new LoungeConflictError(
            'Cannot unsuspend an account that is currently being deleted',
          );
        }
        const sub = subSnap.exists ? subSnap.data() : undefined;

        if (user.status === 'ACTIVE') {
          return {
            uid,
            status: 'ACTIVE',
            alreadyApplied: true,
            ...(sub
              ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd }
              : {}),
          };
        }

        if (user.suspensionSource === 'STRIPE_DISPUTE' && !params.confirmDisputeOverride) {
          throw new LoungeConflictError(
            'Explicit dispute override confirmation is required to unsuspend a chargeback-suspended account',
          );
        }

        // Rebuild document cleanly without active suspension metadata; NEVER extend credit lot expiresAt.
        tx.set(userRef, buildRestoredActiveUser(user, params.nowIso));

        return {
          uid,
          status: 'ACTIVE',
          alreadyApplied: false,
          ...(sub
            ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd }
            : {}),
        };
      },
    );
  }
}
