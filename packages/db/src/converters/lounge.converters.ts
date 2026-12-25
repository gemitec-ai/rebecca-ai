/**
 * @fileoverview Validated Firestore data converters for isolated Private Lounge (`lounge_*`) collections.
 */

import { FieldValue, type DocumentData, type FirestoreDataConverter, type QueryDocumentSnapshot, type Timestamp } from '@google-cloud/firestore';
import { LOUNGE_SUPPORTED_LANGUAGES } from '@rebecca/types';
import {
  COLLECTIONS,
  type ConversationLogEntry,
  type LoungeAccountStatus,
  type LoungeAttachmentDoc,
  type LoungeCreditCurrency,
  type LoungeCreditLotDoc,
  type LoungeCreditLotStatus,
  type LoungeCurrency,
  type LoungeEmotionState,
  type LoungeGalleryItemDoc,
  type LoungeMemoryCategory,
  type LoungeMessageDoc,
  type LoungeProcessedEventDoc,
  type LoungeQuotaDeltaType,
  type LoungeQuotaLedgerDoc,
  type LoungeRagMemoryDoc,
  type LoungeSenderRole,
  type LoungeSessionDoc,
  type LoungeSubscriptionDoc,
  type LoungeSubscriptionStatus,
  type LoungeSubscriptionTier,
  type LoungeSystemCounterDoc,
  type LoungeTokenUsage,
  type LoungeTrialGrantDoc,
  type LoungeUserDisclaimerConsent,
  type LoungeUserDoc,
  type UserCoreProfile,
} from '../schema';
import {
  parseEmbeddingVector,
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
} from './converter.helpers';

