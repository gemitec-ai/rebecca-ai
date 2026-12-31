import type { Firestore, Transaction } from '@google-cloud/firestore';
import { COLLECTIONS, assertLoungeRecordOwnedByUid, type DbCollections } from '@rebecca/db';
import {
  LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
  LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
  type LoungeAccountStatus,
  type LoungeCreditLotDoc,
  type LoungeCurrency,
  type LoungeLanguage,
  type LoungeSubscriptionDoc,
  type LoungeSystemCounterDoc,
  type LoungeTrialGrantDoc,
  type LoungeUserDisclaimerConsent,
  type LoungeUserDoc,
} from '@rebecca/types';
import {
  DEFAULT_LOUNGE_TIMEZONE,
  LOUNGE_CREDIT_LOT_VALIDITY_DAYS,
  LOUNGE_DAILY_QUOTA_BY_TIER,
  LOUNGE_WELCOME_BONUS_CREDITS,
  computeTrialGrantRetainUntilIso,
} from '../../billing/domain/loungeCatalog.constants';
import {
  LoungeAuthError,
  LoungeConflictError,
  LoungeNotFoundError,
  LoungeQuotaExhaustedError,
} from '../../../utils/errors';
import { parseValidIanaTimezone } from '../../../utils/locale';
import {
  computeActiveTrialGrantHash,
  computeAllTrialGrantHashes,
  type TrialHmacKeyring,
} from '../../../utils/trialGrantHmac';
import {
  createQuotaLedgerEntry,
  nextLocalMidnightAfter,
} from '../../billing/domain/loungeQuota.engine';
import type { IFirebaseIdentityClient } from '../ports/firebaseIdentity.port';

const DAY_MS = 24 * 60 * 60 * 1000;
const SYSTEM_COUNTER_TTL_DAYS = 30;

function buildDailySignupCounterDocId(dateUtc: string): string {
  return `daily_signups_${dateUtc}`;
}

/** Evaluated global UTC daily registration cap status combining runtime settings and counter docs. */
export interface DailySignupCapStatus {
  readonly effectiveCap: number;
  readonly todaySignupCount: number;
  readonly signupsPaused: boolean;
  readonly dailySignupCapReached: boolean;
}

function assertNonNegativeSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Parameters passed when persisting a newly onboarded X-linked Lounge user.
 */
export interface CreateLoungeUserWithConsentInput {
  readonly uid: string;
  readonly xUserId: string;
  readonly xHandle: string;
  readonly displayName: string;
  readonly avatarUrl: string;
  readonly disclaimerConsent: LoungeUserDisclaimerConsent;
  readonly onboardingCompleted: boolean;
  /** Maximum global registrations permitted per UTC calendar day (non-negative integer). */
  readonly globalDailySignupCap: number;
  readonly language?: LoungeLanguage;
  readonly timezone?: string;
  readonly countryCode?: string;
  readonly isEeaResident?: boolean;
  readonly preferredCurrency?: LoungeCurrency;
}

/**
 * Persistence boundary for isolated `lounge_users` authentication, preferences, and consent state.
 */
