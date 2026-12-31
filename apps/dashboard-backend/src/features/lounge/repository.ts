import type { Firestore, Query } from '@google-cloud/firestore';
import { getCollections, type DbCollections } from '@rebecca/db';
import {
  LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
  projectEffectiveLoungeQuota,
  type LoungeAccountStatus,
  type LoungeAdminUserStatusFilter,
  type LoungeAdminUserTierFilter,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementSeverity,
  type LoungeAnnouncementSourceLocale,
  type LoungeAnnouncementTargetAudience,
  type LoungeAnnouncementTranslations,
  type LoungeCreditLotDoc,
  type LoungeRuntimeSettingsDoc,
  type LoungeSubscriptionDoc,
  type LoungeSystemCounterDoc,
  type LoungeUserDoc,
} from '@rebecca/types';

const DELETE_BATCH_LIMIT = 450;
const SEARCH_FALLBACK_SCAN_CAP = 500;
const GALLERY_COUNT_BATCH_SIZE = 20;
const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const UTC_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAILY_SIGNUP_COUNTER_PREFIX = 'daily_signups_';

/** Raised inside a transaction when an announcement update would violate the sourceLocale invariant. */
export class AnnouncementInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnnouncementInvariantError';
  }
}

/** Internal query filter parameters for paginated Private Lounge account listings. */
export interface LoungeAdminUserQueryParams {
  readonly page: number;
  readonly limit: number;
  readonly status: LoungeAdminUserStatusFilter;
  readonly tier: LoungeAdminUserTierFilter;
  readonly search?: string;
}

/** Raw persistence result for a paginated Private Lounge user list lookup. */
export interface LoungeAdminUserPageRaw {
  readonly users: LoungeUserDoc[];
  readonly totalItems: number;
  readonly searchTruncated: boolean;
}

/** Raw persistence result combining runtime sign-up cap settings and today's UTC counter. */
export interface LoungeSignupCapSettingsRaw {
  readonly settings: LoungeRuntimeSettingsDoc | null;
  readonly todaySignupCount: number;
}

/** Deletes all documents matched by `query` in bounded 450-write chunks. */
async function deleteQueryInBatches(firestore: Firestore, query: Query): Promise<void> {
  while (true) {
    const snap = await query.limit(DELETE_BATCH_LIMIT).get();
    if (snap.empty) {
      return;
    }
    const batch = firestore.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
    if (snap.size < DELETE_BATCH_LIMIT) {
      return;
    }
  }
}

/**
 * Firestore repository backing Admin Dashboard Private Lounge account inspection
 * and announcement CRUD without touching `bot-backend` collections or Stripe directly.
 */
export class LoungeAdminRepository {
  private readonly collections: DbCollections;

  constructor(private readonly firestore: Firestore) {
    this.collections = getCollections(firestore);
  }

  /** Finds a single `lounge_users/{uid}` document or returns `null`. */
  public async findUserByUid(uid: string): Promise<LoungeUserDoc | null> {
    const snap = await this.collections.loungeUsers.doc(uid).get();
    return snap.exists ? (snap.data() ?? null) : null;
  }

  /**
   * Batch-reads `lounge_runtime_settings/global` and `lounge_system_counters/daily_signups_{dateUtc}`
   * in a single `firestore.getAll()` RPC. Missing documents resolve to `settings: null` and
   * `todaySignupCount: 0`.
   *
   * @throws Error if `dateUtc` is not formatted as `YYYY-MM-DD`.
   */
  public async getSignupCapSettings(dateUtc: string): Promise<LoungeSignupCapSettingsRaw> {
    if (!UTC_DATE_PATTERN.test(dateUtc)) {
      throw new Error(`Invalid UTC date format "${dateUtc}" (expected YYYY-MM-DD)`);
    }
    const settingsRef = this.collections.loungeRuntimeSettings.doc(
      LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
    );
    const counterRef = this.collections.loungeSystemCounters.doc(
      `${DAILY_SIGNUP_COUNTER_PREFIX}${dateUtc}`,
    );
    const [settingsSnap, counterSnap] = await this.firestore.getAll(settingsRef, counterRef);
    const settings = settingsSnap.exists
      ? ((settingsSnap.data() as LoungeRuntimeSettingsDoc | undefined) ?? null)
      : null;
    const counter = counterSnap.exists
      ? ((counterSnap.data() as LoungeSystemCounterDoc | undefined) ?? null)
      : null;
    return {
      settings,
      todaySignupCount: counter !== null ? counter.count : 0,
    };
  }

