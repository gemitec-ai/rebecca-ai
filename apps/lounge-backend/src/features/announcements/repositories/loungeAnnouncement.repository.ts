import { Timestamp, type Firestore } from '@google-cloud/firestore';
import {
  buildLoungeAnnouncementReadDocId,
  createUserScopedLoungeAnnouncementReadDb,
  type DbCollections,
} from '@rebecca/db';
import {
  LOUNGE_ANNOUNCEMENT_UNREAD_MAX_ITEMS,
  LOUNGE_ANNOUNCEMENT_UNREAD_WINDOW_DAYS,
  toPublicLoungeAnnouncement,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementItemDto,
  type LoungeAnnouncementListResponseDto,
  type LoungeAnnouncementReadDoc,
  type LoungeLanguage,
  type LoungePaginationQueryDto,
  type LoungeUnreadAnnouncementsResponseDto,
} from '@rebecca/types';
import { LoungeNotFoundError, normalizePaginationQuery } from '../../../utils/errors';
import { deleteQueryInBatches } from '../../../utils/firestoreBatch';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ANNOUNCEMENTS_PAGE_LIMIT = 20;

/**
 * Persistence boundary for reading published `lounge_announcements` and managing
 * deterministic `${uid}_${announcementId}` `lounge_announcement_reads` records.
 */
export interface ILoungeAnnouncementRepository {
  /**
   * Lists paginated published announcements with per-user read status joined in 1 `getAll()` RPC.
   */
  listPublishedForUser(
    uid: string,
    userCreatedAtIso: string,
    preferredLocale: LoungeLanguage,
    query?: LoungePaginationQueryDto,
    now?: Date,
  ): Promise<LoungeAnnouncementListResponseDto>;
  /**
   * Lists unread published announcements inside the bounded 90-day active window
   * (capped at latest `50` items), including `targetAudience: 'ALL'` announcements
   * published before `userCreatedAtIso` while restricting `'EXISTING_ONLY'` announcements
   * to `publishedAt >= userCreatedAtIso`, sorted `IMPORTANT` first and then `publishedAt DESC`.
   */
  listUnreadForUser(
    uid: string,
    userCreatedAtIso: string,
    preferredLocale: LoungeLanguage,
    now?: Date,
  ): Promise<LoungeUnreadAnnouncementsResponseDto>;
  /**
   * Idempotently marks a single published announcement as read for `uid`.
   *
   * @throws LoungeNotFoundError When the announcement does not exist or is unpublished.
   */
  markRead(uid: string, announcementId: string, now?: Date): Promise<{ readonly readAt: string }>;
  /**
   * Idempotently marks up to 50 published announcements as read for `uid` in a single batch.
   *
   * @throws LoungeNotFoundError When any requested announcement is missing or unpublished.
   */
  markManyRead(
    uid: string,
    announcementIds: readonly string[],
    now?: Date,
  ): Promise<{ readonly readAt: string; readonly markedIds: string[] }>;
  /** Permanently deletes all `lounge_announcement_reads` rows belonging to `uid` in chunked batches. */
  deleteAllUserAnnouncementReads(uid: string): Promise<void>;
}

/**
 * Computes the lower-bound ISO timestamp for bounded unread announcement queries (`now - 90 days`).
 */
function resolveLookbackWindowStartIso(now: Date): string {
  const ninetyDaysAgoMs = now.getTime() - LOUNGE_ANNOUNCEMENT_UNREAD_WINDOW_DAYS * DAY_MS;
  return new Date(ninetyDaysAgoMs).toISOString();
}

/**
 * Determines whether a published announcement within the 90-day lookback window applies to a user.
 * `'ALL'` announcements are visible to newly signed-up users regardless of `userCreatedAtIso`;
 * `'EXISTING_ONLY'` announcements require `publishedAt >= userCreatedAtIso`.
 */
