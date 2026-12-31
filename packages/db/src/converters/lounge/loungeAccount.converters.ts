/**
 * @fileoverview Validated Firestore data converters for `lounge_users`, `lounge_subscriptions`, and `lounge_system_counters`.
 */

import type { DocumentData, FirestoreDataConverter, QueryDocumentSnapshot, Timestamp } from '@google-cloud/firestore';
import {
  LOUNGE_DAILY_SIGNUP_CAP_MAX,
  LOUNGE_SUPPORTED_LANGUAGES,
} from '@rebecca/types';
import {
  COLLECTIONS,
  type ConversationLogEntry,
  type LoungeAccountStatus,
  type LoungeCurrency,
  type LoungeRuntimeSettingsDoc,
  type LoungeSubscriptionDoc,
  type LoungeSubscriptionStatus,
  type LoungeSubscriptionTier,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSource,
  type LoungeSystemCounterDoc,
  type LoungeUserDisclaimerConsent,
  type LoungeUserDoc,
  type UserCoreProfile,
} from '../../schema';
import {
  toNonNegativeInteger,
  toNullableLoungeIso,
  toOptionalBoolean,
  toOptionalEnum,
  toOptionalLoungeIso,
  toOptionalNumber,
  toOptionalString,
  toPositiveInteger,
  toRequiredBoolean,
  toRequiredEnum,
  toRequiredFirestoreTimestamp,
  toRequiredLoungeIso,
  toRequiredNumber,
  toRequiredString,
  toValidatedString,
} from '../converter.helpers';

const LOUNGE_ACCOUNT_STATUSES: readonly LoungeAccountStatus[] = ['ACTIVE', 'SUSPENDED', 'DELETING'];
const LOUNGE_SUSPENSION_CATEGORIES: readonly LoungeSuspensionCategory[] = [
  'TOS_VIOLATION',
  'DISPUTE_HOLD',
  'COMPLIANCE_INVESTIGATION',
];
const LOUNGE_SUSPENSION_SOURCES: readonly LoungeSuspensionSource[] = ['ADMIN', 'STRIPE_DISPUTE'];
const LOUNGE_SUBSCRIPTION_TIERS: readonly LoungeSubscriptionTier[] = ['FREE', 'STANDARD'];
const LOUNGE_SUBSCRIPTION_STATUSES: readonly LoungeSubscriptionStatus[] = [
  'NONE',
  'ACTIVE',
  'CANCELING',
  'PAST_DUE',
  'CANCELED',
];
const LOUNGE_CURRENCIES: readonly LoungeCurrency[] = ['JPY', 'USD'];

function parseDisclaimerConsent(
  raw: unknown,
  docId: string,
): LoungeUserDisclaimerConsent {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`Missing "disclaimerConsent" object in lounge_users doc "${docId}"`);
  }
  const consent = raw as Record<string, unknown>;
  const agreedToNonEeaEligibility = toOptionalBoolean(
    consent['agreedToNonEeaEligibility'],
    COLLECTIONS.LOUNGE_USERS,
    docId,
    'disclaimerConsent.agreedToNonEeaEligibility',
  );
  return {
    disclaimerVersion: toPositiveInteger(
      consent['disclaimerVersion'],
      COLLECTIONS.LOUNGE_USERS,
      docId,
      'disclaimerConsent.disclaimerVersion',
    ),
    agreedToGeminiTrainingUsage: toRequiredBoolean(consent['agreedToGeminiTrainingUsage'], COLLECTIONS.LOUNGE_USERS, docId, 'disclaimerConsent.agreedToGeminiTrainingUsage'),
    agreedToZeroPiiProhibition: toRequiredBoolean(consent['agreedToZeroPiiProhibition'], COLLECTIONS.LOUNGE_USERS, docId, 'disclaimerConsent.agreedToZeroPiiProhibition'),
    agreedToOneWayMemoryIsolation: toRequiredBoolean(consent['agreedToOneWayMemoryIsolation'], COLLECTIONS.LOUNGE_USERS, docId, 'disclaimerConsent.agreedToOneWayMemoryIsolation'),
    ...(agreedToNonEeaEligibility !== undefined ? { agreedToNonEeaEligibility } : {}),
    scrolledToBottomAt: toRequiredLoungeIso(
      consent['scrolledToBottomAt'] as Timestamp | Date | string | null | undefined,
      COLLECTIONS.LOUNGE_USERS,
      docId,
      'disclaimerConsent.scrolledToBottomAt',
    ),
    consentedAt: toRequiredLoungeIso(
      consent['consentedAt'] as Timestamp | Date | string | null | undefined,
      COLLECTIONS.LOUNGE_USERS,
      docId,
      'disclaimerConsent.consentedAt',
    ),
  };
}