  /**
   * Persists the global daily new sign-up cap override to `lounge_runtime_settings/global`.
   * Setting `globalDailySignupCap` to `null` clears the override so `lounge-backend` falls
   * back to its configured environment variable default.
   */
  public async updateSignupCapSettings(
    globalDailySignupCap: number | null,
    adminUid: string,
    nowIso: string,
  ): Promise<LoungeRuntimeSettingsDoc> {
    const doc: LoungeRuntimeSettingsDoc = {
      id: LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
      globalDailySignupCap,
      updatedAt: nowIso,
      updatedBy: adminUid,
    };
    await this.collections.loungeRuntimeSettings
      .doc(LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID)
      .set(doc);
    return doc;
  }

  /** Batch-loads `lounge_subscriptions` documents in a single `firestore.getAll()` RPC. */
  public async getSubscriptionsByUids(
    uids: readonly string[],
  ): Promise<Map<string, LoungeSubscriptionDoc>> {
    const result = new Map<string, LoungeSubscriptionDoc>();
    if (uids.length === 0) {
      return result;
    }
    const refs = uids.map((uid) => this.collections.loungeSubscriptions.doc(uid));
    const snaps = await this.firestore.getAll(...refs);
    for (const snap of snaps) {
      if (snap.exists) {
        const data = snap.data() as LoungeSubscriptionDoc | undefined;
        if (data) {
          result.set(snap.id, data);
        }
      }
    }
    return result;
  }

  /** Batch-loads active `lounge_credit_lots` for a list of UIDs (used for accurate read-only projection). */
  public async getActiveCreditLotsByUids(
    uids: readonly string[],
  ): Promise<Map<string, LoungeCreditLotDoc[]>> {
    const grouped = new Map<string, LoungeCreditLotDoc[]>();
    if (uids.length === 0) {
      return grouped;
    }
    // Chunk IN queries at Firestore's 30-element limit.
    for (let i = 0; i < uids.length; i += 30) {
      const chunk = uids.slice(i, i + 30);
      const snap = await this.collections.loungeCreditLots
        .where('uid', 'in', chunk)
        .where('status', '==', 'ACTIVE')
        .get();
      for (const doc of snap.docs) {
        const lot = doc.data();
        const existing = grouped.get(lot.uid) ?? [];
        existing.push(lot);
        grouped.set(lot.uid, existing);
      }
    }
    return grouped;
  }

  /** Lists all credit lots (bounded to 100) belonging to `uid` for the Admin detail drawer. */
  public async listCreditLotsByUid(uid: string): Promise<LoungeCreditLotDoc[]> {
    const snap = await this.collections.loungeCreditLots
      .where('uid', '==', uid)
      .limit(100)
      .get();
    return snap.docs.map((doc) => doc.data());
  }

  /** Counts unlocked gallery items for `uid` using the live `lounge_gallery` SSOT collection. */
  public async countUnlockedGalleryByUid(uid: string): Promise<number> {
    const countSnap = await this.collections.loungeGallery
      .where('uid', '==', uid)
      .where('unlocked', '==', true)
      .count()
      .get();
    return countSnap.data().count;
  }