const LOUNGE_ACCOUNT_STATUSES: readonly LoungeAccountStatus[] = ['ACTIVE', 'SUSPENDED', 'DELETING'];
const LOUNGE_SUBSCRIPTION_TIERS: readonly LoungeSubscriptionTier[] = ['FREE', 'STANDARD'];
const LOUNGE_SUBSCRIPTION_STATUSES: readonly LoungeSubscriptionStatus[] = [
  'NONE',
  'ACTIVE',
  'CANCELING',
  'PAST_DUE',
  'CANCELED',
];
const LOUNGE_CURRENCIES: readonly LoungeCurrency[] = ['JPY', 'USD'];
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
];
const LOUNGE_EMOTION_STATES: readonly LoungeEmotionState[] = [
  'NEUTRAL',
  'HAPPY',
  'TEASING',
  'SHY',
  'EXCITED',
  'THOUGHTFUL',
  'SURPRISED',
];
const LOUNGE_SENDER_ROLES: readonly LoungeSenderRole[] = ['USER', 'ASSISTANT', 'SYSTEM'];
const LOUNGE_MEMORY_CATEGORIES: readonly LoungeMemoryCategory[] = [
  'EPISODE',
  'PREFERENCE',
  'PROMISE',
  'NICKNAME',
];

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
      currentPeriodEnd: toRequiredFirestoreTimestamp(sub.currentPeriodEnd, 'currentPeriodEnd'),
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
      currentPeriodEnd: toRequiredLoungeIso(
        data['currentPeriodEnd'],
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

/**
 * Converter for isolated `lounge_sessions` conversation threads.
 */
export const loungeSessionConverter: FirestoreDataConverter<LoungeSessionDoc> = {
  toFirestore(session: LoungeSessionDoc): DocumentData {
    const data: DocumentData = {
      uid: session.uid,
      title: session.title,
      messageCount: session.messageCount,
      currentEmotion: session.currentEmotion,
      publicXMemorySyncedAt: toRequiredFirestoreTimestamp(
        session.publicXMemorySyncedAt,
        'publicXMemorySyncedAt',
      ),
      lastMessagePreview: session.lastMessagePreview,
      createdAt: toRequiredFirestoreTimestamp(session.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(session.updatedAt, 'updatedAt'),
    };
    if (session.archivedAt !== undefined) {
      data['archivedAt'] = toRequiredFirestoreTimestamp(session.archivedAt, 'archivedAt');
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeSessionDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_SESSIONS, id, 'uid'),
      title: toRequiredString(data['title'], COLLECTIONS.LOUNGE_SESSIONS, id, 'title'),
      messageCount: toRequiredNumber(data['messageCount'], COLLECTIONS.LOUNGE_SESSIONS, id, 'messageCount'),
      currentEmotion: toRequiredEnum(data['currentEmotion'], LOUNGE_EMOTION_STATES, COLLECTIONS.LOUNGE_SESSIONS, id, 'currentEmotion'),
      publicXMemorySyncedAt: toRequiredLoungeIso(
        data['publicXMemorySyncedAt'],
        COLLECTIONS.LOUNGE_SESSIONS,
        id,
        'publicXMemorySyncedAt',
      ),
      lastMessagePreview: toValidatedString(data['lastMessagePreview'], COLLECTIONS.LOUNGE_SESSIONS, id, 'lastMessagePreview'),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'createdAt'),
      updatedAt: toRequiredLoungeIso(data['updatedAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'updatedAt'),
      archivedAt: toOptionalLoungeIso(data['archivedAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'archivedAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_messages` turn logs.
 */
export const loungeMessageConverter: FirestoreDataConverter<LoungeMessageDoc> = {
  toFirestore(message: LoungeMessageDoc): DocumentData {
    const data: DocumentData = {
      sessionId: message.sessionId,
      uid: message.uid,
      role: message.role,
      content: message.content,
      emotion: message.emotion,
      createdAt: toRequiredFirestoreTimestamp(message.createdAt, 'createdAt'),
    };
    if (message.attachmentId !== undefined) {
      data['attachmentId'] = message.attachmentId;
    }
    if (message.attachmentMimeType !== undefined) {
      data['attachmentMimeType'] = message.attachmentMimeType;
    }
    if (message.attachmentSummary !== undefined) {
      data['attachmentSummary'] = message.attachmentSummary;
    }
    if (message.imageAssetId !== undefined) {
      data['imageAssetId'] = message.imageAssetId;
    }
    if (message.imageUrl !== undefined) {
      data['imageUrl'] = message.imageUrl;
    }
    if (message.imageCaption !== undefined) {
      data['imageCaption'] = message.imageCaption;
    }
    if (message.tokenUsage !== undefined) {
      data['tokenUsage'] = message.tokenUsage;
    }
    if (message.thought !== undefined) {
      data['thought'] = message.thought;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeMessageDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const rawUsage = data['tokenUsage'];
    let tokenUsage: LoungeTokenUsage | undefined;
    if (rawUsage !== undefined && rawUsage !== null) {
      if (typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
        throw new Error(
          `Invalid non-object field "tokenUsage" in ${COLLECTIONS.LOUNGE_MESSAGES} doc "${id}"`,
        );
      }
      const u = rawUsage as Record<string, unknown>;
      tokenUsage = {
        promptTokens: toRequiredNumber(u['promptTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.promptTokens'),
        candidatesTokens: toRequiredNumber(u['candidatesTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.candidatesTokens'),
        totalTokens: toRequiredNumber(u['totalTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.totalTokens'),
      };
    }
    const attachmentId = toOptionalString(
      data['attachmentId'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentId',
    );
    const attachmentMimeType = toOptionalString(
      data['attachmentMimeType'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentMimeType',
    );
    const attachmentSummary = toOptionalString(
      data['attachmentSummary'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentSummary',
    );
    const imageCaption = toOptionalString(
      data['imageCaption'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'imageCaption',
    );
    const thought = toOptionalString(data['thought'], COLLECTIONS.LOUNGE_MESSAGES, id, 'thought');
    return {
      id,
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_MESSAGES, id, 'sessionId'),
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_MESSAGES, id, 'uid'),
      role: toRequiredEnum(data['role'], LOUNGE_SENDER_ROLES, COLLECTIONS.LOUNGE_MESSAGES, id, 'role'),
      content: toValidatedString(data['content'], COLLECTIONS.LOUNGE_MESSAGES, id, 'content'),
      emotion: toRequiredEnum(data['emotion'], LOUNGE_EMOTION_STATES, COLLECTIONS.LOUNGE_MESSAGES, id, 'emotion'),
      ...(attachmentId !== undefined ? { attachmentId } : {}),
      ...(attachmentMimeType !== undefined ? { attachmentMimeType } : {}),
      ...(attachmentSummary !== undefined ? { attachmentSummary } : {}),
      imageAssetId: toOptionalString(data['imageAssetId'], COLLECTIONS.LOUNGE_MESSAGES, id, 'imageAssetId'),
      imageUrl: toOptionalString(data['imageUrl'], COLLECTIONS.LOUNGE_MESSAGES, id, 'imageUrl'),
      ...(imageCaption !== undefined ? { imageCaption } : {}),
      tokenUsage,
      ...(thought !== undefined ? { thought } : {}),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_MESSAGES, id, 'createdAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_rag_memories` private episodic memory records.
 */
export const loungeRagMemoryConverter: FirestoreDataConverter<LoungeRagMemoryDoc> = {
  toFirestore(memory: LoungeRagMemoryDoc): DocumentData {
    return {
      uid: memory.uid,
      sessionId: memory.sessionId,
      category: memory.category,
      summary: memory.summary,
      embedding:
        memory.embedding.length > 0 ? FieldValue.vector(memory.embedding) : [],
      createdAt: toRequiredFirestoreTimestamp(memory.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(memory.updatedAt, 'updatedAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeRagMemoryDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'uid'),
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'sessionId'),
      category: toRequiredEnum(data['category'], LOUNGE_MEMORY_CATEGORIES, COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'category'),
      summary: toRequiredString(data['summary'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'summary'),
      embedding: parseEmbeddingVector(data['embedding'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'createdAt'),
      updatedAt: toRequiredLoungeIso(data['updatedAt'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'updatedAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_gallery` user illustration unlock records.
 */
export const loungeGalleryConverter: FirestoreDataConverter<LoungeGalleryItemDoc> = {
  toFirestore(item: LoungeGalleryItemDoc): DocumentData {
    const data: DocumentData = {
      uid: item.uid,
      assetId: item.assetId,
      imageUrl: item.imageUrl,
      unlocked: item.unlocked,
    };
    if (item.unlockedAt !== undefined) {
      data['unlockedAt'] = toRequiredFirestoreTimestamp(item.unlockedAt, 'unlockedAt');
    }
    if (item.sourceSessionId !== undefined) {
      data['sourceSessionId'] = item.sourceSessionId;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeGalleryItemDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_GALLERY, id, 'uid'),
      assetId: toRequiredString(data['assetId'], COLLECTIONS.LOUNGE_GALLERY, id, 'assetId'),
      imageUrl: toValidatedString(data['imageUrl'], COLLECTIONS.LOUNGE_GALLERY, id, 'imageUrl'),
      unlocked: toRequiredBoolean(data['unlocked'], COLLECTIONS.LOUNGE_GALLERY, id, 'unlocked'),
      unlockedAt: toOptionalLoungeIso(data['unlockedAt'], COLLECTIONS.LOUNGE_GALLERY, id, 'unlockedAt'),
      sourceSessionId: toOptionalString(data['sourceSessionId'], COLLECTIONS.LOUNGE_GALLERY, id, 'sourceSessionId'),
    };
  },
};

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

const LOUNGE_ATTACHMENT_STORED_MIMES = ['image/webp'] as const;

/**
 * Converter for isolated `lounge_attachments` user-uploaded WebP thumbnail ownership records.
 */
export const loungeAttachmentConverter: FirestoreDataConverter<LoungeAttachmentDoc> = {
  toFirestore(attachment: LoungeAttachmentDoc): DocumentData {
    return {
      uid: attachment.uid,
      sessionId: attachment.sessionId,
      messageId: attachment.messageId,
      gcsPath: attachment.gcsPath,
      mimeType: attachment.mimeType,
      width: attachment.width,
      height: attachment.height,
      byteSize: attachment.byteSize,
      createdAt: toRequiredFirestoreTimestamp(attachment.createdAt, 'createdAt'),
      expireAt: toRequiredFirestoreTimestamp(attachment.expireAt, 'expireAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeAttachmentDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'uid'),
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'sessionId'),
      messageId: toRequiredString(data['messageId'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'messageId'),
      gcsPath: toRequiredString(data['gcsPath'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'gcsPath'),
      mimeType: toRequiredEnum(
        data['mimeType'],
        LOUNGE_ATTACHMENT_STORED_MIMES,
        COLLECTIONS.LOUNGE_ATTACHMENTS,
        id,
        'mimeType',
      ),
      width: toPositiveInteger(data['width'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'width'),
      height: toPositiveInteger(data['height'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'height'),
      byteSize: toPositiveInteger(data['byteSize'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'byteSize'),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'createdAt'),
      expireAt: toRequiredLoungeIso(data['expireAt'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'expireAt'),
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