function parseOptionalCoreProfile(raw: unknown, docId: string): UserCoreProfile | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid non-object field "coreProfile" in ${COLLECTIONS.LOUNGE_USERS} doc "${docId}"`);
  }
  return { ...(raw as Record<string, unknown>) };
}

function parseOptionalEpisodicBuffer(
  raw: unknown,
  docId: string,
): ConversationLogEntry[] | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `Invalid non-array field "episodicBuffer" in ${COLLECTIONS.LOUNGE_USERS} doc "${docId}"`,
    );
  }
  return raw.map((entry, idx): ConversationLogEntry => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(
        `Corrupted episodicBuffer entry at index ${idx} in ${COLLECTIONS.LOUNGE_USERS} doc "${docId}"`,
      );
    }
    const item = entry as Record<string, unknown>;
    const role = item['role'] === 'user' || item['role'] === 'model' ? item['role'] : null;
    if (!role || typeof item['content'] !== 'string') {
      throw new Error(
        `Corrupted episodicBuffer entry at index ${idx} in ${COLLECTIONS.LOUNGE_USERS} doc "${docId}"`,
      );
    }
    const normalized: ConversationLogEntry = {
      role,
      content: item['content'],
    };
    if (typeof item['thought'] === 'string') {
      normalized.thought = item['thought'];
    }
    if (typeof item['sourceMessageId'] === 'string') {
      normalized.sourceMessageId = item['sourceMessageId'];
    }
    if (typeof item['timestamp'] === 'string') {
      normalized.timestamp = item['timestamp'];
    }
    return normalized;
  });
}

/**
 * Converter for isolated `lounge_users` profiles, consent records, and independent Dreaming memory state.
 */
export const loungeUserConverter: FirestoreDataConverter<LoungeUserDoc> = {
  toFirestore(user: LoungeUserDoc): DocumentData {
    const data: DocumentData = {
      xUserId: user.xUserId,
      xHandle: user.xHandle,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      language: user.language,
      timezone: user.timezone,
      onboardingCompleted: user.onboardingCompleted,
      disclaimerConsent: {
        disclaimerVersion: user.disclaimerConsent.disclaimerVersion,
        agreedToGeminiTrainingUsage: user.disclaimerConsent.agreedToGeminiTrainingUsage,
        agreedToZeroPiiProhibition: user.disclaimerConsent.agreedToZeroPiiProhibition,
        agreedToOneWayMemoryIsolation: user.disclaimerConsent.agreedToOneWayMemoryIsolation,
        ...(user.disclaimerConsent.agreedToNonEeaEligibility !== undefined
          ? { agreedToNonEeaEligibility: user.disclaimerConsent.agreedToNonEeaEligibility }
          : {}),
        scrolledToBottomAt: toRequiredFirestoreTimestamp(
          user.disclaimerConsent.scrolledToBottomAt,
          'disclaimerConsent.scrolledToBottomAt',
        ),
        consentedAt: toRequiredFirestoreTimestamp(
          user.disclaimerConsent.consentedAt,
          'disclaimerConsent.consentedAt',
        ),
      },
      createdAt: toRequiredFirestoreTimestamp(user.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(user.updatedAt, 'updatedAt'),
      lastLoginAt: toRequiredFirestoreTimestamp(user.lastLoginAt, 'lastLoginAt'),
    };
    if (user.countryCode !== undefined) {
      data['countryCode'] = user.countryCode;
    }
    if (user.isEeaResident !== undefined) {
      data['isEeaResident'] = user.isEeaResident;
    }
    if (user.preferredCurrency !== undefined) {
      data['preferredCurrency'] = user.preferredCurrency;
    }
    if (user.coreProfile !== undefined) {
      data['coreProfile'] = user.coreProfile;
    }
    if (user.episodicBuffer !== undefined) {
      data['episodicBuffer'] = user.episodicBuffer;
    }
    if (user.lastDreamedAt !== undefined) {
      data['lastDreamedAt'] = toRequiredFirestoreTimestamp(user.lastDreamedAt, 'lastDreamedAt');
    }
    if (user.suspendedAt !== undefined) {
      data['suspendedAt'] = toRequiredFirestoreTimestamp(user.suspendedAt, 'suspendedAt');
    }
    if (user.suspendedBy !== undefined) {
      data['suspendedBy'] = user.suspendedBy;
    }
    if (user.suspensionCategory !== undefined) {
      data['suspensionCategory'] = user.suspensionCategory;
    }
    if (user.suspensionSource !== undefined) {
      data['suspensionSource'] = user.suspensionSource;
    }
    if (user.suspensionReason !== undefined) {
      data['suspensionReason'] = user.suspensionReason;
    }
    if (user.deletionHoldUntil !== undefined) {
      data['deletionHoldUntil'] = toRequiredFirestoreTimestamp(
        user.deletionHoldUntil,
        'deletionHoldUntil',
      );
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeUserDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const coreProfile = parseOptionalCoreProfile(data['coreProfile'], id);
    const episodicBuffer = parseOptionalEpisodicBuffer(data['episodicBuffer'], id);
    const lastDreamedAt = toOptionalLoungeIso(
      data['lastDreamedAt'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'lastDreamedAt',
    );
    const countryCode = toOptionalString(
      data['countryCode'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'countryCode',
    );
    const isEeaResident = toOptionalBoolean(
      data['isEeaResident'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'isEeaResident',
    );
    const preferredCurrency = toOptionalEnum(
      data['preferredCurrency'],
      LOUNGE_CURRENCIES,
      COLLECTIONS.LOUNGE_USERS,
      id,
      'preferredCurrency',
    );
    const suspendedAt = toOptionalLoungeIso(
      data['suspendedAt'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'suspendedAt',
    );
    const suspendedBy = toOptionalString(
      data['suspendedBy'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'suspendedBy',
    );
    const suspensionCategory = toOptionalEnum(
      data['suspensionCategory'],
      LOUNGE_SUSPENSION_CATEGORIES,
      COLLECTIONS.LOUNGE_USERS,
      id,
      'suspensionCategory',
    );
    const suspensionSource = toOptionalEnum(
      data['suspensionSource'],
      LOUNGE_SUSPENSION_SOURCES,
      COLLECTIONS.LOUNGE_USERS,
      id,
      'suspensionSource',
    );
    const suspensionReason = toOptionalString(
      data['suspensionReason'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'suspensionReason',
    );
    const deletionHoldUntil = toOptionalLoungeIso(
      data['deletionHoldUntil'],
      COLLECTIONS.LOUNGE_USERS,
      id,
      'deletionHoldUntil',
    );
    return {
      uid: id,
      xUserId: toRequiredString(data['xUserId'], COLLECTIONS.LOUNGE_USERS, id, 'xUserId'),
      xHandle: toRequiredString(data['xHandle'], COLLECTIONS.LOUNGE_USERS, id, 'xHandle'),
      displayName: toRequiredString(data['displayName'], COLLECTIONS.LOUNGE_USERS, id, 'displayName'),
      avatarUrl: toValidatedString(data['avatarUrl'], COLLECTIONS.LOUNGE_USERS, id, 'avatarUrl'),
      status: toRequiredEnum(data['status'], LOUNGE_ACCOUNT_STATUSES, COLLECTIONS.LOUNGE_USERS, id, 'status'),
      language: toRequiredEnum(data['language'], LOUNGE_SUPPORTED_LANGUAGES, COLLECTIONS.LOUNGE_USERS, id, 'language'),
      timezone: toRequiredString(data['timezone'], COLLECTIONS.LOUNGE_USERS, id, 'timezone'),
      onboardingCompleted: toRequiredBoolean(
        data['onboardingCompleted'],
        COLLECTIONS.LOUNGE_USERS,
        id,
        'onboardingCompleted',
      ),
      ...(countryCode !== undefined ? { countryCode } : {}),
      ...(isEeaResident !== undefined ? { isEeaResident } : {}),
      ...(preferredCurrency !== undefined ? { preferredCurrency } : {}),
      disclaimerConsent: parseDisclaimerConsent(data['disclaimerConsent'], id),
      ...(coreProfile !== undefined ? { coreProfile } : {}),
      ...(episodicBuffer !== undefined ? { episodicBuffer } : {}),
      ...(lastDreamedAt !== undefined ? { lastDreamedAt } : {}),
      ...(suspendedAt !== undefined ? { suspendedAt } : {}),
      ...(suspendedBy !== undefined ? { suspendedBy } : {}),
      ...(suspensionCategory !== undefined ? { suspensionCategory } : {}),
      ...(suspensionSource !== undefined ? { suspensionSource } : {}),
      ...(suspensionReason !== undefined ? { suspensionReason } : {}),
      ...(deletionHoldUntil !== undefined ? { deletionHoldUntil } : {}),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_USERS, id, 'createdAt'),
      updatedAt: toRequiredLoungeIso(data['updatedAt'], COLLECTIONS.LOUNGE_USERS, id, 'updatedAt'),
      lastLoginAt: toRequiredLoungeIso(data['lastLoginAt'], COLLECTIONS.LOUNGE_USERS, id, 'lastLoginAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_subscriptions` tier, Stripe reference, and hybrid quota documents.
 * Enforces strict required fields on all greenfield reads without silent coercion.
 */