  /**
   * Batch-counts live unlocked gallery items for deduplicated UIDs in bounded waves of
   * `GALLERY_COUNT_BATCH_SIZE` (`20`). Each `.count()` executes an index-only aggregate on
   * `(uid, unlocked)` (1 read per 1,000 entries, min 1 read/query); this bounded RPC fan-out
   * is an intentional trade-off for low-QPS admin pages so `lounge_gallery` remains the sole SSOT.
   */
  public async getUnlockedGalleryCountsByUids(
    uids: readonly string[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const uniqueUids = Array.from(new Set(uids));
    if (uniqueUids.length === 0) {
      return result;
    }
    for (let i = 0; i < uniqueUids.length; i += GALLERY_COUNT_BATCH_SIZE) {
      const chunk = uniqueUids.slice(i, i + GALLERY_COUNT_BATCH_SIZE);
      const counts = await Promise.all(
        chunk.map(async (uid) => [uid, await this.countUnlockedGalleryByUid(uid)] as const),
      );
      for (const [uid, count] of counts) {
        result.set(uid, count);
      }
    }
    return result;
  }

  /**
   * Lists paginated Private Lounge accounts with exact-match search priority (`uid`, `xUserId`, `@xHandle`),
   * bounded fallback scan (`<= 500` docs), and optional `status` / `tier` filters.
   */
  public async listUsers(params: LoungeAdminUserQueryParams): Promise<LoungeAdminUserPageRaw> {
    const normalizedSearch = params.search?.trim();
    if (normalizedSearch && normalizedSearch.length > 0) {
      return this.searchUsersBounded(params, normalizedSearch);
    }

    if (params.tier !== 'ALL') {
      const subBase = this.collections.loungeSubscriptions
        .where('tier', '==', params.tier)
        .orderBy('updatedAt', 'desc');
      // Scan bounded matching-tier subscriptions so effective-tier projection and combined
      // (tier, status) pagination/counts stay exact without returning stale or short pages.
      const subSnap = await subBase.limit(SEARCH_FALLBACK_SCAN_CAP + 1).get();
      const searchTruncated = subSnap.size > SEARCH_FALLBACK_SCAN_CAP;
      const boundedDocs = subSnap.docs.slice(0, SEARCH_FALLBACK_SCAN_CAP);
      if (boundedDocs.length === 0) {
        return { users: [], totalItems: 0, searchTruncated };
      }
      const now = new Date();
      const matchedUsers: LoungeUserDoc[] = [];
      for (let i = 0; i < boundedDocs.length; i += 100) {
        const subChunk = boundedDocs.slice(i, i + 100);
        const chunkRefs = subChunk.map((doc) => this.collections.loungeUsers.doc(doc.id));
        const userSnaps = await this.firestore.getAll(...chunkRefs);
        for (let j = 0; j < userSnaps.length; j += 1) {
          const snap = userSnaps[j];
          if (!snap.exists) {
            continue;
          }
          const user = snap.data() as LoungeUserDoc;
          const sub = subChunk[j].data();
          const projected = projectEffectiveLoungeQuota(sub, [], now);
          if (
            projected.tier === params.tier &&
            (params.status === 'ALL' || user.status === params.status)
          ) {
            matchedUsers.push(user);
          }
        }
      }
      const totalItems = matchedUsers.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / params.limit));
      const clampedPage = Math.min(params.page, totalPages);
      const start = (clampedPage - 1) * params.limit;
      return {
        users: matchedUsers.slice(start, start + params.limit),
        totalItems,
        searchTruncated,
      };
    }

    const baseQuery: Query<LoungeUserDoc> =
      params.status !== 'ALL'
        ? this.collections.loungeUsers
            .where('status', '==', params.status as LoungeAccountStatus)
            .orderBy('createdAt', 'desc')
        : this.collections.loungeUsers.orderBy('createdAt', 'desc');