export interface ILoungeAuthRepository {
  /** Finds a Private Lounge user record by Firebase Auth `uid`, or returns `null` if absent. */
  findUserByUid(uid: string): Promise<LoungeUserDoc | null>;
  /**
   * Finds a Private Lounge user record by linked X user ID, or returns `null` if absent.
   *
   * @throws Error When `xUserId` is empty or whitespace.
   */
  findUserByXUserId(xUserId: string): Promise<LoungeUserDoc | null>;
  /**
   * Reads `lounge_runtime_settings/global` and today's `lounge_system_counters` doc in one
   * `getAll` RPC to compute the effective daily sign-up cap and pause status.
   *
   * @throws Error When `envCap` or a persisted cap override is not a non-negative safe integer.
   */
  getEffectiveDailySignupStatus(envCap: number, dateUtc?: string): Promise<DailySignupCapStatus>;
  /**
   * Atomically creates a user profile, initial `FREE` subscription, non-PII welcome grant record,
   * and increments the UTC daily registration counter in `lounge_system_counters`.
   *
   * @throws LoungeConflictError When UID or X user ID is already registered (`409`).
   * @throws LoungeAuthError When X identity hash carries an active `DISPUTE_BLOCKED` flag (`403`).
   * @throws LoungeQuotaExhaustedError When the global UTC daily registration cap is reached (`429`).
   * @throws Error When `globalDailySignupCap` is not a non-negative integer.
   */
  createUserWithConsent(input: CreateLoungeUserWithConsentInput): Promise<LoungeUserDoc>;
  /**
   * Transactionally records login timestamp on a registered non-deleting user record (`ACTIVE` or `SUSPENDED`).
   *
   * @throws LoungeNotFoundError When user document does not exist (`404`).
   * @throws LoungeAuthError When user status is `DELETING` (`403 ACCOUNT_DELETING`).
   */
  recordLoginTimestamp(uid: string, timestampIso: string): Promise<void>;
  /**
   * Records a non-PII HMAC block marker (`SUSPENDED_BLOCKED` or `DISPUTE_BLOCKED`) in
   * `lounge_trial_grants` when a suspended user withdraws so re-registration/trial farming is blocked.
   */
  recordSuspendedBlockedTrialGrant(
    xUserId: string,
    now?: Date,
    riskStatus?: 'SUSPENDED_BLOCKED' | 'DISPUTE_BLOCKED',
  ): Promise<void>;
  /**
   * Updates user locale and onboarding status transactionally.
   *
   * @throws LoungeNotFoundError When user document does not exist (`404`).
   */
  updateUserPreferences(
    uid: string,
    language?: LoungeLanguage,
    timezone?: string,
    onboardingCompleted?: boolean,
  ): Promise<LoungeUserDoc>;
  /**
   * Records accepted legal disclaimer version transactionally.
   *
   * @throws LoungeNotFoundError When user document does not exist (`404`).
   */
  updateUserDisclaimerConsent(
    uid: string,
    disclaimerConsent: LoungeUserDisclaimerConsent,
  ): Promise<LoungeUserDoc>;
  /** Transitions lifecycle status (`ACTIVE`, `SUSPENDED`, or `DELETING`) transactionally. */
  updateUserStatus(uid: string, status: LoungeAccountStatus): Promise<void>;
  /**
   * Revokes refresh tokens in Firebase Auth (tolerating missing accounts).
   *
   * @throws Error When Firebase Auth session revocation fails unexpectedly.
   */
  revokeSession(uid: string): Promise<void>;
  /**
   * Deletes Firebase Auth credentials and `lounge_users/{uid}` profile record.
   *
   * @throws Error When Firebase Auth deletion fails unexpectedly.
   */
  deleteUser(uid: string): Promise<void>;
  /**
   * Deletes a Firebase Auth user ONLY when no corresponding `lounge_users/{uid}` document exists.
   * Used for best-effort orphan cleanup after a concurrent daily sign-up cap rejection.
   *
   * @throws Error When Firebase Auth deletion fails for reasons other than `auth/user-not-found`.
   */
  deleteOrphanedAuthUser(uid: string): Promise<void>;
}

/**
 * Firestore repository operating against `lounge_users`, `lounge_subscriptions`,
 * `lounge_credit_lots`, `lounge_quota_ledger`, `lounge_trial_grants`, and
 * `lounge_system_counters`.
 */
