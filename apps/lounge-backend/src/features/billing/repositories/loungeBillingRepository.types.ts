import type { DbCollections } from '@rebecca/db';
import type {
  LoungeCreditLotDoc,
  LoungeCurrency,
  LoungeProcessedEventDoc,
  LoungeProductId,
  LoungeQuotaLedgerDoc,
  LoungeSubscriptionDoc,
  LoungeSubscriptionStatus,
  LoungeTrialGrantDoc,
  LoungeUserDoc,
} from '@rebecca/types';
import type { TrialHmacKeyring } from '../../../utils/trialGrantHmac';
import type {
  LoungeStripeCheckoutSession,
  LoungeStripeSubscriptionSnapshot,
} from '../ports/loungeStripe.port';

/** Subset of Firestore collections required by Private Lounge billing repositories. */
export type LoungeBillingCollections = Pick<
  DbCollections,
  | 'loungeUsers'
  | 'loungeSubscriptions'
  | 'loungeCreditLots'
  | 'loungeQuotaLedger'
  | 'loungeProcessedEvents'
  | 'loungeTrialGrants'
>;

/** Transaction result returned when atomically fulfilling a completed Checkout Session. */
export type FulfillCheckoutTxOutcome =
  | { readonly kind: 'APPLIED'; readonly sub: LoungeSubscriptionDoc }
  | { readonly kind: 'UNPAID'; readonly sub: LoungeSubscriptionDoc }
  | { readonly kind: 'NOOP_ALREADY_PROCESSED'; readonly sub: LoungeSubscriptionDoc | null }
  | { readonly kind: 'NOOP_WITHDRAWN'; readonly sub: LoungeSubscriptionDoc | null }
  | { readonly kind: 'TRIAL_RACE_CONFLICT'; readonly sub: LoungeSubscriptionDoc };

/** Transaction outcome returned after pre-revoking a credit lot prior to external Stripe refund. */
export interface PreRevokedCreditLotTxResult {
  readonly previousLot: LoungeCreditLotDoc;
  readonly previousSub: LoungeSubscriptionDoc;
  readonly updatedSub: LoungeSubscriptionDoc;
  readonly paymentIntentId: string;
  readonly refundMinor: number;
  readonly revokedTurns: number;
}

/** Transaction outcome returned after pre-canceling a subscription prior to external Stripe refund. */
export interface PreCanceledSubscriptionTxResult {
  readonly previousSub: LoungeSubscriptionDoc;
  readonly updatedSub: LoungeSubscriptionDoc;
}

/** Outcome returned by webhook subscription lifecycle transactions. */
export type SubscriptionLifecycleTxOutcome =
  | 'ALREADY_PROCESSED'
  | 'SKIPPED_MISSING'
  | 'SKIPPED_STALE_SUB'
  | 'APPLIED';

/**
 * Narrow read, lookup, idempotency-marker, and lazy-sync persistence port for Private Lounge billing.
 */
export interface ILoungeBillingQueryRepository {
  /** Reads `lounge_users/{uid}` and `lounge_subscriptions/{uid}` in parallel. */
  getUserAndSubscription(uid: string): Promise<{
    readonly user: LoungeUserDoc | null;
    readonly subscription: LoungeSubscriptionDoc | null;
  }>;
  /** Reads `lounge_subscriptions/{uid}` or returns `null`. */
  getSubscriptionByUid(uid: string): Promise<LoungeSubscriptionDoc | null>;
  /** Reads non-expired `lounge_trial_grants` across key-rotated HMAC digests. */
  findActiveTrialGrants(hashes: readonly string[], nowMs: number): Promise<LoungeTrialGrantDoc[]>;
  /** Resolves UID from `lounge_subscriptions` via `stripeCustomerId` or fallback `stripeSubscriptionId`. */
  findUidByStripeCustomerOrSubscription(
    customerId?: string,
    subscriptionId?: string,
  ): Promise<string | null>;
  /** Reads ownership-verified credit lots indexed by Stripe PaymentIntent IDs (`<= 30`). */
  findCreditLotsByPaymentIntents(
    uid: string,
    paymentIntentIds: readonly string[],
  ): Promise<Map<string, LoungeCreditLotDoc>>;
  /** Looks up the first credit lot matching `paymentIntentId`. */
  findCreditLotByPaymentIntent(paymentIntentId: string): Promise<LoungeCreditLotDoc | null>;
  /** Lists up to `limit` quota ledger records belonging to `uid`. */
  listRecentQuotaLedger(uid: string, limit: number): Promise<LoungeQuotaLedgerDoc[]>;
  /** Returns whether Stripe webhook `eventId` was already persisted in `lounge_processed_events`. */
  hasProcessedEvent(eventId: string): Promise<boolean>;
  /** Persists a processed Stripe webhook marker in `lounge_processed_events`. */
  recordProcessedEvent(doc: LoungeProcessedEventDoc): Promise<void>;
  /** Atomically binds `stripeCustomerId` and locked currency/residency if unset on subscription or user. */
  saveCustomerAndCurrencyIfMissing(params: {
    readonly uid: string;
    readonly customerId: string;
    readonly currency: LoungeCurrency;
    readonly countryCode: string;
    readonly isEeaResident: boolean;
    readonly nowIso: string;
  }): Promise<void>;
  /** Atomically applies lazy quota rollover and expired lot cleanup, returning updated subscription and active lots. */
  syncLazySubscriptionState(
    uid: string,
    userTimezone: string,
  ): Promise<{
    readonly subscription: LoungeSubscriptionDoc;
    readonly activeLots: LoungeCreditLotDoc[];
  }>;
  /** Applies a Stripe Subscription snapshot returned during `?portal_return=1` hydration. */
  applyStripeSubscriptionSnapshot(params: {
    readonly uid: string;
    readonly snapshot: LoungeStripeSubscriptionSnapshot;
    readonly userTimezone: string;
    readonly now: Date;
  }): Promise<void>;
}

