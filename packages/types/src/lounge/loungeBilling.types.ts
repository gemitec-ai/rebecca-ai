/**
 * @fileoverview Private Lounge credit lot, quota ledger, anti-fraud grant, checkout, portal, and billing DTOs.
 */

import type {
  LoungeCreditCurrency,
  LoungeCreditLotStatus,
  LoungeCurrency,
  LoungeOrderStatus,
  LoungePortalFlow,
  LoungeProductId,
  LoungeQuotaDeltaType,
  LoungeSubscription,
  LoungeSubscriptionStatus,
} from './loungeCore.types';

/**
 * Public client-facing representation of a non-zero or historical credit lot.
 * Excludes server-only Stripe PaymentIntent identifiers.
 */
export interface LoungeCreditLot {
  id: string;
  uid: string;
  productId: Extract<LoungeProductId, 'WELCOME_BONUS_20' | 'TRIAL_TICKET_50' | 'CHARGE_TICKET_100'>;
  isPaid: boolean;
  initialTurns: number;
  remainingTurns: number;
  currency: LoungeCreditCurrency;
  /** Price paid in minor currency units (`0` for welcome bonus, integer yen for JPY, cents for USD). */
  unitAmount: number;
  status: LoungeCreditLotStatus;
  /** Anchored strictly to Stripe `PaymentIntent.created` (ISO 8601), or grant time for free lots. */
  purchasedAt: string;
  /** Expiration timestamp (`purchasedAt + 60 days` for newly issued lots; legacy lots retain persisted timestamps) in ISO 8601. */
  expiresAt: string;
}

/**
 * Full Firestore-persisted document in `lounge_credit_lots`.
 * Indexed by composite `(uid, status, expiresAt)` for FIFO consumption/expiry, composite `(uid, stripePaymentIntentId)`
 * for owner-scoped order joins, and single-field `stripePaymentIntentId` for Stripe refund/dispute webhook attribution.
 */
export interface LoungeCreditLotDoc extends LoungeCreditLot {
  stripePaymentIntentId?: string;
}

/**
 * Projects a server `LoungeCreditLotDoc` to a safe client `LoungeCreditLot`.
 */
export function toPublicLoungeCreditLot(doc: LoungeCreditLotDoc): LoungeCreditLot {
  return {
    id: doc.id,
    uid: doc.uid,
    productId: doc.productId,
    isPaid: doc.isPaid,
    initialTurns: doc.initialTurns,
    remainingTurns: doc.remainingTurns,
    currency: doc.currency,
    unitAmount: doc.unitAmount,
    status: doc.status,
    purchasedAt: doc.purchasedAt,
    expiresAt: doc.expiresAt,
  };
}

/**
 * Operational quota audit ledger record persisted in `lounge_quota_ledger` with a 180-day Firestore TTL.
 */
export interface LoungeQuotaLedgerDoc {
  id: string;
  uid: string;
  deltaType: LoungeQuotaDeltaType;
  deltaDaily: number;
  deltaPurchased: number;
  balanceTotalAfter: number;
  lotId?: string;
  referenceId: string;
  createdAt: string;
  /** ISO 8601 expiration timestamp backing the 180-day Firestore TTL policy. */
  expireAt: string;
}

/**
 * Non-PII anti-fraud grant tracker persisted in `lounge_trial_grants`.
 * Never stores `uid`, X handles, or Stripe session/customer IDs so deleted users remain anonymized.
 */
export interface LoungeTrialGrantDoc {
  /** Keyed by `HMAC-SHA256(secret[keyVersion], xUserId)`. */
  xUserIdHash: string;
  /** Keyring version (`>= 1`) used to compute `xUserIdHash`. */
  keyVersion: number;
  riskStatus: 'OK' | 'DISPUTE_BLOCKED' | 'SUSPENDED_BLOCKED';
  welcomeBonusGrantedAt?: string;
  trialTicketGrantedAt?: string;
  /** ISO 8601 retention limit (e.g. 3 years anti-abuse retention). */
  retainUntil: string;
}

/**
 * Purchaser-selectable product catalog entry rendered in Billing Tab 1.
 */
export interface LoungeBillingProductDto {
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
  mode: 'payment' | 'subscription';
  currency: LoungeCurrency;
  unitAmountMinor: number;
  formattedPrice: string;
  grantedTurns: number;
  /** Lot validity in days (`60` for newly issued one-time tickets; `null` for daily-resetting subscription). */
  validityDays: number | null;
  taxInclusive: boolean;
  promotionCodesAllowed: boolean;
  /** True when a Stripe Price ID and Stripe gateway are configured for this product & currency on the server. */
  available: boolean;
  eligible: boolean;
  ineligibleReason?:
    | 'COMING_SOON'
    | 'TRIAL_ALREADY_USED'
    | 'SUBSCRIPTION_ALREADY_ACTIVE'
    | 'GEO_BLOCKED'
    | 'NEW_PURCHASES_PAUSED'
    | 'ACCOUNT_SUSPENDED';
}

/**
 * Catalog and eligibility payload returned by `GET /api/v1/lounge/billing/catalog`.
 */