function isAnnouncementEligibleForUser(
  doc: Pick<LoungeAnnouncementDoc, 'targetAudience' | 'publishedAt'>,
  userCreatedMs: number,
): boolean {
  if (doc.targetAudience === 'ALL') {
    return true;
  }
  return !Number.isFinite(userCreatedMs) || Date.parse(doc.publishedAt) >= userCreatedMs;
}

/**
 * Sorts announcement items with `IMPORTANT` first, then descending `publishedAt`.
 */
function sortUnreadItems(items: LoungeAnnouncementItemDto[]): LoungeAnnouncementItemDto[] {
  return [...items].sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === 'IMPORTANT' ? -1 : 1;
    }
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  });
}

/**
 * Firestore repository implementing constant-2-RPC bounded announcement queries
 * and chunked withdrawal cleanup without `not-in` limits or full-table scans.
 */
export class LoungeAnnouncementRepository implements ILoungeAnnouncementRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<
      DbCollections,
      'loungeAnnouncements' | 'loungeAnnouncementReads'
    >,
  ) {}

  private async batchJoinReads(
    uid: string,
    announcements: readonly LoungeAnnouncementDoc[],
    preferredLocale: LoungeLanguage,
  ): Promise<LoungeAnnouncementItemDto[]> {
    if (announcements.length === 0) {
      return [];
    }
    const readRefs = announcements.map((ann) =>
      this.collections.loungeAnnouncementReads.doc(
        buildLoungeAnnouncementReadDocId(uid, ann.id),
      ),
    );
    const readSnaps = await this.firestore.getAll(...readRefs);
    return announcements.map((ann, idx) => {
      const snap = readSnaps[idx];
      const readData = snap && snap.exists ? (snap.data() as LoungeAnnouncementReadDoc | undefined) : undefined;
      return toPublicLoungeAnnouncement(ann, readData?.readAt ?? null, preferredLocale);
    });
  }

  /** @inheritdoc */
  public async listUnreadForUser(
    uid: string,
    userCreatedAtIso: string,
    preferredLocale: LoungeLanguage,
    now: Date = new Date(),
  ): Promise<LoungeUnreadAnnouncementsResponseDto> {
    const windowStartIso = resolveLookbackWindowStartIso(now);
    const windowStartTimestamp = Timestamp.fromDate(new Date(windowStartIso));
    const activeSnap = await this.collections.loungeAnnouncements
      .where('isPublished', '==', true)
      .where('publishedAt', '>=', windowStartTimestamp)
      .orderBy('publishedAt', 'desc')
      .limit(LOUNGE_ANNOUNCEMENT_UNREAD_MAX_ITEMS)
      .get();

    const userCreatedMs = Date.parse(userCreatedAtIso);
    const eligibleDocs = activeSnap.docs
      .map((doc) => doc.data())
      .filter((doc) => isAnnouncementEligibleForUser(doc, userCreatedMs));
    const joined = await this.batchJoinReads(uid, eligibleDocs, preferredLocale);
    const unread = sortUnreadItems(joined.filter((item) => !item.isRead));
    return {
      items: unread,
      unreadCount: unread.length,
    };
  }

  /** @inheritdoc */
  public async listPublishedForUser(
    uid: string,
    userCreatedAtIso: string,
    preferredLocale: LoungeLanguage,
    query?: LoungePaginationQueryDto,
    now: Date = new Date(),
  ): Promise<LoungeAnnouncementListResponseDto> {
    const safeQuery = normalizePaginationQuery(query, DEFAULT_ANNOUNCEMENTS_PAGE_LIMIT);
    const baseQuery = this.collections.loungeAnnouncements
      .where('isPublished', '==', true)
      .orderBy('publishedAt', 'desc');

    const [countSnap, unreadSummary] = await Promise.all([
      baseQuery.count().get(),
      this.listUnreadForUser(uid, userCreatedAtIso, preferredLocale, now),
    ]);
    const totalItems = countSnap.data().count;
    const totalPages = Math.max(1, Math.ceil(totalItems / safeQuery.limit));
    const currentPage = Math.min(safeQuery.page, totalPages);
    const offset = (currentPage - 1) * safeQuery.limit;

    const pagedQuery = offset > 0 ? baseQuery.offset(offset) : baseQuery;
    const pageSnap = await pagedQuery.limit(safeQuery.limit).get();
    const docs = pageSnap.docs.map((doc) => doc.data());
    const items = await this.batchJoinReads(uid, docs, preferredLocale);
    const hasMore = offset + items.length < totalItems;

    return {
      data: items,
      meta: {
        totalItems,
        totalPages,
        currentPage,
        limit: safeQuery.limit,
        nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
        hasMore,
      },
      unreadCount: unreadSummary.unreadCount,
    };
  }

  /** @inheritdoc */
  public async markRead(
    uid: string,
    announcementId: string,
    now: Date = new Date(),
  ): Promise<{ readonly readAt: string }> {
    const annRef = this.collections.loungeAnnouncements.doc(announcementId);
    const scoped = createUserScopedLoungeAnnouncementReadDb(this.collections, uid);
    const readRef = scoped.readDoc(announcementId);
    const readId = buildLoungeAnnouncementReadDocId(uid, announcementId);

    const annSnap = await annRef.get();
    const ann = annSnap.data();
    if (!annSnap.exists || !ann || !ann.isPublished) {
      throw new LoungeNotFoundError('Announcement not found');
    }

    const readSnap = await readRef.get();
    const existing = readSnap.exists ? readSnap.data() : undefined;
    if (existing) {
      return { readAt: existing.readAt };
    }

    const readAt = now.toISOString();
    const record: LoungeAnnouncementReadDoc = {
      id: readId,
      uid,
      announcementId,
      readAt,
    };
    await readRef.set(record);
    return { readAt };
  }

  /** @inheritdoc */
  public async markManyRead(
    uid: string,
    announcementIds: readonly string[],
    now: Date = new Date(),
  ): Promise<{ readonly readAt: string; readonly markedIds: string[] }> {
    const uniqueIds = Array.from(new Set(announcementIds));
    if (uniqueIds.length === 0) {
      return { readAt: now.toISOString(), markedIds: [] };
    }

    const annRefs = uniqueIds.map((id) => this.collections.loungeAnnouncements.doc(id));
    const annSnaps = await this.firestore.getAll(...annRefs);
    const validIds: string[] = [];
    for (let i = 0; i < uniqueIds.length; i += 1) {
      const snap = annSnaps[i];
      const doc = snap && snap.exists ? (snap.data() as LoungeAnnouncementDoc | undefined) : undefined;
      if (!doc || !doc.isPublished) {
        throw new LoungeNotFoundError(`Announcement "${uniqueIds[i]}" not found`);
      }
      validIds.push(uniqueIds[i]);
    }

    const readAt = now.toISOString();
    const readRefs = validIds.map((id) =>
      this.collections.loungeAnnouncementReads.doc(buildLoungeAnnouncementReadDocId(uid, id)),
    );
    const existingSnaps = await this.firestore.getAll(...readRefs);

    const batch = this.firestore.batch();
    let hasWrites = false;
    for (let i = 0; i < validIds.length; i += 1) {
      if (existingSnaps[i]?.exists) {
        continue;
      }
      const announcementId = validIds[i];
      const docId = buildLoungeAnnouncementReadDocId(uid, announcementId);
      batch.set(readRefs[i], {
        id: docId,
        uid,
        announcementId,
        readAt,
      });
      hasWrites = true;
    }
    if (hasWrites) {
      await batch.commit();
    }

    return { readAt, markedIds: validIds };
  }

  /** @inheritdoc */
  public async deleteAllUserAnnouncementReads(uid: string): Promise<void> {
    const scoped = createUserScopedLoungeAnnouncementReadDb(this.collections, uid);
    await deleteQueryInBatches(this.firestore, scoped.readsQuery());
  }
}
