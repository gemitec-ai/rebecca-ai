import type { Firestore, Transaction } from '@google-cloud/firestore';
import type {
  LoungeCreditLotDoc,
  LoungeCurrency,
  LoungeProductId,
  LoungeSubscriptionDoc,
  LoungeTrialGrantDoc,
} from '@rebecca/types';
import { LoungeAuthError, LoungeConflictError, LoungeNotFoundError } from '../../../utils/errors';
import {
  computeActiveTrialGrantHash,
  computeAllTrialGrantHashes,
  type TrialHmacKeyring,
} from '../../../utils/trialGrantHmac';
import {
  DAY_MS,
  EU_WITHDRAWAL_WINDOW_DAYS,
  buildProcessedEventDoc,
  filterActiveTrialGrants,
} from '../domain/loungeBilling.helpers';
import {
  LOUNGE_CREDIT_LOT_VALIDITY_DAYS,
  LOUNGE_PRODUCT_CATALOG_SPECS,
  computeTrialGrantRetainUntilIso,
} from '../domain/loungeCatalog.constants';
import {
  applySubscriptionTransition,
  createQuotaLedgerEntry,
  evaluateLazyQuotaState,
  summarizeActiveCreditLots,
} from '../domain/loungeQuota.engine';
import type {
  LoungeStripeCheckoutSession,
  LoungeStripeSubscriptionSnapshot,
} from '../ports/loungeStripe.port';
import type {
  FulfillCheckoutTxOutcome,
  ILoungeBillingCheckoutRepository,
  LoungeBillingCollections,
  PreCanceledSubscriptionTxResult,
  PreRevokedCreditLotTxResult,
} from './loungeBillingRepository.types';
import { commitSubscriptionTransition } from './loungeBillingTransition.helpers';

/**
 * Firestore implementation of {@link ILoungeBillingCheckoutRepository} encapsulating
 * atomic Checkout Session fulfillment and Phase 2 EEA 14-day withdrawal transactions.
 */
