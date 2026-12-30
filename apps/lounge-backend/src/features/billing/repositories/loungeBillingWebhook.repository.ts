import type { Firestore, Transaction } from '@google-cloud/firestore';
import {
  LOUNGE_DELETION_HOLD_DAYS,
  type LoungeCreditLotDoc,
  type LoungeSubscriptionStatus,
  type LoungeSubscriptionTier,
} from '@rebecca/types';
import { loungeLogger } from '../../../utils/logger';
import {
  computeActiveTrialGrantHash,
  type TrialHmacKeyring,
} from '../../../utils/trialGrantHmac';
import { buildProcessedEventDoc } from '../domain/loungeBilling.helpers';
import { computeTrialGrantRetainUntilIso } from '../domain/loungeCatalog.constants';
import {
  applySubscriptionTransition,
  createQuotaLedgerEntry,
  summarizeActiveCreditLots,
} from '../domain/loungeQuota.engine';
import type { LoungeStripeSubscriptionSnapshot } from '../ports/loungeStripe.port';
import type {
  ILoungeBillingWebhookRepository,
  LoungeBillingCollections,
  SubscriptionLifecycleTxOutcome,
} from './loungeBillingRepository.types';
import { commitSubscriptionTransition } from './loungeBillingTransition.helpers';

/**
 * Firestore implementation of {@link ILoungeBillingWebhookRepository} encapsulating
 * idempotent Stripe webhook renewal, lifecycle, refund downgrade, and dispute clawback transactions.
 */