/**
 * Narrow transactional persistence port for Checkout Session fulfillment and
 * Phase 2 EEA 14-day withdrawal pre-locking / rollback operations.
 */
export interface ILoungeBillingCheckoutRepository {
  /** Atomically fulfills a Checkout Session (subscription or one-time credit lot) with idempotency & trial race detection. */
  fulfillCheckoutSessionTx(params: {
    readonly uid: string;
    readonly productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
    readonly session: LoungeStripeCheckoutSession;
    readonly stripeSubSnapshot: LoungeStripeSubscriptionSnapshot | null;
    readonly trialHmacKeyring: TrialHmacKeyring;
    readonly webhookEvent?: { readonly id: string; readonly type: string };
    readonly now: Date;
  }): Promise<FulfillCheckoutTxOutcome>;
  /** Pre-revokes an unconsumed paid credit lot inside a 14-day EU withdrawal transaction prior to Stripe refund. */
  preRevokeCreditLotForEuWithdrawalTx(params: {
    readonly uid: string;
    readonly lotId: string;
    readonly now: Date;
  }): Promise<PreRevokedCreditLotTxResult>;
  /** Restores a pre-revoked credit lot and subscription snapshot if external Stripe refund fails. */
  rollbackCreditLotRevocationTx(
    uid: string,
    previousLot: LoungeCreditLotDoc,
    previousSub: LoungeSubscriptionDoc,
  ): Promise<void>;
  /** Pre-cancels an active STANDARD subscription inside an EU withdrawal transaction prior to Stripe cancellation. */
  preCancelSubscriptionForEuWithdrawalTx(params: {
    readonly uid: string;
    readonly expectedSubId: string;
    readonly userTimezone: string;
    readonly now: Date;
  }): Promise<PreCanceledSubscriptionTxResult>;
  /** Restores subscription snapshot if external Stripe cancellation fails during EU withdrawal. */
  rollbackSubscriptionCancellationTx(uid: string, previousSub: LoungeSubscriptionDoc): Promise<void>;
}

/**
 * Narrow transactional persistence port for Stripe billing webhook lifecycle,
 * renewal, refund downgrade, and dispute clawback mutations.
 */
export interface ILoungeBillingWebhookRepository {
  /** Idempotently processes `invoice.paid` webhook transition in a transaction. */
  applyInvoicePaidWebhookTx(params: {
    readonly uid: string;
    readonly eventId: string;
    readonly eventType: string;
    readonly invoiceId: string;
    readonly stripeSub: LoungeStripeSubscriptionSnapshot;
    readonly now: Date;
  }): Promise<boolean>;
  /** Idempotently processes subscription lifecycle webhooks (`updated` / `deleted` / `payment_failed`). */
  applySubscriptionLifecycleWebhookTx(params: {
    readonly uid: string;
    readonly eventId: string;
    readonly eventType: string;
    readonly stripeSub: LoungeStripeSubscriptionSnapshot;
    readonly targetStatus: LoungeSubscriptionStatus;
    readonly now: Date;
  }): Promise<SubscriptionLifecycleTxOutcome>;
  /** Idempotently revokes credit lots and optionally applies `SUSPENDED` + `DISPUTE_BLOCKED` on chargebacks. */
  applyRefundOrDisputeClawbackTx(params: {
    readonly eventId: string;
    readonly eventType: string;
    readonly uid: string;
    readonly lotId: string | undefined;
    readonly referenceId: string;
    readonly isDispute: boolean;
    readonly trialHmacKeyring: TrialHmacKeyring;
    readonly now: Date;
  }): Promise<void>;
  /** Idempotently downgrades subscription to `FREE / CANCELED` on matching invoice refund. */
  applySubscriptionRefundDowngradeTx(params: {
    readonly eventId: string;
    readonly eventType: string;
    readonly uid: string;
    readonly invoiceId: string;
    readonly now: Date;
  }): Promise<void>;
}

/** Aggregated ISP repository bundle passed to `LoungeBillingUseCase` at composition root. */
export interface LoungeBillingRepositories {
  readonly queries: ILoungeBillingQueryRepository;
  readonly checkout: ILoungeBillingCheckoutRepository;
  readonly webhooks: ILoungeBillingWebhookRepository;
}