export const loungeSubscriptionConverter: FirestoreDataConverter<LoungeSubscriptionDoc> = {
  toFirestore(sub: LoungeSubscriptionDoc): DocumentData {
    const data: DocumentData = {
      tier: sub.tier,
      status: sub.status,
      dailyTurnQuota: sub.dailyTurnQuota,
      dailyRemainingTurns: sub.dailyRemainingTurns,
      purchasedRemainingTurns: sub.purchasedRemainingTurns,
      remainingChatTurns: sub.remainingChatTurns,
      earliestLotExpiresAt:
        sub.earliestLotExpiresAt === null
          ? null
          : toRequiredFirestoreTimestamp(sub.earliestLotExpiresAt, 'earliestLotExpiresAt'),
      lastDailyResetAt: toRequiredFirestoreTimestamp(sub.lastDailyResetAt, 'lastDailyResetAt'),
      lastQuotaResetTimezone: sub.lastQuotaResetTimezone,
      nextDailyResetAt: toRequiredFirestoreTimestamp(sub.nextDailyResetAt, 'nextDailyResetAt'),
      currentPeriodEnd:
        sub.currentPeriodEnd === null
          ? null
          : toRequiredFirestoreTimestamp(sub.currentPeriodEnd, 'currentPeriodEnd'),
      trialTicketUsed: sub.trialTicketUsed,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      todaysConsumedDailyTurns: sub.todaysConsumedDailyTurns,
      updatedAt: toRequiredFirestoreTimestamp(sub.updatedAt, 'updatedAt'),
    };
    if (sub.billingCurrency !== undefined) {
      data['billingCurrency'] = sub.billingCurrency;
    }
    if (sub.stripeCustomerId !== undefined) {
      data['stripeCustomerId'] = sub.stripeCustomerId;
    }
    if (sub.stripeSubscriptionId !== undefined) {
      data['stripeSubscriptionId'] = sub.stripeSubscriptionId;
    }
    if (sub.stripeScheduleId !== undefined) {
      data['stripeScheduleId'] = sub.stripeScheduleId;
    }
    if (sub.lastProcessedInvoiceId !== undefined) {
      data['lastProcessedInvoiceId'] = sub.lastProcessedInvoiceId;
    }
    if (sub.todaysSearchCount !== undefined) {
      data['todaysSearchCount'] = sub.todaysSearchCount;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeSubscriptionDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const tier = toRequiredEnum(
      data['tier'],
      LOUNGE_SUBSCRIPTION_TIERS,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'tier',
    );
    const status = toRequiredEnum(
      data['status'],
      LOUNGE_SUBSCRIPTION_STATUSES,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'status',
    );
    const updatedAt = toRequiredLoungeIso(
      data['updatedAt'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'updatedAt',
    );
    const dailyTurnQuota = toRequiredNumber(
      data['dailyTurnQuota'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'dailyTurnQuota',
    );
    const remainingChatTurns = toRequiredNumber(
      data['remainingChatTurns'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'remainingChatTurns',
    );
    const dailyRemainingTurns = toRequiredNumber(
      data['dailyRemainingTurns'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'dailyRemainingTurns',
    );
    const purchasedRemainingTurns = toRequiredNumber(
      data['purchasedRemainingTurns'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'purchasedRemainingTurns',
    );
    const nextDailyResetAt = toRequiredLoungeIso(
      data['nextDailyResetAt'] as Timestamp | Date | string | null | undefined,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'nextDailyResetAt',
    );
    const lastDailyResetAt = toRequiredLoungeIso(
      data['lastDailyResetAt'] as Timestamp | Date | string | null | undefined,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'lastDailyResetAt',
    );
    const lastQuotaResetTimezone = toRequiredString(
      data['lastQuotaResetTimezone'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'lastQuotaResetTimezone',
    );
    const earliestLotExpiresAt = toNullableLoungeIso(
      data['earliestLotExpiresAt'] as Timestamp | Date | string | null | undefined,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'earliestLotExpiresAt',
    );
    const trialTicketUsed = toRequiredBoolean(
      data['trialTicketUsed'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'trialTicketUsed',
    );
    const cancelAtPeriodEnd = toRequiredBoolean(
      data['cancelAtPeriodEnd'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'cancelAtPeriodEnd',
    );
    const todaysConsumedDailyTurns = toRequiredNumber(
      data['todaysConsumedDailyTurns'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'todaysConsumedDailyTurns',
    );
    const billingCurrency = toOptionalEnum(
      data['billingCurrency'],
      LOUNGE_CURRENCIES,
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'billingCurrency',
    );
    const stripeCustomerId = toOptionalString(
      data['stripeCustomerId'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'stripeCustomerId',
    );
    const stripeSubscriptionId = toOptionalString(
      data['stripeSubscriptionId'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'stripeSubscriptionId',
    );
    const stripeScheduleId = toOptionalString(
      data['stripeScheduleId'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'stripeScheduleId',
    );
    const lastProcessedInvoiceId = toOptionalString(
      data['lastProcessedInvoiceId'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'lastProcessedInvoiceId',
    );
    const todaysSearchCount = toOptionalNumber(
      data['todaysSearchCount'],
      COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
      id,
      'todaysSearchCount',
    );
    return {
      uid: id,
      tier,
      status,
      ...(billingCurrency !== undefined ? { billingCurrency } : {}),
      dailyTurnQuota,
      dailyRemainingTurns,
      purchasedRemainingTurns,
      remainingChatTurns,
      earliestLotExpiresAt,
      lastDailyResetAt,
      lastQuotaResetTimezone,
      nextDailyResetAt,
      currentPeriodEnd: toNullableLoungeIso(
        data['currentPeriodEnd'] as Timestamp | Date | string | null | undefined,
        COLLECTIONS.LOUNGE_SUBSCRIPTIONS,
        id,
        'currentPeriodEnd',
      ),
      trialTicketUsed,
      cancelAtPeriodEnd,
      todaysConsumedDailyTurns,
      ...(stripeCustomerId !== undefined ? { stripeCustomerId } : {}),
      ...(stripeSubscriptionId !== undefined ? { stripeSubscriptionId } : {}),
      ...(stripeScheduleId !== undefined ? { stripeScheduleId } : {}),
      ...(lastProcessedInvoiceId !== undefined ? { lastProcessedInvoiceId } : {}),
      ...(todaysSearchCount !== undefined ? { todaysSearchCount } : {}),
      updatedAt,
    };
  },
};

const UTC_DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidUtcDateKey(value: string): boolean {
  if (!UTC_DATE_KEY_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function assertValidCounterFields(dateUtc: unknown, count: unknown, docId: string): {
  readonly dateUtc: string;
  readonly count: number;
} {
  if (typeof dateUtc !== 'string' || !isValidUtcDateKey(dateUtc)) {
    throw new Error(
      `Invalid or missing "dateUtc" (expected YYYY-MM-DD) in ${COLLECTIONS.LOUNGE_SYSTEM_COUNTERS} doc "${docId}"`,
    );
  }
  const validatedCount = toNonNegativeInteger(
    count,
    COLLECTIONS.LOUNGE_SYSTEM_COUNTERS,
    docId,
    'count',
  );
  return { dateUtc, count: validatedCount };
}

/**
 * Converter for distributed UTC daily counters stored in `lounge_system_counters` (30-day TTL).
 */
export const loungeSystemCounterConverter: FirestoreDataConverter<LoungeSystemCounterDoc> = {
  toFirestore(counter: LoungeSystemCounterDoc): DocumentData {
    const { dateUtc, count } = assertValidCounterFields(counter.dateUtc, counter.count, counter.id);
    return {
      dateUtc,
      count,
      updatedAt: toRequiredFirestoreTimestamp(counter.updatedAt, 'updatedAt'),
      expireAt: toRequiredFirestoreTimestamp(counter.expireAt, 'expireAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeSystemCounterDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const { dateUtc, count } = assertValidCounterFields(data['dateUtc'], data['count'], id);
    return {
      id,
      dateUtc,
      count,
      updatedAt: toRequiredLoungeIso(
        data['updatedAt'],
        COLLECTIONS.LOUNGE_SYSTEM_COUNTERS,
        id,
        'updatedAt',
      ),
      expireAt: toRequiredLoungeIso(
        data['expireAt'],
        COLLECTIONS.LOUNGE_SYSTEM_COUNTERS,
        id,
        'expireAt',
      ),
    };
  },
};

function assertValidGlobalDailySignupCap(value: unknown, docId: string): number | null {
  if (value === null) {
    return null;
  }
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > LOUNGE_DAILY_SIGNUP_CAP_MAX
  ) {
    throw new Error(
      `Invalid "globalDailySignupCap" (expected null or integer in [0, ${LOUNGE_DAILY_SIGNUP_CAP_MAX}]) in ${COLLECTIONS.LOUNGE_RUNTIME_SETTINGS} doc "${docId}"`,
    );
  }
  return value;
}

function assertNonBlankUpdatedBy(value: unknown, docId: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `Invalid or missing string field "updatedBy" in ${COLLECTIONS.LOUNGE_RUNTIME_SETTINGS} doc "${docId}"`,
    );
  }
  return value.trim();
}

/**
 * Converter for persistent (non-TTL) Private Lounge runtime settings (`lounge_runtime_settings`).
 */
export const loungeRuntimeSettingsConverter: FirestoreDataConverter<LoungeRuntimeSettingsDoc> = {
  toFirestore(settings: LoungeRuntimeSettingsDoc): DocumentData {
    const globalDailySignupCap = assertValidGlobalDailySignupCap(
      settings.globalDailySignupCap,
      settings.id,
    );
    const updatedBy = assertNonBlankUpdatedBy(settings.updatedBy, settings.id);
    return {
      globalDailySignupCap,
      updatedAt: toRequiredFirestoreTimestamp(settings.updatedAt, 'updatedAt'),
      updatedBy,
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeRuntimeSettingsDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      globalDailySignupCap: assertValidGlobalDailySignupCap(data['globalDailySignupCap'], id),
      updatedAt: toRequiredLoungeIso(
        data['updatedAt'],
        COLLECTIONS.LOUNGE_RUNTIME_SETTINGS,
        id,
        'updatedAt',
      ),
      updatedBy: assertNonBlankUpdatedBy(data['updatedBy'], id),
    };
  },
};
