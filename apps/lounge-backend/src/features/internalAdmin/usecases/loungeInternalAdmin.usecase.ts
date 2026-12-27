import type { Firestore, Transaction } from '@google-cloud/firestore';
import type { DbCollections } from '@rebecca/db';
import {
  LOUNGE_DELETION_HOLD_DAYS,
  type LoungeInternalSuspendRequestDto,
  type LoungeInternalSuspensionActionResponseDto,
  type LoungeInternalUnsuspendRequestDto,
  type LoungeSubscriptionDoc,
  type LoungeUserDoc,
} from '@rebecca/types';
import {
  LoungeConflictError,
  LoungeHttpError,
  LoungeNotFoundError,
} from '../../../utils/errors';
import { loungeLogger } from '../../../utils/logger';
import { LOUNGE_DAILY_QUOTA_BY_TIER } from '../../billing/domain/loungeCatalog.constants';
import type { ILoungeStripeGatewayPort } from '../../billing/ports/loungeStripe.port';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Use case contract for OIDC-protected internal admin suspension controls on `lounge-backend`.
 */
export interface ILoungeInternalAdminUseCase {
  /**
   * Fail-closed suspension: stops live Stripe auto-renewal BEFORE transitioning Firestore to `SUSPENDED`.
   */
  suspendUser(
    uid: string,
    request: LoungeInternalSuspendRequestDto,
    traceHeader?: string,
  ): Promise<LoungeInternalSuspensionActionResponseDto>;
  /**
   * Unsuspends an account back to `ACTIVE` without extending any 60-day `lounge_credit_lots.expiresAt`.
   */
  unsuspendUser(
    uid: string,
    request: LoungeInternalUnsuspendRequestDto,
    traceHeader?: string,
  ): Promise<LoungeInternalSuspensionActionResponseDto>;
}

/**
 * Coordinates fail-closed Stripe subscription cancellation and atomic Firestore suspension/unsuspension
 * transactions so `dashboard-backend` never needs Stripe secrets or Tenant Auth write permissions.
 */
