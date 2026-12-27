/**
 * @fileoverview Validated Firestore data converters for `lounge_processed_events`, `lounge_credit_lots`, `lounge_quota_ledger`, and `lounge_trial_grants`.
 */

import type { DocumentData, FirestoreDataConverter, QueryDocumentSnapshot } from '@google-cloud/firestore';
import {
  COLLECTIONS,
  type LoungeCreditCurrency,
  type LoungeCreditLotDoc,
  type LoungeCreditLotStatus,
  type LoungeProcessedEventDoc,
  type LoungeQuotaDeltaType,
  type LoungeQuotaLedgerDoc,
  type LoungeTrialGrantDoc,
} from '../../schema';
import {
  toNonNegativeInteger,
  toOptionalLoungeIso,
  toOptionalString,
  toPositiveInteger,
  toRequiredBoolean,
  toRequiredEnum,
  toRequiredFirestoreTimestamp,
  toRequiredLoungeIso,
  toRequiredNumber,
  toRequiredString,
} from '../converter.helpers';

const LOUNGE_CREDIT_CURRENCIES: readonly LoungeCreditCurrency[] = ['NONE', 'JPY', 'USD'];
const LOUNGE_CREDIT_LOT_PRODUCTS: ReadonlyArray<LoungeCreditLotDoc['productId']> = [
  'WELCOME_BONUS_20',
  'TRIAL_TICKET_50',
  'CHARGE_TICKET_100',
];
const LOUNGE_CREDIT_LOT_STATUSES: readonly LoungeCreditLotStatus[] = [
  'ACTIVE',
  'EXHAUSTED',
  'EXPIRED',
  'REVOKED',
];
const LOUNGE_QUOTA_DELTA_TYPES: readonly LoungeQuotaDeltaType[] = [
  'RESERVE_DAILY',
  'RESERVE_LOT',
  'COMPENSATION_REFUND',
  'GRANT_WELCOME',
  'GRANT_LOT',
  'DAILY_RESET',
  'REFUND_CLAWBACK',
  'UPGRADE_TOPUP',
];
const LOUNGE_TRIAL_RISK_STATUSES: ReadonlyArray<LoungeTrialGrantDoc['riskStatus']> = [
  'OK',
  'DISPUTE_BLOCKED',
  'SUSPENDED_BLOCKED',
];

const LOUNGE_TRIAL_FORBIDDEN_PII_FIELDS = [
  'uid',
  'grantedUid',
  'xUserId',
  'xHandle',
  'displayName',
  'email',
  'stripeCustomerId',
  'stripeSessionId',
  'sessionId',
] as const;

function assertNoTrialGrantPii(record: Record<string, unknown>, docId: string): void {
  for (const field of LOUNGE_TRIAL_FORBIDDEN_PII_FIELDS) {
    if (record[field] !== undefined) {
      throw new Error(
        `Forbidden PII field "${field}" detected in ${COLLECTIONS.LOUNGE_TRIAL_GRANTS} doc "${docId}"`,
      );
    }
  }
}

/**
 * Converter for isolated `lounge_processed_events` Stripe/webhook idempotency records.
 */