    const countSnap = await baseQuery.count().get();
    const totalItems = countSnap.data().count;
    const totalPages = Math.max(1, Math.ceil(totalItems / params.limit));
    const clampedPage = Math.min(params.page, totalPages);
    const offset = (clampedPage - 1) * params.limit;
    const snap = await (offset > 0 ? baseQuery.offset(offset) : baseQuery)
      .limit(params.limit)
      .get();
    return {
      users: snap.docs.map((doc) => doc.data()),
      totalItems,
      searchTruncated: false,
    };
  }

  private async filterByEffectiveTier(
    users: readonly LoungeUserDoc[],
    tier: LoungeAdminUserTierFilter,
  ): Promise<LoungeUserDoc[]> {
    if (tier === 'ALL' || users.length === 0) {
      return [...users];
    }
    const now = new Date();
    const subsByUid = await this.getSubscriptionsByUids(users.map((u) => u.uid));
    return users.filter((u) => {
      const sub = subsByUid.get(u.uid);
      if (!sub) {
        throw new Error(`Missing lounge_subscriptions invariant for user "${u.uid}"`);
      }
      return projectEffectiveLoungeQuota(sub, [], now).tier === tier;
    });
  }

  private async searchUsersBounded(
    params: LoungeAdminUserQueryParams,
    rawSearch: string,
  ): Promise<LoungeAdminUserPageRaw> {
    const cleanHandle = rawSearch.startsWith('@') ? rawSearch : `@${rawSearch}`;
    const lowerSearch = rawSearch.toLowerCase();
    const lowerHandle = cleanHandle.toLowerCase();

    // Guard direct doc lookup against path separators (`/`) or oversized IDs.
    const byUidPromise = DOC_ID_PATTERN.test(rawSearch)
      ? this.collections.loungeUsers.doc(rawSearch).get()
      : Promise.resolve(null);

    // Exact-match priority lookups (`uid`, `xUserId`, `xHandle`).
    const [byUidSnap, byXUserSnap, byHandleSnap] = await Promise.all([
      byUidPromise,
      this.collections.loungeUsers.where('xUserId', '==', rawSearch).limit(5).get(),
      this.collections.loungeUsers.where('xHandle', '==', cleanHandle).limit(5).get(),
    ]);

    const exactMap = new Map<string, LoungeUserDoc>();
    if (byUidSnap && byUidSnap.exists) {
      const data = byUidSnap.data();
      if (data) exactMap.set(data.uid, data);
    }
    for (const doc of byXUserSnap.docs) {
      exactMap.set(doc.id, doc.data());
    }
    for (const doc of byHandleSnap.docs) {
      exactMap.set(doc.id, doc.data());
    }

    if (exactMap.size > 0) {
      const statusFiltered = Array.from(exactMap.values()).filter(
        (u) => params.status === 'ALL' || u.status === params.status,
      );
      const filtered = await this.filterByEffectiveTier(statusFiltered, params.tier);
      const totalItems = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / params.limit));
      const clampedPage = Math.min(params.page, totalPages);
      const start = (clampedPage - 1) * params.limit;
      return {
        users: filtered.slice(start, start + params.limit),
        totalItems,
        searchTruncated: false,
      };
    }

    // Bounded fallback scan capped at SEARCH_FALLBACK_SCAN_CAP docs.
    const scanBase: Query<LoungeUserDoc> =
      params.status !== 'ALL'
        ? this.collections.loungeUsers
            .where('status', '==', params.status as LoungeAccountStatus)
            .orderBy('createdAt', 'desc')
        : this.collections.loungeUsers.orderBy('createdAt', 'desc');
    const scanSnap = await scanBase.limit(SEARCH_FALLBACK_SCAN_CAP + 1).get();
    const searchTruncated = scanSnap.size > SEARCH_FALLBACK_SCAN_CAP;
    const textMatched = scanSnap.docs
      .slice(0, SEARCH_FALLBACK_SCAN_CAP)
      .map((doc) => doc.data())
      .filter(
        (u) =>
          u.uid.toLowerCase().includes(lowerSearch) ||
          u.xUserId.toLowerCase().includes(lowerSearch) ||
          u.xHandle.toLowerCase().includes(lowerHandle) ||
          u.xHandle.toLowerCase().includes(lowerSearch) ||
          u.displayName.toLowerCase().includes(lowerSearch),
      );
    const candidates = await this.filterByEffectiveTier(textMatched, params.tier);
    const totalItems = candidates.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / params.limit));
    const clampedPage = Math.min(params.page, totalPages);
    const start = (clampedPage - 1) * params.limit;
    return {
      users: candidates.slice(start, start + params.limit),
      totalItems,
      searchTruncated,
    };
  }

  /** Lists paginated announcements (published and drafts) ordered by `publishedAt DESC`. */
  public async listAnnouncements(params: {
    readonly page: number;
    readonly limit: number;
  }): Promise<{ readonly items: LoungeAnnouncementDoc[]; readonly totalItems: number }> {
    const baseQuery = this.collections.loungeAnnouncements.orderBy('publishedAt', 'desc');
    const countSnap = await baseQuery.count().get();
    const totalItems = countSnap.data().count;
    const totalPages = Math.max(1, Math.ceil(totalItems / params.limit));
    const clampedPage = Math.min(params.page, totalPages);
    const offset = (clampedPage - 1) * params.limit;
    const snap = await (offset > 0 ? baseQuery.offset(offset) : baseQuery)
      .limit(params.limit)
      .get();
    return {
      items: snap.docs.map((doc) => doc.data()),
      totalItems,
    };
  }

  /** Finds a single announcement document by ID. */
  public async findAnnouncementById(id: string): Promise<LoungeAnnouncementDoc | null> {
    const snap = await this.collections.loungeAnnouncements.doc(id).get();
    return snap.exists ? (snap.data() ?? null) : null;
  }

  /** Creates a new announcement document in `lounge_announcements`. */
  public async createAnnouncement(doc: LoungeAnnouncementDoc): Promise<LoungeAnnouncementDoc> {
    await this.collections.loungeAnnouncements.doc(doc.id).set(doc);
    return doc;
  }

  /** Updates an existing announcement document while preserving existing read receipts. */
  public async updateAnnouncement(
    id: string,
    patch: {
      readonly sourceLocale?: LoungeAnnouncementSourceLocale;
      readonly translations?: LoungeAnnouncementTranslations;
      readonly severity?: LoungeAnnouncementSeverity;
      readonly targetAudience?: LoungeAnnouncementTargetAudience;
      readonly isPublished?: boolean;
      readonly updatedAt: string;
    },
  ): Promise<LoungeAnnouncementDoc | null> {
    const ref = this.collections.loungeAnnouncements.doc(id);
    return this.firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap.data();
      if (!snap.exists || !existing) {
        return null;
      }
      const nextSourceLocale = patch.sourceLocale ?? existing.sourceLocale;
      const nextTranslations = patch.translations ?? existing.translations;
      if (nextTranslations[nextSourceLocale] === undefined) {
        throw new AnnouncementInvariantError(
          `Translations map must include sourceLocale "${nextSourceLocale}"`,
        );
      }
      const nextDoc: LoungeAnnouncementDoc = {
        ...existing,
        sourceLocale: nextSourceLocale,
        translations: nextTranslations,
        ...(patch.severity !== undefined ? { severity: patch.severity } : {}),
        ...(patch.targetAudience !== undefined ? { targetAudience: patch.targetAudience } : {}),
        ...(patch.isPublished !== undefined ? { isPublished: patch.isPublished } : {}),
        updatedAt: patch.updatedAt,
      };
      tx.set(ref, nextDoc);
      return nextDoc;
    });
  }

  /**
   * Deletes an announcement and cleans up orphaned `lounge_announcement_reads` rows in 450-write batches.
   */
  public async deleteAnnouncement(id: string): Promise<boolean> {
    const ref = this.collections.loungeAnnouncements.doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return false;
    }
    await deleteQueryInBatches(
      this.firestore,
      this.collections.loungeAnnouncementReads.where('announcementId', '==', id),
    );
    await ref.delete();
    return true;
  }
}
