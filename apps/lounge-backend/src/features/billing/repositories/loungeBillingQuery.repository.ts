import type { Firestore, Transaction } from '@google-cloud/firestore';
import { COLLECTIONS, assertLoungeRecordOwnedByUid } from '@rebecca/db';
import type {
  LoungeCreditLotDoc,
  LoungeCurrency,
  LoungeProcessedEventDoc,
  LoungeQuotaLedgerDoc,
  LoungeSubscriptionDoc,
  LoungeSubscriptionTier,
  LoungeTrialGrantDoc,
  LoungeUserDoc,
} from '@rebecca/types';
import { LoungeNotFoundError } from '../../../utils/errors';
import {
  filterActiveTrialGrants,
  resolveTargetStatusFromStripeSnapshot,
} from '../domain/loungeBilling.helpers';
import { applySubscriptionTransition, evaluateLazyQuotaState } from '../domain/loungeQuota.engine';
import type { LoungeStripeSubscriptionSnapshot } from '../ports/loungeStripe.port';
import type {
  ILoungeBillingQueryRepository,
  LoungeBillingCollections,
} from './loungeBillingRepository.types';
import { commitSubscriptionTransition } from './loungeBillingTransition.helpers';

/**
 * Firestore implementation of {@link ILoungeBillingQueryRepository} encapsulating
 * read/query lookups, webhook idempotency markers, customer binding, and lazy quota rollover.
 */