export class LoungeInternalAdminUseCase implements ILoungeInternalAdminUseCase {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<DbCollections, 'loungeUsers' | 'loungeSubscriptions'>,
    private readonly stripeGateway: Pick<
      ILoungeStripeGatewayPort,
      'cancelSubscriptionAtPeriodEnd' | 'cancelSubscriptionImmediately'
    >,
  ) {}

  /** @inheritdoc */
  public async suspendUser(
    uid: string,
    request: LoungeInternalSuspendRequestDto,
    traceHeader?: string,
  ): Promise<LoungeInternalSuspensionActionResponseDto> {
    const userRef = this.collections.loungeUsers.doc(uid);
    const subRef = this.collections.loungeSubscriptions.doc(uid);

    // Pre-check existence and DELETING state before issuing Stripe API mutations.
    const [preUserSnap, preSubSnap] = await Promise.all([userRef.get(), subRef.get()]);
    const preUser = preUserSnap.data();
    if (!preUserSnap.exists || !preUser) {
      throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
    }
    if (preUser.status === 'DELETING') {
      throw new LoungeConflictError('Cannot suspend an account that is currently being deleted');
    }

    const preSub = preSubSnap.exists ? preSubSnap.data() : undefined;
    const shouldStopStripe =
      Boolean(preSub?.stripeSubscriptionId) &&
      (preSub?.status === 'ACTIVE' ||
        preSub?.status === 'PAST_DUE' ||
        (preSub?.status === 'CANCELING' && request.subscriptionAction === 'cancel_immediately'));

    // Step 1: Fail-closed Stripe stop BEFORE mutating Firestore user status.
    if (shouldStopStripe && preSub?.stripeSubscriptionId) {
      try {
        if (request.subscriptionAction === 'cancel_immediately') {
          await this.stripeGateway.cancelSubscriptionImmediately(preSub.stripeSubscriptionId);
        } else {
          await this.stripeGateway.cancelSubscriptionAtPeriodEnd(preSub.stripeSubscriptionId);
        }
      } catch (err) {
        throw new LoungeHttpError(
          502,
          'Failed to stop active Stripe subscription before suspending account',
          {
            code: 'STRIPE_CANCELLATION_FAILED',
            cause: err,
          },
        );
      }
    }

    // Step 2: Atomic Firestore suspension transaction.
    const now = new Date();
    const nowIso = now.toISOString();
    const holdRequired =
      request.suspensionCategory === 'DISPUTE_HOLD' ||
      request.suspensionCategory === 'COMPLIANCE_INVESTIGATION';
    const deletionHoldUntil = holdRequired
      ? new Date(now.getTime() + LOUNGE_DELETION_HOLD_DAYS * DAY_MS).toISOString()
      : undefined;

    const outcome = await this.firestore.runTransaction(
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

        if (user.status === 'SUSPENDED' && !shouldStopStripe) {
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
            ...(sub ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd } : {}),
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
          suspendedAt: user.status === 'SUSPENDED' && user.suspendedAt ? user.suspendedAt : nowIso,
          suspendedBy: request.adminUid,
          suspensionCategory: request.suspensionCategory,
          suspensionSource: 'ADMIN',
          ...(request.reason !== undefined ? { suspensionReason: request.reason } : {}),
          ...(deletionHoldUntil !== undefined ? { deletionHoldUntil } : {}),
          createdAt: user.createdAt,
          updatedAt: nowIso,
          lastLoginAt: user.lastLoginAt,
        };
        tx.set(userRef, nextUser);

        let nextSubStatus = sub?.status;
        let nextCancelAtPeriodEnd = sub?.cancelAtPeriodEnd;
        if (sub && shouldStopStripe) {
          const updatedSub: LoungeSubscriptionDoc =
            request.subscriptionAction === 'cancel_immediately'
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
                  updatedAt: nowIso,
                }
              : {
                  ...sub,
                  status: 'CANCELING',
                  cancelAtPeriodEnd: true,
                  updatedAt: nowIso,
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

    loungeLogger.info(
      'Suspended Private Lounge user account via internal admin endpoint',
      {
        uid,
        adminUid: request.adminUid,
        suspensionCategory: request.suspensionCategory,
        subscriptionAction: request.subscriptionAction,
        stoppedStripe: shouldStopStripe,
        alreadyApplied: outcome.alreadyApplied,
      },
      traceHeader,
    );
    return outcome;
  }

  /** @inheritdoc */
  public async unsuspendUser(
    uid: string,
    request: LoungeInternalUnsuspendRequestDto,
    traceHeader?: string,
  ): Promise<LoungeInternalSuspensionActionResponseDto> {
    const userRef = this.collections.loungeUsers.doc(uid);
    const subRef = this.collections.loungeSubscriptions.doc(uid);
    const nowIso = new Date().toISOString();

    const outcome = await this.firestore.runTransaction(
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
            ...(sub ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd } : {}),
          };
        }

        if (user.suspensionSource === 'STRIPE_DISPUTE' && !request.confirmDisputeOverride) {
          throw new LoungeConflictError(
            'Explicit dispute override confirmation is required to unsuspend a chargeback-suspended account',
          );
        }

        // Rebuild document cleanly without active suspension metadata; NEVER extend credit lot expiresAt.
        const restoredUser: LoungeUserDoc = {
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
        tx.set(userRef, restoredUser);

        return {
          uid,
          status: 'ACTIVE',
          alreadyApplied: false,
          ...(sub ? { subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd } : {}),
        };
      },
    );

    loungeLogger.info(
      'Unsuspended Private Lounge user account via internal admin endpoint',
      {
        uid,
        adminUid: request.adminUid,
        confirmDisputeOverride: Boolean(request.confirmDisputeOverride),
        alreadyApplied: outcome.alreadyApplied,
      },
      traceHeader,
    );
    return outcome;
  }
}