export interface LoungeBillingCatalogDto {
  currency: LoungeCurrency;
  currencyLocked: boolean;
  countryCode: string;
  isEeaResident: boolean;
  phase2EeaEnabled: boolean;
  /** True when new paid checkouts and subscription resumes are temporarily paused by the operator. */
  newPurchasesPaused?: boolean;
  trialEligible: boolean;
  subscriptionStatus: LoungeSubscriptionStatus;
  products: LoungeBillingProductDto[];
}

/**
 * Request DTO creating a Stripe Checkout Session (`POST /api/v1/lounge/billing/checkout`).
 * All ASCT disclosure checkboxes default to unchecked client-side and must be `true`.
 */
export interface LoungeCreateCheckoutRequestDto {
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;
  acceptedPurchaseDisclosure: boolean;
  acceptedAutoRenewalOptIn: boolean;
  confirmedAdultOrParentalConsent: boolean;
  euDigitalWaiverAccepted?: boolean;
}

/**
 * Response DTO returning the hosted Stripe Checkout redirect URL and masked session ID.
 */
export interface LoungeCreateCheckoutResponseDto {
  checkoutUrl: string;
  sessionIdMasked: string;
}

/**
 * Request DTO for immediate post-Checkout verification (`POST /api/v1/lounge/billing/checkout/verify`).
 */
export interface LoungeVerifyCheckoutRequestDto {
  sessionId: string;
}

/**
 * Response DTO returning updated quota projection after synchronous Checkout verification.
 */
export interface LoungeVerifyCheckoutResponseDto {
  subscription: LoungeSubscription;
  verified: boolean;
  autoRefundedConflict?: boolean;
}

/**
 * Request DTO generating a deep-linked Stripe Customer Portal URL (`POST /api/v1/lounge/billing/portal`).
 */
export interface LoungeCreatePortalRequestDto {
  flow: LoungePortalFlow;
}

/**
 * Response DTO containing the single-use Stripe Customer Portal URL.
 */
export interface LoungeCreatePortalResponseDto {
  portalUrl: string;
}

/**
 * Detailed turn-bucket breakdown rendered inside Billing Tab 2 (`Subscription Management`).
 */
export interface LoungeQuotaBreakdownDto {
  dailyTurnQuota: number;
  dailyRemainingTurns: number;
  purchasedRemainingTurns: number;
  remainingChatTurns: number;
  activeLots: LoungeCreditLot[];
  nextDailyResetAt: string;
  consumptionOrder: readonly ['DAILY', 'LOT_FIFO'];
  phase2EuWithdrawalEligible?: boolean;
}

/**
 * Proactive non-intrusive reminder when an active ticket lot expires within 14 days.
 */
export interface LoungeExpiringLotWarningDto {
  hoursRemaining: number;
  expiringTurns: number;
  expiresAt: string;
}

/**
 * Detailed subscription and quota breakdown payload returned by `GET /api/v1/lounge/billing/subscription`.
 */
export interface LoungeSubscriptionDetailResponseDto {
  subscription: LoungeSubscription;
  quotaBreakdown: LoungeQuotaBreakdownDto;
  expiringSoonWarning?: LoungeExpiringLotWarningDto;
}

/**
 * Response DTO returning synchronized subscription state after resuming a cancel-scheduled subscription
 * (`POST /api/v1/lounge/billing/subscription/resume`).
 */
export interface LoungeResumeSubscriptionResponseDto {
  subscription: LoungeSubscription;
  resumed: boolean;
}

/**
 * Request DTO for Phase 2 EEA statutory 14-day electronic withdrawal (`POST /api/v1/lounge/billing/eu-withdrawal`).
 */
export interface LoungeEuWithdrawalRequestDto {
  targetType: 'SUBSCRIPTION' | 'CREDIT_LOT';
  targetId: string;
  confirmedWithdrawal: boolean;
}

/**
 * Response DTO confirming Phase 2 EEA withdrawal execution, Stripe refund, and in-app/Stripe confirmation channel.
 */
export interface LoungeEuWithdrawalResponseDto {
  withdrawnAt: string;
  refundId: string;
  refundedAmountMinor: number;
  currency: LoungeCurrency;
  revokedTurns: number;
  confirmationChannel: 'STRIPE_RECEIPT_AND_IN_APP';
  subscription: LoungeSubscription;
}

/**
 * Normalized Stripe Charge order record serialized by `GET /api/v1/lounge/billing/orders`.
 */
export interface LoungeBillingOrderItemDto {
  chargeId: string;
  productId: Exclude<LoungeProductId, 'WELCOME_BONUS_20'> | 'UNKNOWN';
  status: LoungeOrderStatus;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: LoungeCurrency;
  createdAt: string;
  receiptAvailable: boolean;
  remainingTurns?: number;
  initialTurns?: number;
  lotStatus?: LoungeCreditLotStatus;
  expiresAt?: string;
}

/**
 * Cursor-paginated purchase history response returned by `GET /api/v1/lounge/billing/orders`.
 */
export interface LoungeBillingOrdersResponseDto {
  orders: LoungeBillingOrderItemDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Response DTO returning an ownership-verified Stripe hosted receipt URL.
 */
export interface LoungeBillingReceiptResponseDto {
  receiptUrl: string;
}