export const loungeProcessedEventConverter: FirestoreDataConverter<LoungeProcessedEventDoc> = {
  toFirestore(event: LoungeProcessedEventDoc): DocumentData {
    const data: DocumentData = {
      eventType: event.eventType,
      processedAt: toRequiredFirestoreTimestamp(event.processedAt, 'processedAt'),
    };
    if (event.uid !== undefined) {
      data['uid'] = event.uid;
    }
    if (event.targetId !== undefined) {
      data['targetId'] = event.targetId;
    }
    if (event.expireAt !== undefined) {
      data['expireAt'] = toRequiredFirestoreTimestamp(event.expireAt, 'expireAt');
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeProcessedEventDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const uid = toOptionalString(data['uid'], COLLECTIONS.LOUNGE_PROCESSED_EVENTS, id, 'uid');
    const targetId = toOptionalString(
      data['targetId'],
      COLLECTIONS.LOUNGE_PROCESSED_EVENTS,
      id,
      'targetId',
    );
    const expireAt = toOptionalLoungeIso(
      data['expireAt'],
      COLLECTIONS.LOUNGE_PROCESSED_EVENTS,
      id,
      'expireAt',
    );
    return {
      eventId: id,
      eventType: toRequiredString(data['eventType'], COLLECTIONS.LOUNGE_PROCESSED_EVENTS, id, 'eventType'),
      ...(uid !== undefined ? { uid } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
      processedAt: toRequiredLoungeIso(data['processedAt'], COLLECTIONS.LOUNGE_PROCESSED_EVENTS, id, 'processedAt'),
      ...(expireAt !== undefined ? { expireAt } : {}),
    };
  },
};

/**
 * Converter for isolated `lounge_credit_lots` promotional and paid credit buckets.
 */
export const loungeCreditLotConverter: FirestoreDataConverter<LoungeCreditLotDoc> = {
  toFirestore(lot: LoungeCreditLotDoc): DocumentData {
    const data: DocumentData = {
      uid: lot.uid,
      productId: lot.productId,
      isPaid: lot.isPaid,
      initialTurns: lot.initialTurns,
      remainingTurns: lot.remainingTurns,
      currency: lot.currency,
      unitAmount: lot.unitAmount,
      status: lot.status,
      purchasedAt: toRequiredFirestoreTimestamp(lot.purchasedAt, 'purchasedAt'),
      expiresAt: toRequiredFirestoreTimestamp(lot.expiresAt, 'expiresAt'),
    };
    if (lot.stripePaymentIntentId !== undefined) {
      data['stripePaymentIntentId'] = lot.stripePaymentIntentId;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeCreditLotDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const stripePaymentIntentId = toOptionalString(
      data['stripePaymentIntentId'],
      COLLECTIONS.LOUNGE_CREDIT_LOTS,
      id,
      'stripePaymentIntentId',
    );
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_CREDIT_LOTS, id, 'uid'),
      productId: toRequiredEnum(
        data['productId'],
        LOUNGE_CREDIT_LOT_PRODUCTS,
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'productId',
      ),
      isPaid: toRequiredBoolean(data['isPaid'], COLLECTIONS.LOUNGE_CREDIT_LOTS, id, 'isPaid'),
      initialTurns: toPositiveInteger(
        data['initialTurns'],
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'initialTurns',
      ),
      remainingTurns: toNonNegativeInteger(
        data['remainingTurns'],
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'remainingTurns',
      ),
      currency: toRequiredEnum(
        data['currency'],
        LOUNGE_CREDIT_CURRENCIES,
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'currency',
      ),
      unitAmount: toNonNegativeInteger(
        data['unitAmount'],
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'unitAmount',
      ),
      status: toRequiredEnum(
        data['status'],
        LOUNGE_CREDIT_LOT_STATUSES,
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'status',
      ),
      ...(stripePaymentIntentId !== undefined ? { stripePaymentIntentId } : {}),
      purchasedAt: toRequiredLoungeIso(
        data['purchasedAt'],
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'purchasedAt',
      ),
      expiresAt: toRequiredLoungeIso(
        data['expiresAt'],
        COLLECTIONS.LOUNGE_CREDIT_LOTS,
        id,
        'expiresAt',
      ),
    };
  },
};

/**
 * Converter for isolated `lounge_quota_ledger` 180-day TTL operational quota mutation records.
 */
export const loungeQuotaLedgerConverter: FirestoreDataConverter<LoungeQuotaLedgerDoc> = {
  toFirestore(entry: LoungeQuotaLedgerDoc): DocumentData {
    const data: DocumentData = {
      uid: entry.uid,
      deltaType: entry.deltaType,
      deltaDaily: entry.deltaDaily,
      deltaPurchased: entry.deltaPurchased,
      balanceTotalAfter: entry.balanceTotalAfter,
      referenceId: entry.referenceId,
      createdAt: toRequiredFirestoreTimestamp(entry.createdAt, 'createdAt'),
      expireAt: toRequiredFirestoreTimestamp(entry.expireAt, 'expireAt'),
    };
    if (entry.lotId !== undefined) {
      data['lotId'] = entry.lotId;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeQuotaLedgerDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const lotId = toOptionalString(data['lotId'], COLLECTIONS.LOUNGE_QUOTA_LEDGER, id, 'lotId');
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_QUOTA_LEDGER, id, 'uid'),
      deltaType: toRequiredEnum(
        data['deltaType'],
        LOUNGE_QUOTA_DELTA_TYPES,
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'deltaType',
      ),
      deltaDaily: toRequiredNumber(data['deltaDaily'], COLLECTIONS.LOUNGE_QUOTA_LEDGER, id, 'deltaDaily'),
      deltaPurchased: toRequiredNumber(
        data['deltaPurchased'],
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'deltaPurchased',
      ),
      balanceTotalAfter: toNonNegativeInteger(
        data['balanceTotalAfter'],
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'balanceTotalAfter',
      ),
      ...(lotId !== undefined ? { lotId } : {}),
      referenceId: toRequiredString(
        data['referenceId'],
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'referenceId',
      ),
      createdAt: toRequiredLoungeIso(
        data['createdAt'],
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'createdAt',
      ),
      expireAt: toRequiredLoungeIso(
        data['expireAt'],
        COLLECTIONS.LOUNGE_QUOTA_LEDGER,
        id,
        'expireAt',
      ),
    };
  },
};