export class LoungeBillingCheckoutRepository implements ILoungeBillingCheckoutRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: LoungeBillingCollections,
  ) {}

  /**
   * Atomically fulfills a Checkout Session (subscription or one-time credit lot)
   * with webhook idempotency and cross-account trial race detection.
   *
   * @throws LoungeAuthError When the Checkout Session customer does not match the account customer.
   * @throws Error When the Checkout Session purchase timestamp is malformed.
   */
  public async fulfillCheckoutSessionTx(params: {
    readonly uid: string;
    readonly productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
    readonly session: LoungeStripeCheckoutSession;
    readonly stripeSubSnapshot: LoungeStripeSubscriptionSnapshot | null;
    readonly trialHmacKeyring: TrialHmacKeyring;
    readonly webhookEvent?: { readonly id: string; readonly type: string };
    readonly now: Date;
  }): Promise<FulfillCheckoutTxOutcome> {
    const { uid, productId, session, stripeSubSnapshot, trialHmacKeyring, webhookEvent, now } =
      params;
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const userRef = this.collections.loungeUsers.doc(uid);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const eventRef = webhookEvent
        ? this.collections.loungeProcessedEvents.doc(webhookEvent.id)
        : null;

      const [userSnap, subSnap, eventSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(subRef),
        eventRef ? tx.get(eventRef) : Promise.resolve(null),
      ]);

      const user = userSnap.data();
      const sub = subSnap.data();

      if (eventSnap?.exists) {
        return { kind: 'NOOP_ALREADY_PROCESSED', sub: sub ?? null };
      }
      if (!userSnap.exists || !user || user.status === 'DELETING' || !subSnap.exists || !sub) {
        if (eventRef && webhookEvent) {
          tx.set(
            eventRef,
            buildProcessedEventDoc(webhookEvent.id, webhookEvent.type, uid, session.id, now),
          );
        }
        return { kind: 'NOOP_WITHDRAWN', sub: sub ?? null };
      }
      if (sub.stripeCustomerId && sub.stripeCustomerId !== session.customerId) {
        throw new LoungeAuthError(403, 'Checkout session customer does not match account customer');
      }

      const timezone = user.timezone;
      const currency: LoungeCurrency = session.currency;

      if (productId === 'STANDARD_MONTHLY') {
        if (
          !stripeSubSnapshot ||
          (stripeSubSnapshot.status !== 'active' && stripeSubSnapshot.status !== 'trialing')
        ) {
          if (eventRef && webhookEvent) {
            tx.set(
              eventRef,
              buildProcessedEventDoc(webhookEvent.id, webhookEvent.type, uid, session.id, now),
            );
          }
          return { kind: 'UNPAID', sub };
        }
        const lotsSnap = await tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        );
        const transitioned = applySubscriptionTransition(
          sub,
          lotsSnap.docs.map((d) => d.data()),
          timezone,
          'STANDARD',
          stripeSubSnapshot.cancelAtPeriodEnd ? 'CANCELING' : 'ACTIVE',
          now,
          {
            billingCurrency: sub.billingCurrency ?? currency,
            stripeCustomerId: session.customerId,
            stripeSubscriptionId: stripeSubSnapshot.id,
            ...(stripeSubSnapshot.scheduleId
              ? { stripeScheduleId: stripeSubSnapshot.scheduleId }
              : {}),
            ...(stripeSubSnapshot.latestInvoiceId
              ? { lastProcessedInvoiceId: stripeSubSnapshot.latestInvoiceId }
              : {}),
            currentPeriodEnd: stripeSubSnapshot.currentPeriodEndIso,
            cancelAtPeriodEnd: stripeSubSnapshot.cancelAtPeriodEnd,
          },
        );
        commitSubscriptionTransition(this.collections, tx, uid, transitioned);
        if (eventRef && webhookEvent) {
          tx.set(
            eventRef,
            buildProcessedEventDoc(webhookEvent.id, webhookEvent.type, uid, session.id, now),
          );
        }
        return { kind: 'APPLIED', sub: transitioned.subscription };
      }

      const lotRef = this.collections.loungeCreditLots.doc(session.id);
      const lotSnap = await tx.get(lotRef);
      if (lotSnap.exists) {
        if (eventRef && webhookEvent) {
          tx.set(
            eventRef,
            buildProcessedEventDoc(webhookEvent.id, webhookEvent.type, uid, session.id, now),
          );
        }
        return { kind: 'NOOP_ALREADY_PROCESSED', sub };
      }

      const hashes =
        productId === 'TRIAL_TICKET_50'
          ? computeAllTrialGrantHashes(user.xUserId, trialHmacKeyring)
          : [];
      const grantSnaps =
        productId === 'TRIAL_TICKET_50'
          ? await Promise.all(
              hashes.map((h) => tx.get(this.collections.loungeTrialGrants.doc(h.hash))),
            )
          : [];
      const activeGrants = filterActiveTrialGrants(
        grantSnaps.filter((s) => s.exists).map((s) => s.data()),
        nowMs,
      );

      if (
        productId === 'TRIAL_TICKET_50' &&
        (sub.trialTicketUsed || activeGrants.some((g) => Boolean(g.trialTicketGrantedAt)))
      ) {
        return { kind: 'TRIAL_RACE_CONFLICT', sub };
      }

      const activeLotsSnap = await tx.get(
        this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
      );
      const lazy = evaluateLazyQuotaState(
        sub,
        activeLotsSnap.docs.map((d) => d.data()),
        timezone,
        now,
      );

      const spec = LOUNGE_PRODUCT_CATALOG_SPECS[currency][productId];
      const purchasedMs = Date.parse(session.paymentIntentCreatedIso);
      if (!Number.isFinite(purchasedMs)) {
        throw new Error(
          `Invalid Checkout Session purchase timestamp "${session.paymentIntentCreatedIso}"`,
        );
      }
      const purchasedAtIso = new Date(purchasedMs).toISOString();
      const expiresAtIso = new Date(
        purchasedMs + LOUNGE_CREDIT_LOT_VALIDITY_DAYS * DAY_MS,
      ).toISOString();

      const newLot: LoungeCreditLotDoc = {
        id: session.id,
        uid,
        productId,
        isPaid: true,
        initialTurns: spec.grantedTurns,
        remainingTurns: spec.grantedTurns,
        currency,
        unitAmount: session.amountTotal ?? spec.unitAmountMinor,
        status: 'ACTIVE',
        ...(session.paymentIntentId ? { stripePaymentIntentId: session.paymentIntentId } : {}),
        purchasedAt: purchasedAtIso,
        expiresAt: expiresAtIso,
      };

      const nextActiveLots = [...lazy.activeLots, newLot];
      const summary = summarizeActiveCreditLots(nextActiveLots, nowMs);
      const nextTotal = lazy.subscription.dailyRemainingTurns + summary.purchasedRemainingTurns;

      const updatedSub: LoungeSubscriptionDoc = {
        ...lazy.subscription,
        billingCurrency: lazy.subscription.billingCurrency ?? currency,
        stripeCustomerId: session.customerId,
        purchasedRemainingTurns: summary.purchasedRemainingTurns,
        earliestLotExpiresAt: summary.earliestLotExpiresAt,
        remainingChatTurns: nextTotal,
        trialTicketUsed:
          productId === 'TRIAL_TICKET_50' ? true : lazy.subscription.trialTicketUsed,
        updatedAt: nowIso,
      };

      const grantLedger = createQuotaLedgerEntry({
        uid,
        deltaType: 'GRANT_LOT',
        deltaDaily: 0,
        deltaPurchased: spec.grantedTurns,
        balanceTotalAfter: nextTotal,
        lotId: newLot.id,
        referenceId: session.id,
        now,
      });

      tx.set(lotRef, newLot);
      commitSubscriptionTransition(this.collections, tx, uid, {
        subscription: updatedSub,
        expiredLots: lazy.expiredLots,
        ledgerEntries: [...lazy.ledgerEntries, grantLedger],
      });

      if (productId === 'TRIAL_TICKET_50') {
        const activeHash = computeActiveTrialGrantHash(user.xUserId, trialHmacKeyring);
        const existingActiveSnap = grantSnaps.find((s) => s.id === activeHash.hash)?.data();
        const priorWelcomeAt = activeGrants.find((g) => Boolean(g.welcomeBonusGrantedAt))
          ?.welcomeBonusGrantedAt;
        const activeRetain =
          existingActiveSnap &&
          Number.isFinite(Date.parse(existingActiveSnap.retainUntil)) &&
          Date.parse(existingActiveSnap.retainUntil) > nowMs
            ? existingActiveSnap.retainUntil
            : computeTrialGrantRetainUntilIso(now);
        const grantDoc: LoungeTrialGrantDoc = {
          xUserIdHash: activeHash.hash,
          keyVersion: activeHash.keyVersion,
          riskStatus: existingActiveSnap?.riskStatus ?? 'OK',
          ...(priorWelcomeAt ? { welcomeBonusGrantedAt: priorWelcomeAt } : {}),
          trialTicketGrantedAt: nowIso,
          retainUntil: activeRetain,
        };
        tx.set(this.collections.loungeTrialGrants.doc(activeHash.hash), grantDoc);
      }

      if (eventRef && webhookEvent) {
        tx.set(
          eventRef,
          buildProcessedEventDoc(webhookEvent.id, webhookEvent.type, uid, session.id, now),
        );
      }

      return { kind: 'APPLIED', sub: updatedSub };
    });
  }

  /**
   * Pre-revokes an unconsumed paid credit lot inside a 14-day EU withdrawal transaction
   * prior to issuing an external Stripe refund.
   *
   * @throws LoungeNotFoundError When the eligible paid lot or subscription is missing.
   * @throws LoungeConflictError When the 14-day window expired or turns were already consumed.
   * @throws Error When timestamps or `stripePaymentIntentId` are malformed/missing.
   */
  public async preRevokeCreditLotForEuWithdrawalTx(params: {
    readonly uid: string;
    readonly lotId: string;
    readonly now: Date;
  }): Promise<PreRevokedCreditLotTxResult> {
    const { uid, lotId, now } = params;
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const lotRef = this.collections.loungeCreditLots.doc(lotId);
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const [lotSnap, txSubSnap, activeLotsSnap] = await Promise.all([
        tx.get(lotRef),
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);
      const lot = lotSnap.data();
      if (!lotSnap.exists || !lot || lot.uid !== uid || !lot.isPaid || lot.status !== 'ACTIVE') {
        throw new LoungeNotFoundError('Eligible paid credit lot not found');
      }
      const purchasedAtMs = Date.parse(lot.purchasedAt);
      if (!Number.isFinite(purchasedAtMs)) {
        throw new Error(`Paid credit lot "${lot.id}" has malformed purchasedAt timestamp`);
      }
      if (nowMs - purchasedAtMs > EU_WITHDRAWAL_WINDOW_DAYS * DAY_MS) {
        throw new LoungeConflictError('14-day withdrawal window expired');
      }
      if (lot.remainingTurns !== lot.initialTurns || lot.remainingTurns <= 0) {
        throw new LoungeConflictError('Credit lot has already been partially or fully consumed');
      }
      if (!lot.stripePaymentIntentId) {
        throw new Error(
          `Paid credit lot "${lot.id}" is missing stripePaymentIntentId for EU withdrawal refund`,
        );
      }
      const latestSub = txSubSnap.data();
      if (!txSubSnap.exists || !latestSub) {
        throw new LoungeNotFoundError(`Lounge subscription for "${uid}" missing`);
      }

      const revokedLot: LoungeCreditLotDoc = { ...lot, remainingTurns: 0, status: 'REVOKED' };
      const remainingActive = activeLotsSnap.docs
        .map((d) => (d.id === lot.id ? revokedLot : d.data()))
        .filter((l) => l.status === 'ACTIVE');
      const summary = summarizeActiveCreditLots(remainingActive, nowMs);
      const nextTotal = latestSub.dailyRemainingTurns + summary.purchasedRemainingTurns;
      const nextSub: LoungeSubscriptionDoc = {
        ...latestSub,
        purchasedRemainingTurns: summary.purchasedRemainingTurns,
        earliestLotExpiresAt: summary.earliestLotExpiresAt,
        remainingChatTurns: nextTotal,
        updatedAt: nowIso,
      };
      const ledger = createQuotaLedgerEntry({
        uid,
        deltaType: 'REFUND_CLAWBACK',
        deltaDaily: 0,
        deltaPurchased: -lot.remainingTurns,
        balanceTotalAfter: nextTotal,
        lotId: lot.id,
        referenceId: `eu_withdraw_${lot.id}`,
        now,
      });
      tx.set(lotRef, revokedLot);
      tx.set(subRef, nextSub);
      tx.set(this.collections.loungeQuotaLedger.doc(ledger.id), ledger);

      return {
        previousLot: lot,
        previousSub: latestSub,
        updatedSub: nextSub,
        paymentIntentId: lot.stripePaymentIntentId,
        refundMinor: lot.unitAmount,
        revokedTurns: lot.remainingTurns,
      };
    });
  }

  /** Restores a pre-revoked credit lot and subscription snapshot if external Stripe refund fails. */
  public async rollbackCreditLotRevocationTx(
    uid: string,
    previousLot: LoungeCreditLotDoc,
    previousSub: LoungeSubscriptionDoc,
  ): Promise<void> {
    await this.firestore.runTransaction(async (tx: Transaction) => {
      tx.set(this.collections.loungeCreditLots.doc(previousLot.id), previousLot);
      tx.set(this.collections.loungeSubscriptions.doc(uid), previousSub);
    });
  }

  /**
   * Pre-cancels an active STANDARD subscription inside an EU withdrawal transaction
   * prior to external Stripe cancellation.
   *
   * @throws LoungeNotFoundError When no matching active subscription exists.
   * @throws LoungeConflictError When daily turns have already been consumed.
   */
  public async preCancelSubscriptionForEuWithdrawalTx(params: {
    readonly uid: string;
    readonly expectedSubId: string;
    readonly userTimezone: string;
    readonly now: Date;
  }): Promise<PreCanceledSubscriptionTxResult> {
    const { uid, expectedSubId, userTimezone, now } = params;
    return this.firestore.runTransaction(async (tx: Transaction) => {
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const [txSubSnap, lotsSnap] = await Promise.all([
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
        ),
      ]);
      const latestSub = txSubSnap.data();
      if (
        !txSubSnap.exists ||
        !latestSub ||
        !latestSub.stripeSubscriptionId ||
        latestSub.stripeSubscriptionId !== expectedSubId ||
        latestSub.tier !== 'STANDARD' ||
        (latestSub.status !== 'ACTIVE' && latestSub.status !== 'CANCELING')
      ) {
        throw new LoungeNotFoundError('Matching active subscription not found for EEA withdrawal');
      }
      if (
        latestSub.todaysConsumedDailyTurns > 0 ||
        latestSub.dailyRemainingTurns < latestSub.dailyTurnQuota
      ) {
        throw new LoungeConflictError('Subscription daily turns have already been consumed');
      }
      const transitioned = applySubscriptionTransition(
        latestSub,
        lotsSnap.docs.map((d) => d.data()),
        userTimezone,
        'FREE',
        'CANCELED',
        now,
        { cancelAtPeriodEnd: false },
      );
      tx.set(subRef, transitioned.subscription);
      for (const l of transitioned.ledgerEntries) {
        tx.set(this.collections.loungeQuotaLedger.doc(l.id), l);
      }
      return {
        previousSub: latestSub,
        updatedSub: transitioned.subscription,
      };
    });
  }

  /** Restores a subscription snapshot if external Stripe cancellation fails during EU withdrawal. */
  public async rollbackSubscriptionCancellationTx(
    uid: string,
    previousSub: LoungeSubscriptionDoc,
  ): Promise<void> {
    await this.firestore.runTransaction(async (tx: Transaction) => {
      tx.set(this.collections.loungeSubscriptions.doc(uid), previousSub);
    });
  }
}
