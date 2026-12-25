/**
 * @fileoverview Constructor-DI Firestore repository for user documents, episodic buffers,
 * transactional rate-limiting counters, and raw conversation logs.
 */

import { FieldValue, type Firestore } from '@google-cloud/firestore';
import { COLLECTIONS, type DbCollections } from '@rebecca/db';
import type {
  ConversationLogEntry,
  FirestoreUser,
  IUserAndRateLimitRepository,
  RawConversationLog,
  UserCoreProfile,
} from '../../types';

/** Required runtime settings for {@link UserAndRateLimitRepository}. */
export interface UserAndRateLimitRepositoryConfig {
  readonly logRetentionDays: number;
}

/**
 * Manages user records, episodic buffers, transactional rate limits, and raw conversation logs.
 */
export class UserAndRateLimitRepository implements IUserAndRateLimitRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly db: Pick<DbCollections, 'users' | 'conversationLogs'>,
    private readonly config: UserAndRateLimitRepositoryConfig,
  ) {}

  /** Retrieves a user document by ID, or `null` if it does not exist. */
  public async getUserDoc(userId: string): Promise<FirestoreUser | null> {
    const snap = await this.db.users.doc(userId).get();
    return snap.exists ? snap.data() ?? null : null;
  }

  /** Merges partial data into an existing user document (upsert). */
  public async updateUserDoc(userId: string, data: Partial<FirestoreUser>): Promise<void> {
    await this.db.users.doc(userId).set(data as FirestoreUser, { merge: true });
  }

  /**
   * Atomically appends a conversation entry to the user's episodic buffer
   * and refreshes the last-reply-date timestamp.
   */
  public async appendEpisodicBuffer(
    userId: string,
    logEntry: ConversationLogEntry,
  ): Promise<void> {
    const rawRef = this.firestore.collection(COLLECTIONS.USERS).doc(userId);
    const now = new Date().toISOString();
    const docSnap = await rawRef.get();
    const data = docSnap && typeof docSnap.data === 'function' ? docSnap.data() : undefined;
    const firstSeen = typeof data?.firstSeen === 'string' ? data.firstSeen : now;

    await rawRef.set(
      {
        episodicBuffer: FieldValue.arrayUnion(logEntry),
        lastReplyDate: now,
        lastSeen: now,
        firstSeen,
      },
      { merge: true },
    );
  }

  /** Updates a user's core profile and retains a sliding window of recent episodic buffer turns. */
  public async updateCoreProfile(
    userId: string,
    profileData: UserCoreProfile,
    retainedBuffer: ConversationLogEntry[] = [],
    lastDreamedAt: string = new Date().toISOString(),
  ): Promise<void> {
    await this.db.users.doc(userId).set(
      {
        coreProfile: profileData,
        episodicBuffer: retainedBuffer,
        lastDreamedAt,
      } as unknown as FirestoreUser,
      { merge: true },
    );
  }

  /** Returns all registered users in the database, including their document IDs. */
  public async getAllUsers(): Promise<(FirestoreUser & { id: string })[]> {
    const snapshot = await this.db.users.get();
    const users: (FirestoreUser & { id: string })[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      if (data) users.push({ ...data, id: doc.id });
    });
    return users;
  }

  /**
   * Transactionally checks and consumes all applicable rate-limit quotas for a user.
   *
   * Enforced limits (in order):
   *  1. Spam guard: user per-minute (resets each minute).
   *  2. Global daily cap across all users.
   *  3. Per-user daily quota: enforce hard limit (`limits.userDaily`) and dynamic DAU distribution.
   */
  public async checkAndConsumeRateLimit(
    userId: string,
    dateStr: string,
    _monthStr: string,
    minuteStr: string,
    limits: { globalDaily: number; userDaily: number; spamMinute: number },
  ): Promise<{ allowed: boolean; reason?: string }> {
    const globalDocRef = this.firestore.collection(COLLECTIONS.RATE_LIMITS).doc(`global_${dateStr}`);
    const userDocRef = this.firestore
      .collection(COLLECTIONS.RATE_LIMITS)
      .doc(`user_${userId}_${dateStr}`);
    const dauDocRef = this.firestore.collection(COLLECTIONS.SYSTEM_STATS).doc(`dau_${dateStr}`);

    return this.firestore.runTransaction(async (t) => {
      const [globalDoc, userDoc, dauDoc] = await Promise.all([
        t.get(globalDocRef),
        t.get(userDocRef),
        t.get(dauDocRef),
      ]);

      const globalData = globalDoc.exists ? globalDoc.data() : { daily: 0 };
      const userData = userDoc.exists
        ? userDoc.data()
        : { daily: 0, minute: 0, lastMinute: minuteStr };
      let dauCount = Math.max(1, Number(dauDoc.exists ? (dauDoc.data()?.['count'] ?? 1) : 1));

      const userMinuteCount =
        userData!['lastMinute'] === minuteStr ? (userData!['minute'] ?? 0) : 0;
      if (userMinuteCount >= limits.spamMinute) {
        return { allowed: false, reason: 'user_minute_spam' };
      }

      const globalDailyCount = globalData?.['daily'] ?? 0;
      if (globalDailyCount >= limits.globalDaily) {
        return { allowed: false, reason: 'global_daily' };
      }

      const userDailyCount = userData?.['daily'] ?? 0;
      if (userDailyCount >= limits.userDaily) {
        return { allowed: false, reason: 'user_daily' };
      }

      const isNewDau = userDailyCount === 0;
      if (isNewDau) dauCount += 1;

      let dynamicUserLimit = Math.floor(limits.globalDaily / dauCount);
      if (dynamicUserLimit > limits.userDaily) {
        dynamicUserLimit = limits.userDaily;
      } else if (dynamicUserLimit < 3) {
        dynamicUserLimit = Math.min(3, limits.userDaily);
      }

      if (userDailyCount >= dynamicUserLimit) {
        return { allowed: false, reason: 'user_daily' };
      }

      t.set(globalDocRef, { daily: globalDailyCount + 1 }, { merge: true });
      t.set(
        userDocRef,
        { daily: userDailyCount + 1, minute: userMinuteCount + 1, lastMinute: minuteStr },
        { merge: true },
      );
      if (isNewDau) {
        t.set(dauDocRef, { count: dauCount }, { merge: true });
      }

      return { allowed: true };
    });
  }

  /**
   * Persists a raw conversation turn with TTL expiration anchored to injected `logRetentionDays`.
   */
  public async saveRawConversationLog(
    userId: string,
    userText: string,
    aiText: string,
    thought?: string,
  ): Promise<void> {
    const logRef = this.db.conversationLogs.doc();
    const now = new Date();
    const expireAt = new Date(now.getTime() + this.config.logRetentionDays * 24 * 60 * 60 * 1000);

    const log: RawConversationLog = {
      userId,
      userText,
      aiText,
      thought: thought || undefined,
      timestamp: now.toISOString(),
      expireAt: expireAt.toISOString(),
    };
    await logRef.set(log);
  }

  /** Fetches recent conversation logs up to `days` days old, newest first. */
  public async getRecentConversationLogs(days = 7): Promise<RawConversationLog[]> {
    const sinceDate = new Date();
    sinceDate.setDate(sinceDate.getDate() - days);
    const sinceIso = sinceDate.toISOString();

    const snapshot = await this.db.conversationLogs
      .where('timestamp', '>=', sinceIso)
      .orderBy('timestamp', 'desc')
      .limit(1000)
      .get();

    const logs: RawConversationLog[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      if (data) logs.push(data);
    });
    return logs;
  }
}