export class LoungeBillingWebhookRepository implements ILoungeBillingWebhookRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: LoungeBillingCollections,
  ) {}

  /** Idempotently processes an `invoice.paid` webhook subscription renewal transition. */
  public async applyInvoicePaidWebhookTx(params: {
    readonly uid: string;
    readonly eventId: string;
    readonly eventType: string;
    readonly invoiceId: string;
    readonly stripeSub: LoungeStripeSubscriptionSnapshot;
    readonly now: Date;
  }): Promise<boolean> {
    const { uid, eventId, eventType, invoiceId, stripeSub, now } = params;
    return this.firestore.runTransaction(async (tx: Transaction) => {
      const eventRef = this.collections.loungeProcessedEvents.doc(eventId);
      const userRef = this.collections.loungeUsers.doc(uid);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const [eventSnap, userSnap, subSnap, lotsSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(userRef),
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);

      if (eventSnap.exists) {
        return false;
      }
      const user = userSnap.data();
      const sub = subSnap.data();
      if (!userSnap.exists || !user || user.status === 'DELETING' || !subSnap.exists || !sub) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
        return false;
      }
      if (user.status === 'SUSPENDED') {
        loungeLogger.warn(
          'Skipped Stripe invoice.paid perk restoration for suspended Private Lounge user',
          { uid, eventId, invoiceId },
        );
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
        return false;
      }

      const isMatchingSub = !sub.stripeSubscriptionId || sub.stripeSubscriptionId === stripeSub.id;
      const incomingPeriodMs = Date.parse(stripeSub.currentPeriodEndIso);
      const currentPeriodMs =
        sub.currentPeriodEnd === null ? Number.NaN : Date.parse(sub.currentPeriodEnd);
      const isNewerOrEqualPeriod =
        !Number.isFinite(currentPeriodMs) || incomingPeriodMs >= currentPeriodMs;

      if (!isMatchingSub || !isNewerOrEqualPeriod || sub.lastProcessedInvoiceId === invoiceId) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
        return false;
      }

      const transitioned = applySubscriptionTransition(
        sub,
        lotsSnap.docs.map((d) => d.data()),
        user.timezone,
        'STANDARD',
        stripeSub.cancelAtPeriodEnd ? 'CANCELING' : 'ACTIVE',
        now,
        {
          stripeCustomerId: stripeSub.customerId,
          stripeSubscriptionId: stripeSub.id,
          lastProcessedInvoiceId: invoiceId,
          currentPeriodEnd: stripeSub.currentPeriodEndIso,
          cancelAtPeriodEnd: stripeSub.cancelAtPeriodEnd,
        },
      );
      commitSubscriptionTransition(this.collections, tx, uid, transitioned);
      tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
      return true;
    });
  }

  /** Idempotently processes subscription lifecycle webhooks (`updated`, `deleted`, `payment_failed`). */
  public async applySubscriptionLifecycleWebhookTx(params: {
    readonly uid: string;
    readonly eventId: string;
    readonly eventType: string;
    readonly stripeSub: LoungeStripeSubscriptionSnapshot;
    readonly targetStatus: LoungeSubscriptionStatus;
    readonly now: Date;
  }): Promise<SubscriptionLifecycleTxOutcome> {
    const { uid, eventId, eventType, stripeSub, targetStatus, now } = params;
    const targetTier: LoungeSubscriptionTier =
      targetStatus === 'ACTIVE' || targetStatus === 'CANCELING' ? 'STANDARD' : 'FREE';

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const eventRef = this.collections.loungeProcessedEvents.doc(eventId);
      const userRef = this.collections.loungeUsers.doc(uid);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const [eventSnap, userSnap, subSnap, lotsSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(userRef),
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);

      if (eventSnap.exists) {
        return 'ALREADY_PROCESSED';
      }
      const user = userSnap.data();
      const sub = subSnap.data();
      if (!userSnap.exists || !user || user.status === 'DELETING' || !subSnap.exists || !sub) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, stripeSub.id, now));
        return 'SKIPPED_MISSING';
      }
      if (sub.stripeSubscriptionId && sub.stripeSubscriptionId !== stripeSub.id) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, stripeSub.id, now));
        return 'SKIPPED_STALE_SUB';
      }

      const transitioned = applySubscriptionTransition(
        sub,
        lotsSnap.docs.map((d) => d.data()),
        user.timezone,
        targetTier,
        targetStatus,
        now,
        {
          currentPeriodEnd: stripeSub.currentPeriodEndIso,
          cancelAtPeriodEnd: targetStatus === 'CANCELING',
        },
      );
      commitSubscriptionTransition(this.collections, tx, uid, transitioned);
      tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, stripeSub.id, now));
      return 'APPLIED';
    });
  }

  /** Idempotently revokes credit lots and optionally applies `SUSPENDED` + `DISPUTE_BLOCKED` on chargebacks. */
  public async applyRefundOrDisputeClawbackTx(params: {
    readonly eventId: string;
    readonly eventType: string;
    readonly uid: string;
    readonly lotId: string | undefined;
    readonly referenceId: string;
    readonly isDispute: boolean;
    readonly trialHmacKeyring: TrialHmacKeyring;
    readonly now: Date;
  }): Promise<void> {
    const { eventId, eventType, uid, lotId, referenceId, isDispute, trialHmacKeyring, now } =
      params;
    const nowIso = now.toISOString();

    await this.firestore.runTransaction(async (tx: Transaction) => {
      const eventRef = this.collections.loungeProcessedEvents.doc(eventId);
      const userRef = this.collections.loungeUsers.doc(uid);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const lotRef = lotId ? this.collections.loungeCreditLots.doc(lotId) : null;

      const [eventSnap, userSnap, subSnap, lotSnap, activeLotsSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(userRef),
        tx.get(subRef),
        lotRef ? tx.get(lotRef) : Promise.resolve(null),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);

      if (eventSnap.exists) {
        return;
      }
      const user = userSnap.data();
      const sub = subSnap.data();
      if (!userSnap.exists || !user || user.status === 'DELETING' || !subSnap.exists || !sub) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, referenceId, now));
        return;
      }

      const activeHash = isDispute
        ? computeActiveTrialGrantHash(user.xUserId, trialHmacKeyring)
        : null;
      const grantRef = activeHash ? this.collections.loungeTrialGrants.doc(activeHash.hash) : null;
      const existingGrantSnap = grantRef ? await tx.get(grantRef) : null;

      let activeLots = activeLotsSnap.docs.map((d) => d.data());
      let revokedTurns = 0;
      const targetLot = lotSnap?.data();
      if (lotRef && lotSnap?.exists && targetLot && targetLot.status !== 'REVOKED') {
        revokedTurns = targetLot.remainingTurns;
        const updatedLot: LoungeCreditLotDoc = {
          ...targetLot,
          remainingTurns: 0,
          status: 'REVOKED',
        };
        tx.set(lotRef, updatedLot);
        activeLots = activeLots.filter((l) => l.id !== updatedLot.id);
      }

      const summary = summarizeActiveCreditLots(activeLots, now.getTime());
      const targetTier: LoungeSubscriptionTier = isDispute ? 'FREE' : sub.tier;
      const targetStatus: LoungeSubscriptionStatus = isDispute ? 'CANCELED' : sub.status;
      const transitioned = applySubscriptionTransition(
        {
          ...sub,
          purchasedRemainingTurns: summary.purchasedRemainingTurns,
          earliestLotExpiresAt: summary.earliestLotExpiresAt,
          remainingChatTurns: sub.dailyRemainingTurns + summary.purchasedRemainingTurns,
        },
        activeLots,
        user.timezone,
        targetTier,
        targetStatus,
        now,
        isDispute ? { cancelAtPeriodEnd: false } : {},
      );

      tx.set(subRef, transitioned.subscription);
      const clawbackLedger = createQuotaLedgerEntry({
        uid,
        deltaType: 'REFUND_CLAWBACK',
        deltaDaily: 0,
        deltaPurchased: -revokedTurns,
        balanceTotalAfter: transitioned.subscription.remainingChatTurns,
        ...(lotId ? { lotId } : {}),
        referenceId,
        now,
      });
      tx.set(this.collections.loungeQuotaLedger.doc(clawbackLedger.id), clawbackLedger);

      if (isDispute && activeHash && grantRef) {
        const deletionHoldUntil = new Date(
          now.getTime() + LOUNGE_DELETION_HOLD_DAYS * 24 * 60 * 60 * 1000,
        ).toISOString();
        tx.set(userRef, {
          ...user,
          status: 'SUSPENDED',
          suspendedAt: nowIso,
          suspendedBy: 'SYSTEM',
          suspensionCategory: 'DISPUTE_HOLD',
          suspensionSource: 'STRIPE_DISPUTE',
          deletionHoldUntil,
          updatedAt: nowIso,
        });
        const existingGrant = existingGrantSnap?.exists ? existingGrantSnap.data() : undefined;
        const defaultRetainUntil = computeTrialGrantRetainUntilIso(now);
        const existingRetainMs = existingGrant ? Date.parse(existingGrant.retainUntil) : Number.NaN;
        const retainUntil =
          existingGrant &&
          Number.isFinite(existingRetainMs) &&
          existingRetainMs > Date.parse(defaultRetainUntil)
            ? existingGrant.retainUntil
            : defaultRetainUntil;
        tx.set(grantRef, {
          xUserIdHash: activeHash.hash,
          keyVersion: activeHash.keyVersion,
          riskStatus: 'DISPUTE_BLOCKED',
          ...(existingGrant?.welcomeBonusGrantedAt
            ? { welcomeBonusGrantedAt: existingGrant.welcomeBonusGrantedAt }
            : {}),
          ...(existingGrant?.trialTicketGrantedAt
            ? { trialTicketGrantedAt: existingGrant.trialTicketGrantedAt }
            : {}),
          retainUntil,
        });
      }

      tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, referenceId, now));
    });
  }

  /** Idempotently downgrades a subscription to `FREE / CANCELED` on a matching invoice refund. */
  public async applySubscriptionRefundDowngradeTx(params: {
    readonly eventId: string;
    readonly eventType: string;
    readonly uid: string;
    readonly invoiceId: string;
    readonly now: Date;
  }): Promise<void> {
    const { eventId, eventType, uid, invoiceId, now } = params;
    await this.firestore.runTransaction(async (tx: Transaction) => {
      const eventRef = this.collections.loungeProcessedEvents.doc(eventId);
      const userRef = this.collections.loungeUsers.doc(uid);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const [eventSnap, userSnap, subSnap, lotsSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(userRef),
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);

      if (eventSnap.exists) {
        return;
      }
      const user = userSnap.data();
      const sub = subSnap.data();
      if (!userSnap.exists || !user || user.status === 'DELETING' || !subSnap.exists || !sub) {
        tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
        return;
      }
      const transitioned = applySubscriptionTransition(
        sub,
        lotsSnap.docs.map((d) => d.data()),
        user.timezone,
        'FREE',
        'CANCELED',
        now,
        { cancelAtPeriodEnd: false },
      );
      tx.set(subRef, transitioned.subscription);
      for (const l of transitioned.ledgerEntries) {
        tx.set(this.collections.loungeQuotaLedger.doc(l.id), l);
      }
      tx.set(eventRef, buildProcessedEventDoc(eventId, eventType, uid, invoiceId, now));
    });
  }
}