export class LoungeAuthRepository implements ILoungeAuthRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<
      DbCollections,
      | 'loungeUsers'
      | 'loungeSubscriptions'
      | 'loungeCreditLots'
      | 'loungeQuotaLedger'
      | 'loungeTrialGrants'
      | 'loungeSystemCounters'
      | 'loungeRuntimeSettings'
    >,
    private readonly trialHmacKeyring: TrialHmacKeyring,
    private readonly firebaseAuth: Pick<IFirebaseIdentityClient, 'revokeRefreshTokens' | 'deleteUser'>,
  ) {}

  /** Finds an isolated Private Lounge user record by Firebase Auth UID. */
  public async findUserByUid(uid: string): Promise<LoungeUserDoc | null> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const snap = await this.collections.loungeUsers.doc(uid).get();
    if (!snap.exists) {
      return null;
    }
    const user = snap.data();
    return user ? assertLoungeRecordOwnedByUid(user, uid, COLLECTIONS.LOUNGE_USERS) : null;
  }

  /** Finds an isolated Private Lounge user record by immutable X user ID. */
  public async findUserByXUserId(xUserId: string): Promise<LoungeUserDoc | null> {
    const trimmed = xUserId.trim();
    if (!trimmed) {
      throw new Error('X user ID must not be empty when querying lounge_users');
    }
    const querySnap = await this.collections.loungeUsers
      .where('xUserId', '==', trimmed)
      .limit(1)
      .get();
    if (querySnap.empty) {
      return null;
    }
    return querySnap.docs[0].data();
  }

  /**
   * Evaluates the active global daily new sign-up cap by fetching `lounge_runtime_settings/global`
   * and `lounge_system_counters/daily_signups_{dateUtc}` in a single `getAll` RPC.
   *
   * @throws Error When `envCap`, persisted cap override, or counter payload is invalid.
   */
  public async getEffectiveDailySignupStatus(
    envCap: number,
    dateUtc?: string,
  ): Promise<DailySignupCapStatus> {
    assertNonNegativeSafeInteger(envCap, 'globalDailySignupCap');
    const targetDateUtc = dateUtc ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDateUtc)) {
      throw new Error(`Invalid dateUtc "${targetDateUtc}"; expected YYYY-MM-DD`);
    }
    const counterDocId = buildDailySignupCounterDocId(targetDateUtc);
    const settingsRef = this.collections.loungeRuntimeSettings.doc(
      LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
    );
    const counterRef = this.collections.loungeSystemCounters.doc(counterDocId);
    const [settingsSnap, counterSnap] = await this.firestore.getAll(settingsRef, counterRef);

    const settingsData = settingsSnap.exists ? settingsSnap.data() : undefined;
    if (settingsSnap.exists && !settingsData) {
      throw new Error(
        `Missing data payload in ${COLLECTIONS.LOUNGE_RUNTIME_SETTINGS} doc "${LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID}"`,
      );
    }
    const counterData = counterSnap.exists ? counterSnap.data() : undefined;
    if (counterSnap.exists && !counterData) {
      throw new Error(
        `Missing data payload in ${COLLECTIONS.LOUNGE_SYSTEM_COUNTERS} doc "${counterDocId}"`,
      );
    }

    const effectiveCap =
      settingsData?.globalDailySignupCap !== undefined &&
      settingsData.globalDailySignupCap !== null
        ? assertNonNegativeSafeInteger(
            settingsData.globalDailySignupCap,
            'lounge_runtime_settings.globalDailySignupCap',
          )
        : envCap;
    const todaySignupCount = counterData ? counterData.count : 0;
    const signupsPaused = effectiveCap === 0;
    return {
      effectiveCap,
      todaySignupCount,
      signupsPaused,
      dailySignupCapReached: signupsPaused || todaySignupCount >= effectiveCap,
    };
  }

  /**
   * Transactionally registers a 1:1 X-linked user, creates an initial `FREE` subscription row,
   * enforces the distributed UTC daily registration cap in `lounge_system_counters` (overridden
   * when `lounge_runtime_settings/global.globalDailySignupCap` is non-null),
   * and grants the one-time `+20` welcome bonus lot unless previously claimed or dispute-blocked
   * within the active 3-year `lounge_trial_grants.retainUntil` retention window.
   *
   * @throws LoungeConflictError When UID or X user ID is already registered (`409`).
   * @throws LoungeAuthError When an active non-expired X hash carries `DISPUTE_BLOCKED` (`403`).
   * @throws LoungeQuotaExhaustedError When the global UTC daily registration cap is reached (`429 DAILY_SIGNUP_CAP_REACHED`).
   * @throws Error When `globalDailySignupCap` is not a non-negative integer.
   */
  public async createUserWithConsent(
    input: CreateLoungeUserWithConsentInput,
  ): Promise<LoungeUserDoc> {
    assertLoungeRecordOwnedByUid({ uid: input.uid }, input.uid, COLLECTIONS.LOUNGE_USERS);
    assertNonNegativeSafeInteger(input.globalDailySignupCap, 'globalDailySignupCap');
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const todayUtc = nowIso.slice(0, 10);
    const counterDocId = buildDailySignupCounterDocId(todayUtc);
    const trimmedTimezone = input.timezone?.trim();
    const timezone =
      trimmedTimezone !== undefined && trimmedTimezone.length > 0
        ? parseValidIanaTimezone(trimmedTimezone)
        : DEFAULT_LOUNGE_TIMEZONE;
    const language = input.language ?? 'ja';
    const nextResetIso = nextLocalMidnightAfter(now, timezone);

    const activeHash = computeActiveTrialGrantHash(input.xUserId, this.trialHmacKeyring);
    const allHashes = computeAllTrialGrantHashes(input.xUserId, this.trialHmacKeyring);

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const userRef = this.collections.loungeUsers.doc(input.uid);
      const xQuery = this.collections.loungeUsers
        .where('xUserId', '==', input.xUserId)
        .limit(1);
      const settingsRef = this.collections.loungeRuntimeSettings.doc(
        LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
      );
      const counterRef = this.collections.loungeSystemCounters.doc(counterDocId);
      const grantRefs = allHashes.map((h) => this.collections.loungeTrialGrants.doc(h.hash));

      const [userSnap, xSnap, settingsSnap, counterSnap, ...grantSnaps] = await Promise.all([
        tx.get(userRef),
        tx.get(xQuery),
        tx.get(settingsRef),
        tx.get(counterRef),
        ...grantRefs.map((ref) => tx.get(ref)),
      ]);

      if (userSnap.exists || !xSnap.empty) {
        throw new LoungeConflictError('An account linked to this X account is already registered');
      }

      // Exclude grants past retainUntil even before Firestore's asynchronous TTL worker sweeps them.
      const activeGrants = grantSnaps
        .filter((s) => s.exists)
        .map((s) => s.data())
        .filter((d): d is LoungeTrialGrantDoc => {
          if (!d) return false;
          const retainMs = Date.parse(d.retainUntil);
          return Number.isFinite(retainMs) && retainMs > nowMs;
        });

      if (activeGrants.some((g) => g.riskStatus === 'DISPUTE_BLOCKED')) {
        throw new LoungeAuthError(
          403,
          'Account registration is blocked due to prior unresolved payment dispute',
          { code: 'DISPUTE_BLOCKED' },
        );
      }
      if (activeGrants.some((g) => g.riskStatus === 'SUSPENDED_BLOCKED')) {
        throw new LoungeAuthError(
          403,
          'Account registration is blocked due to prior Terms suspension',
          { code: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED },
        );
      }

      const settingsData = settingsSnap.exists ? settingsSnap.data() : undefined;
      if (settingsSnap.exists && !settingsData) {
        throw new Error(
          `Missing data payload in ${COLLECTIONS.LOUNGE_RUNTIME_SETTINGS} doc "${LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID}"`,
        );
      }
      const counterData = counterSnap.exists ? counterSnap.data() : undefined;
      if (counterSnap.exists && !counterData) {
        throw new Error(
          `Missing data payload in ${COLLECTIONS.LOUNGE_SYSTEM_COUNTERS} doc "${counterDocId}"`,
        );
      }
      const effectiveCap =
        settingsData?.globalDailySignupCap !== undefined &&
        settingsData.globalDailySignupCap !== null
          ? assertNonNegativeSafeInteger(
              settingsData.globalDailySignupCap,
              'lounge_runtime_settings.globalDailySignupCap',
            )
          : input.globalDailySignupCap;
      const currentDailySignups = counterData ? counterData.count : 0;
      if (effectiveCap === 0 || currentDailySignups >= effectiveCap) {
        throw new LoungeQuotaExhaustedError(
          'Daily registration capacity reached; please try again later',
          { code: LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED },
        );
      }

      const priorWelcomeAt = activeGrants.find((g) => Boolean(g.welcomeBonusGrantedAt))?.welcomeBonusGrantedAt;
      const priorTrialAt = activeGrants.find((g) => Boolean(g.trialTicketGrantedAt))?.trialTicketGrantedAt;
      const grantWelcome = !priorWelcomeAt;

      const userDoc: LoungeUserDoc = {
        uid: input.uid,
        xUserId: input.xUserId,
        xHandle: input.xHandle,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl,
        status: 'ACTIVE',
        language,
        timezone,
        onboardingCompleted: input.onboardingCompleted,
        ...(input.countryCode !== undefined ? { countryCode: input.countryCode } : {}),
        ...(input.isEeaResident !== undefined ? { isEeaResident: input.isEeaResident } : {}),
        ...(input.preferredCurrency !== undefined
          ? { preferredCurrency: input.preferredCurrency }
          : {}),
        disclaimerConsent: input.disclaimerConsent,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: nowIso,
      };

      const welcomeExpiresIso = new Date(
        nowMs + LOUNGE_CREDIT_LOT_VALIDITY_DAYS * DAY_MS,
      ).toISOString();
      const dailyQuota = LOUNGE_DAILY_QUOTA_BY_TIER.FREE;
      const purchasedRemaining = grantWelcome ? LOUNGE_WELCOME_BONUS_CREDITS : 0;

      const subDoc: LoungeSubscriptionDoc = {
        uid: input.uid,
        tier: 'FREE',
        status: 'NONE',
        ...(input.preferredCurrency !== undefined
          ? { billingCurrency: input.preferredCurrency }
          : {}),
        dailyTurnQuota: dailyQuota,
        dailyRemainingTurns: dailyQuota,
        purchasedRemainingTurns: purchasedRemaining,
        remainingChatTurns: dailyQuota + purchasedRemaining,
        earliestLotExpiresAt: grantWelcome ? welcomeExpiresIso : null,
        lastDailyResetAt: nowIso,
        lastQuotaResetTimezone: timezone,
        nextDailyResetAt: nextResetIso,
        currentPeriodEnd: null,
        trialTicketUsed: Boolean(priorTrialAt),
        cancelAtPeriodEnd: false,
        todaysConsumedDailyTurns: 0,
        todaysSearchCount: 0,
        updatedAt: nowIso,
      };

      const nextCounter: LoungeSystemCounterDoc = {
        id: counterDocId,
        dateUtc: todayUtc,
        count: currentDailySignups + 1,
        updatedAt: nowIso,
        expireAt: new Date(nowMs + SYSTEM_COUNTER_TTL_DAYS * DAY_MS).toISOString(),
      };

      tx.set(counterRef, nextCounter);
      tx.set(userRef, userDoc);
      tx.set(this.collections.loungeSubscriptions.doc(input.uid), subDoc);

      if (grantWelcome) {
        const welcomeLotId = `welcome_${input.uid}`;
        const welcomeLot: LoungeCreditLotDoc = {
          id: welcomeLotId,
          uid: input.uid,
          productId: 'WELCOME_BONUS_20',
          isPaid: false,
          initialTurns: LOUNGE_WELCOME_BONUS_CREDITS,
          remainingTurns: LOUNGE_WELCOME_BONUS_CREDITS,
          currency: 'NONE',
          unitAmount: 0,
          status: 'ACTIVE',
          purchasedAt: nowIso,
          expiresAt: welcomeExpiresIso,
        };
        const retainUntil = computeTrialGrantRetainUntilIso(now);
        const trialGrant: LoungeTrialGrantDoc = {
          xUserIdHash: activeHash.hash,
          keyVersion: activeHash.keyVersion,
          riskStatus: 'OK',
          welcomeBonusGrantedAt: nowIso,
          ...(priorTrialAt ? { trialTicketGrantedAt: priorTrialAt } : {}),
          retainUntil,
        };
        const welcomeLedger = createQuotaLedgerEntry({
          uid: input.uid,
          deltaType: 'GRANT_WELCOME',
          deltaDaily: 0,
          deltaPurchased: LOUNGE_WELCOME_BONUS_CREDITS,
          balanceTotalAfter: subDoc.remainingChatTurns,
          lotId: welcomeLotId,
          referenceId: welcomeLotId,
          now,
        });

        tx.set(this.collections.loungeCreditLots.doc(welcomeLotId), welcomeLot);
        tx.set(this.collections.loungeTrialGrants.doc(activeHash.hash), trialGrant);
        tx.set(this.collections.loungeQuotaLedger.doc(welcomeLedger.id), welcomeLedger);
      }

      return userDoc;
    });
  }

  /**
   * Transactionally updates `lastLoginAt` on `lounge_users` for `ACTIVE` or `SUSPENDED` accounts.
   *
   * @throws LoungeNotFoundError When `lounge_users/{uid}` does not exist (`404`).
   * @throws LoungeAuthError When account status is `DELETING` (`403 ACCOUNT_DELETING`).
   */
  public async recordLoginTimestamp(uid: string, timestampIso: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const ref = this.collections.loungeUsers.doc(uid);
    await this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(ref);
      const existing = snap.data();
      if (!snap.exists || !existing) {
        throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
      }
      if (existing.status === 'DELETING') {
        throw new LoungeAuthError(403, 'Private Lounge account is currently being deleted', {
          code: LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
        });
      }
      tx.set(ref, { ...existing, lastLoginAt: timestampIso });
    });
  }

  /**
   * Records a non-PII HMAC `SUSPENDED_BLOCKED` or `DISPUTE_BLOCKED` marker in
   * `lounge_trial_grants`, monotonically preserving any stronger `DISPUTE_BLOCKED` status
   * and existing grant timestamps.
   */
  public async recordSuspendedBlockedTrialGrant(
    xUserId: string,
    now: Date = new Date(),
    riskStatus: 'SUSPENDED_BLOCKED' | 'DISPUTE_BLOCKED' = 'SUSPENDED_BLOCKED',
  ): Promise<void> {
    const activeHash = computeActiveTrialGrantHash(xUserId, this.trialHmacKeyring);
    const grantRef = this.collections.loungeTrialGrants.doc(activeHash.hash);
    await this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(grantRef);
      const existing = snap.exists ? snap.data() : undefined;
      const defaultRetainUntil = computeTrialGrantRetainUntilIso(now);
      const existingRetainMs = existing ? Date.parse(existing.retainUntil) : Number.NaN;
      const retainUntil =
        existing &&
        Number.isFinite(existingRetainMs) &&
        existingRetainMs > Date.parse(defaultRetainUntil)
          ? existing.retainUntil
          : defaultRetainUntil;
      const nextRiskStatus: LoungeTrialGrantDoc['riskStatus'] =
        existing?.riskStatus === 'DISPUTE_BLOCKED' || riskStatus === 'DISPUTE_BLOCKED'
          ? 'DISPUTE_BLOCKED'
          : 'SUSPENDED_BLOCKED';

      tx.set(grantRef, {
        xUserIdHash: activeHash.hash,
        keyVersion: activeHash.keyVersion,
        riskStatus: nextRiskStatus,
        ...(existing?.welcomeBonusGrantedAt
          ? { welcomeBonusGrantedAt: existing.welcomeBonusGrantedAt }
          : {}),
        ...(existing?.trialTicketGrantedAt
          ? { trialTicketGrantedAt: existing.trialTicketGrantedAt }
          : {}),
        retainUntil,
      });
    });
  }

  /** Persists updated language, IANA timezone, or onboarding completion on `lounge_users`. */
  public async updateUserPreferences(
    uid: string,
    language?: LoungeLanguage,
    timezone?: string,
    onboardingCompleted?: boolean,
  ): Promise<LoungeUserDoc> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const ref = this.collections.loungeUsers.doc(uid);
    return this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(ref);
      const existing = snap.data();
      if (!snap.exists || !existing) {
        throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
      }
      const updated: LoungeUserDoc = {
        ...existing,
        ...(language !== undefined ? { language } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(onboardingCompleted !== undefined ? { onboardingCompleted } : {}),
        updatedAt: new Date().toISOString(),
      };
      tx.set(ref, updated);
      return updated;
    });
  }

  /** Persists re-accepted updated disclaimer consent on `lounge_users`. */
  public async updateUserDisclaimerConsent(
    uid: string,
    disclaimerConsent: LoungeUserDisclaimerConsent,
  ): Promise<LoungeUserDoc> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const ref = this.collections.loungeUsers.doc(uid);
    return this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(ref);
      const existing = snap.data();
      if (!snap.exists || !existing) {
        throw new LoungeNotFoundError(`Private Lounge user "${uid}" not found`);
      }
      const updated: LoungeUserDoc = {
        ...existing,
        disclaimerConsent,
        updatedAt: new Date().toISOString(),
      };
      tx.set(ref, updated);
      return updated;
    });
  }

  /** Updates lifecycle status (`ACTIVE`, `SUSPENDED`, or `DELETING`) on `lounge_users`. */
  public async updateUserStatus(uid: string, status: LoungeAccountStatus): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const ref = this.collections.loungeUsers.doc(uid);
    await this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(ref);
      const existing = snap.data();
      if (!snap.exists || !existing) {
        return;
      }
      tx.set(ref, {
        ...existing,
        status,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /** Revokes active Private Lounge refresh tokens via Firebase Auth (ignores missing user on cleanup). */
  public async revokeSession(uid: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    try {
      await this.firebaseAuth.revokeRefreshTokens(uid);
    } catch (err) {
      if (isFirebaseUserNotFoundError(err)) {
        return;
      }
      throw new Error(`Failed to revoke Firebase Auth session for "${uid}"`, { cause: err });
    }
  }

  /**
   * Permanently deletes Firebase Auth credentials BEFORE deleting `lounge_users/{uid}` so
   * interrupted deletions remain authorized for idempotent retries.
   *
   * @throws Error When Firebase Auth deletion fails for reasons other than `auth/user-not-found`.
   */
  public async deleteUser(uid: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    try {
      await this.firebaseAuth.deleteUser(uid);
    } catch (err) {
      if (!isFirebaseUserNotFoundError(err)) {
        throw new Error(`Failed to delete Firebase Auth user "${uid}"`, { cause: err });
      }
    }
    await this.collections.loungeUsers.doc(uid).delete();
  }

  /**
   * Removes an orphaned Firebase Auth identity strictly when no `lounge_users/{uid}` profile exists.
   * Guards against accidental deletion of registered accounts during concurrent sign-up races.
   *
   * @throws Error When Firebase Auth deletion fails for reasons other than `auth/user-not-found`.
   */
  public async deleteOrphanedAuthUser(uid: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_USERS);
    const existing = await this.findUserByUid(uid);
    if (existing) {
      return;
    }
    try {
      await this.firebaseAuth.deleteUser(uid);
    } catch (err) {
      if (!isFirebaseUserNotFoundError(err)) {
        throw new Error(`Failed to delete orphaned Firebase Auth user "${uid}"`, { cause: err });
      }
    }
  }
}

function isFirebaseUserNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { readonly code?: unknown }).code;
  return code === 'auth/user-not-found';
}
