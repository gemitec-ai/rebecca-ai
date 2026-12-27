import {
  LOUNGE_DELETION_HOLD_DAYS,
  type LoungeInternalSuspendRequestDto,
  type LoungeInternalSuspensionActionResponseDto,
  type LoungeInternalUnsuspendRequestDto,
} from '@rebecca/types';
import {
  LoungeConflictError,
  LoungeHttpError,
  LoungeNotFoundError,
} from '../../../utils/errors';
import { loungeLogger } from '../../../utils/logger';
import type { ILoungeStripeGatewayPort } from '../../billing/ports/loungeStripe.port';
import type { ILoungeInternalAdminRepository } from '../repositories/loungeInternalAdmin.repository';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Use case contract for OIDC-protected internal admin suspension controls on `lounge-backend`.
 */
export interface ILoungeInternalAdminUseCase {
  /**
   * Fail-closed suspension: stops live Stripe auto-renewal BEFORE transitioning persistence to `SUSPENDED`.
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
 * Coordinates fail-closed Stripe subscription cancellation and atomic account suspension/unsuspension
 * transactions so `dashboard-backend` never needs Stripe secrets or Tenant Auth write permissions.
 */
export class LoungeInternalAdminUseCase implements ILoungeInternalAdminUseCase {
  constructor(
    private readonly repository: ILoungeInternalAdminRepository,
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
    // Pre-check existence and DELETING state before issuing Stripe API mutations.
    const snapshot = await this.repository.findAccountSnapshot(uid);
    if (!snapshot) {
      throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
    }
    if (snapshot.user.status === 'DELETING') {
      throw new LoungeConflictError('Cannot suspend an account that is currently being deleted');
    }

    const preSub = snapshot.subscription;
    const shouldStopStripe =
      Boolean(preSub?.stripeSubscriptionId) &&
      (preSub?.status === 'ACTIVE' ||
        preSub?.status === 'PAST_DUE' ||
        (preSub?.status === 'CANCELING' && request.subscriptionAction === 'cancel_immediately'));

    // Step 1: Fail-closed Stripe stop BEFORE mutating persisted user status.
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

    // Step 2: Atomic suspension transaction via repository port.
    const now = new Date();
    const nowIso = now.toISOString();
    const holdRequired =
      request.suspensionCategory === 'DISPUTE_HOLD' ||
      request.suspensionCategory === 'COMPLIANCE_INVESTIGATION';
    const deletionHoldUntil = holdRequired
      ? new Date(now.getTime() + LOUNGE_DELETION_HOLD_DAYS * DAY_MS).toISOString()
      : undefined;

    const outcome = await this.repository.applySuspensionTransaction(uid, {
      adminUid: request.adminUid,
      suspensionCategory: request.suspensionCategory,
      subscriptionAction: request.subscriptionAction,
      ...(request.reason !== undefined ? { reason: request.reason } : {}),
      stoppedStripe: shouldStopStripe,
      nowIso,
      ...(deletionHoldUntil !== undefined ? { deletionHoldUntil } : {}),
    });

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
    const nowIso = new Date().toISOString();

    const outcome = await this.repository.applyUnsuspensionTransaction(uid, {
      adminUid: request.adminUid,
      ...(request.confirmDisputeOverride !== undefined
        ? { confirmDisputeOverride: request.confirmDisputeOverride }
        : {}),
      nowIso,
    });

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