export class LoungeBillingQueryRepository implements ILoungeBillingQueryRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: LoungeBillingCollections,
  ) {}

  /** Reads `lounge_users/{uid}` and `lounge_subscriptions/{uid}` in parallel. */
  public async getUserAndSubscription(uid: string): Promise<{
    readonly user: LoungeUserDoc | null;
    readonly subscription: LoungeSubscriptionDoc | null;
  }> {
    const [userSnap, subSnap] = await Promise.all([
      this.collections.loungeUsers.doc(uid).get(),
      this.collections.loungeSubscriptions.doc(uid).get(),
    ]);
    return {
      user: userSnap.exists ? (userSnap.data() ?? null) : null,
      subscription: subSnap.exists ? (subSnap.data() ?? null) : null,
    };
  }

  /** Reads `lounge_subscriptions/{uid}` or returns `null` if absent. */
  public async getSubscriptionByUid(uid: string): Promise<LoungeSubscriptionDoc | null> {
    const subSnap = await this.collections.loungeSubscriptions.doc(uid).get();
    return subSnap.exists ? (subSnap.data() ?? null) : null;
  }

  /** Reads non-expired `lounge_trial_grants` across key-rotated HMAC digests. */
  public async findActiveTrialGrants(
    hashes: readonly string[],
    nowMs: number,
  ): Promise<LoungeTrialGrantDoc[]> {
    const snaps = await Promise.all(
      hashes.map((hash) => this.collections.loungeTrialGrants.doc(hash).get()),
    );
    return filterActiveTrialGrants(
      snaps.filter((s) => s.exists).map((s) => s.data()),
      nowMs,
    );
  }

  /** Resolves a Lounge UID from `lounge_subscriptions` via `stripeCustomerId` or fallback `stripeSubscriptionId`. */
  public async findUidByStripeCustomerOrSubscription(
    customerId?: string,
    subscriptionId?: string,
  ): Promise<string | null> {
    if (customerId) {
      const snap = await this.collections.loungeSubscriptions
        .where('stripeCustomerId', '==', customerId)
        .limit(1)
        .get();
      if (!snap.empty) {
        return snap.docs[0].id;
      }
    }
    if (subscriptionId) {
      const snap = await this.collections.loungeSubscriptions
        .where('stripeSubscriptionId', '==', subscriptionId)
        .limit(1)
        .get();
      if (!snap.empty) {
        return snap.docs[0].id;
      }
    }
    return null;
  }

  /** Reads ownership-verified credit lots indexed by Stripe PaymentIntent IDs (capped at 30). */
  public async findCreditLotsByPaymentIntents(
    uid: string,
    paymentIntentIds: readonly string[],
  ): Promise<Map<string, LoungeCreditLotDoc>> {
    const lotByPi = new Map<string, LoungeCreditLotDoc>();
    if (paymentIntentIds.length === 0) {
      return lotByPi;
    }
    const lotsSnap = await this.collections.loungeCreditLots
      .where('uid', '==', uid)
      .where('stripePaymentIntentId', 'in', paymentIntentIds.slice(0, 30))
      .get();
    for (const doc of lotsSnap.docs) {
      const lot = assertLoungeRecordOwnedByUid(
        doc.data(),
        uid,
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
      );
      if (lot.stripePaymentIntentId) {
        lotByPi.set(lot.stripePaymentIntentId, lot);
      }
    }
    return lotByPi;
  }

  /** Looks up the first credit lot matching the given Stripe PaymentIntent ID. */
  public async findCreditLotByPaymentIntent(
    paymentIntentId: string,
  ): Promise<LoungeCreditLotDoc | null> {
    const lotSnap = await this.collections.loungeCreditLots
      .where('stripePaymentIntentId', '==', paymentIntentId)
      .limit(1)
      .get();
    return lotSnap.empty ? null : lotSnap.docs[0].data();
  }

  /** Lists up to `limit` quota ledger records belonging to `uid`. */
  public async listRecentQuotaLedger(uid: string, limit: number): Promise<LoungeQuotaLedgerDoc[]> {
    const ledgerSnap = await this.collections.loungeQuotaLedger
      .where('uid', '==', uid)
      .limit(limit)
      .get();
    return ledgerSnap.docs.map((d) => d.data());
  }

  /** Checks whether a Stripe webhook event ID was already recorded in `lounge_processed_events`. */
  public async hasProcessedEvent(eventId: string): Promise<boolean> {
    const existingEventSnap = await this.collections.loungeProcessedEvents.doc(eventId).get();
    return existingEventSnap.exists;
  }

  /** Persists a processed Stripe webhook marker in `lounge_processed_events`. */
  public async recordProcessedEvent(doc: LoungeProcessedEventDoc): Promise<void> {
    await this.collections.loungeProcessedEvents.doc(doc.eventId).set(doc);
  }

  /** Atomically binds `stripeCustomerId` and locked currency/residency if unset on subscription or user. */
  public async saveCustomerAndCurrencyIfMissing(params: {
    readonly uid: string;
    readonly customerId: string;
    readonly currency: LoungeCurrency;
    readonly countryCode: string;
    readonly isEeaResident: boolean;
    readonly nowIso: string;
  }): Promise<void> {
    await this.firestore.runTransaction(async (tx: Transaction) => {
      const [latestSubSnap, latestUserSnap] = await Promise.all([
        tx.get(this.collections.loungeSubscriptions.doc(params.uid)),
        tx.get(this.collections.loungeUsers.doc(params.uid)),
      ]);
      const latestSub = latestSubSnap.data();
      if (latestSubSnap.exists && latestSub) {
        tx.set(this.collections.loungeSubscriptions.doc(params.uid), {
          ...latestSub,
          stripeCustomerId: params.customerId,
          billingCurrency: latestSub.billingCurrency ?? params.currency,
          updatedAt: params.nowIso,
        });
      }
      const latestUser = latestUserSnap.data();
      if (latestUserSnap.exists && latestUser && !latestUser.preferredCurrency) {
        tx.set(this.collections.loungeUsers.doc(params.uid), {
          ...latestUser,
          countryCode: params.countryCode,
          isEeaResident: params.isEeaResident,
          preferredCurrency: params.currency,
          updatedAt: params.nowIso,
        });
      }
    });
  }

  /**
   * Atomically applies lazy quota rollover and expired lot cleanup, returning updated subscription and active lots.
   *
   * @throws LoungeNotFoundError When the subscription document for `uid` does not exist.
   */
  public async syncLazySubscriptionState(
    uid: string,
    userTimezone: string,
  ): Promise<{
    readonly subscription: LoungeSubscriptionDoc;
    readonly activeLots: LoungeCreditLotDoc[];
  }> {
    return this.firestore.runTransaction(async (tx: Transaction) => {
      const subRef = this.collections.loungeSubscriptions.doc(uid);
      const lotsSnap = await tx.get(
        this.collections.loungeCreditLots.where('uid', '==', uid).where('status', '==', 'ACTIVE'),
      );
      const subSnap = await tx.get(subRef);
      const currentSub = subSnap.data();
      if (!subSnap.exists || !currentSub) {
        throw new LoungeNotFoundError(`Lounge subscription for "${uid}" missing`);
      }
      const evaluation = evaluateLazyQuotaState(
        currentSub,
        lotsSnap.docs.map((d) => d.data()),
        userTimezone,
      );
      if (evaluation.mutated) {
        commitSubscriptionTransition(this.collections, tx, uid, evaluation);
      }
      return { subscription: evaluation.subscription, activeLots: evaluation.activeLots };
    });
  }

  /** Applies a Stripe Subscription snapshot returned during `?portal_return=1` hydration. */
  public async applyStripeSubscriptionSnapshot(params: {
    readonly uid: string;
    readonly snapshot: LoungeStripeSubscriptionSnapshot;
    readonly userTimezone: string;
    readonly now: Date;
  }): Promise<void> {
    const targetStatus = resolveTargetStatusFromStripeSnapshot(params.snapshot);
    const targetTier: LoungeSubscriptionTier =
      targetStatus === 'ACTIVE' || targetStatus === 'CANCELING' ? 'STANDARD' : 'FREE';

    await this.firestore.runTransaction(async (tx: Transaction) => {
      const subRef = this.collections.loungeSubscriptions.doc(params.uid);
      const [subSnap, lotsSnap] = await Promise.all([
        tx.get(subRef),
        tx.get(
          this.collections.loungeCreditLots
            .where('uid', '==', params.uid)
            .where('status', '==', 'ACTIVE'),
        ),
      ]);
      const currentSub = subSnap.data();
      if (!subSnap.exists || !currentSub) {
        return;
      }
      const transitioned = applySubscriptionTransition(
        currentSub,
        lotsSnap.docs.map((d) => d.data()),
        params.userTimezone,
        targetTier,
        targetStatus,
        params.now,
        {
          currentPeriodEnd: params.snapshot.currentPeriodEndIso,
          cancelAtPeriodEnd: targetStatus === 'CANCELING',
          ...(params.snapshot.scheduleId ? { stripeScheduleId: params.snapshot.scheduleId } : {}),
        },
      );
      commitSubscriptionTransition(this.collections, tx, params.uid, transitioned);
    });
  }
}