/**
 * Converter for non-PII `lounge_trial_grants` anti-fraud grant records.
 * Rejects any PII keys (`uid`, `xUserId`, `email`, `stripeCustomerId`, `stripeSessionId`) on read/write.
 */
export const loungeTrialGrantConverter: FirestoreDataConverter<LoungeTrialGrantDoc> = {
  toFirestore(grant: LoungeTrialGrantDoc): DocumentData {
    assertNoTrialGrantPii(grant as unknown as Record<string, unknown>, grant.xUserIdHash);
    const data: DocumentData = {
      keyVersion: grant.keyVersion,
      riskStatus: grant.riskStatus,
      retainUntil: toRequiredFirestoreTimestamp(grant.retainUntil, 'retainUntil'),
    };
    if (grant.welcomeBonusGrantedAt !== undefined) {
      data['welcomeBonusGrantedAt'] = toRequiredFirestoreTimestamp(
        grant.welcomeBonusGrantedAt,
        'welcomeBonusGrantedAt',
      );
    }
    if (grant.trialTicketGrantedAt !== undefined) {
      data['trialTicketGrantedAt'] = toRequiredFirestoreTimestamp(
        grant.trialTicketGrantedAt,
        'trialTicketGrantedAt',
      );
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeTrialGrantDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    assertNoTrialGrantPii(data, id);
    const welcomeBonusGrantedAt = toOptionalLoungeIso(
      data['welcomeBonusGrantedAt'],
      COLLECTIONS.LOUNGE_TRIAL_GRANTS,
      id,
      'welcomeBonusGrantedAt',
    );
    const trialTicketGrantedAt = toOptionalLoungeIso(
      data['trialTicketGrantedAt'],
      COLLECTIONS.LOUNGE_TRIAL_GRANTS,
      id,
      'trialTicketGrantedAt',
    );
    return {
      xUserIdHash: id,
      keyVersion: toPositiveInteger(
        data['keyVersion'],
        COLLECTIONS.LOUNGE_TRIAL_GRANTS,
        id,
        'keyVersion',
      ),
      riskStatus: toRequiredEnum(
        data['riskStatus'],
        LOUNGE_TRIAL_RISK_STATUSES,
        COLLECTIONS.LOUNGE_TRIAL_GRANTS,
        id,
        'riskStatus',
      ),
      ...(welcomeBonusGrantedAt !== undefined ? { welcomeBonusGrantedAt } : {}),
      ...(trialTicketGrantedAt !== undefined ? { trialTicketGrantedAt } : {}),
      retainUntil: toRequiredLoungeIso(
        data['retainUntil'],
        COLLECTIONS.LOUNGE_TRIAL_GRANTS,
        id,
        'retainUntil',
      ),
    };
  },
};
