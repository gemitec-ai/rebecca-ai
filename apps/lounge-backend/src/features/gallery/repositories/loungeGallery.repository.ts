import type { Firestore, Transaction } from '@google-cloud/firestore';
import {
  COLLECTIONS,
  assertLoungeRecordOwnedByUid,
  createUserScopedLoungeGalleryDb,
  type DbCollections,
} from '@rebecca/db';
import {
  AssetStatus,
  type LoungeGalleryItem,
  type LoungeGalleryListResponseDto,
  type LoungePaginationQueryDto,
} from '@rebecca/types';
import { LoungeValidationError, normalizePaginationQuery } from '../../../utils/errors';
import { deleteQueryInBatches } from '../../../utils/firestoreBatch';

/** Default page size applied consistently across Gallery controller, use case, and repository. */
export const DEFAULT_LOUNGE_GALLERY_LIMIT = 12;

/**
 * Outcome returned by {@link ILoungeGalleryRepository.unlockGalleryItem}, explicitly distinguishing
 * a first-time unlock from an idempotent hit on an already-unlocked record.
 */
export interface LoungeGalleryUnlockResult {
  readonly item: LoungeGalleryItem;
  readonly isNewlyUnlocked: boolean;
}

/**
 * Persistence boundary for isolated `lounge_gallery` user illustration unlock records.
 */
export interface ILoungeGalleryRepository {
  /**
   * Lists paginated Bot illustration gallery items owned by `uid`.
   *
   * @throws LoungeValidationError When `query.cursor` is invalid or belongs to another user (`400`).
   */
  listGalleryByUid(
    uid: string,
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeGalleryListResponseDto>;
  /**
   * Idempotently unlocks a Bot illustration for `uid` when `lounge_users/{uid}` is `ACTIVE`;
   * returns `null` without writing when the account is missing, non-active, or the catalog asset
   * is not `AssetStatus.SUCCESS`. Sets `isNewlyUnlocked: true` strictly on first-time persistence.
   */
  unlockGalleryItem(
    uid: string,
    assetId: string,
    imageUrl: string,
    sessionId: string,
  ): Promise<LoungeGalleryUnlockResult | null>;
  /** Returns the authoritative Firestore count of unlocked gallery records owned by `uid`. */
  countUnlockedGalleryItems(uid: string): Promise<number>;
  /** Permanently deletes all gallery items owned by `uid` in chunked batches. */
  deleteAllUserGalleryItems(uid: string): Promise<void>;
  /**
   * Finds a single unlocked gallery record strictly owned by `uid`, returning `null` when missing
   * or still locked.
   */
  findUnlockedGalleryItem(uid: string, assetId: string): Promise<LoungeGalleryItem | null>;
  /**
   * Reads the Bot illustration catalog entry (`images/{assetId}`) and returns its canonical storage
   * URL only when `status === AssetStatus.SUCCESS`, or `null` otherwise.
   */
  findReadyBotImageUrl(assetId: string): Promise<string | null>;
}

/**
 * Firestore repository managing unlocked `lounge_gallery` items scoped strictly to the caller UID
 * while aggregating catalog totals read-only from `collections.images`.
 */
export class LoungeGalleryRepository implements ILoungeGalleryRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<
      DbCollections,
      'loungeUsers' | 'loungeGallery' | 'images'
    >,
  ) {}

  /**
   * Lists paginated Bot illustration gallery items for `uid`, ordering unlocked illustrations
   * chronologically by acquisition timestamp (`unlockedAt` ascending, tie-broken by document ID
   * ascending) followed by persisted locked records and virtual locked catalog placeholder slots
   * up to `summary.totalCount` so uncollected entries render as locked frames without exposing
   * unreleased asset URLs or IDs.
   *
   * @throws LoungeValidationError When an explicit `cursor` does not exist or belongs to another user (`400`).
   */
  public async listGalleryByUid(
    uid: string,
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeGalleryListResponseDto> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_GALLERY);
    const safeQuery = normalizePaginationQuery(query, DEFAULT_LOUNGE_GALLERY_LIMIT);
    const scoped = createUserScopedLoungeGalleryDb(this.collections, uid);

    const unlockedQuery = scoped
      .galleryQuery()
      .where('unlocked', '==', true)
      .orderBy('unlockedAt', 'asc')
      .orderBy('__name__', 'asc');
    const storedLockedQuery = scoped
      .galleryQuery()
      .where('unlocked', '==', false)
      .orderBy('__name__', 'asc');

    const [totalSnap, unlockedCountSnap, readyCatalogCountSnap] = await Promise.all([
      scoped.galleryQuery().count().get(),
      scoped.galleryQuery().where('unlocked', '==', true).count().get(),
      this.collections.images.where('status', '==', AssetStatus.SUCCESS).count().get(),
    ]);

    const totalStoredItems = totalSnap.data().count;
    const unlockedCount = unlockedCountSnap.data().count;
    const storedLockedCount = Math.max(0, totalStoredItems - unlockedCount);
    const readyCatalogCount = readyCatalogCountSnap.data().count;
    const totalCount = Math.max(unlockedCount, readyCatalogCount, totalStoredItems);
    const totalPages = Math.max(1, Math.ceil(totalCount / safeQuery.limit));

    if (safeQuery.cursor) {
      const cursorSnap = await this.collections.loungeGallery.doc(safeQuery.cursor).get();
      const cursorData = cursorSnap.data();
      if (!cursorSnap.exists || cursorData?.uid !== uid) {
        throw new LoungeValidationError('Invalid gallery pagination cursor');
      }
      const combinedDocs: LoungeGalleryItem[] = [];
      if (cursorData?.unlocked) {
        const unlockedSnap = await unlockedQuery
          .startAfter(cursorSnap)
          .limit(safeQuery.limit + 1)
          .get();
        combinedDocs.push(
          ...unlockedSnap.docs.map((doc) =>
            scoped.assertOwned(doc.data(), COLLECTIONS.LOUNGE_GALLERY),
          ),
        );
        if (combinedDocs.length <= safeQuery.limit && storedLockedCount > 0) {
          const lockedSnap = await storedLockedQuery
            .limit(safeQuery.limit + 1 - combinedDocs.length)
            .get();
          combinedDocs.push(
            ...lockedSnap.docs.map((doc) =>
              scoped.assertOwned(doc.data(), COLLECTIONS.LOUNGE_GALLERY),
            ),
          );
        }
      } else {
        const lockedSnap = await storedLockedQuery
          .startAfter(cursorSnap)
          .limit(safeQuery.limit + 1)
          .get();
        combinedDocs.push(
          ...lockedSnap.docs.map((doc) =>
            scoped.assertOwned(doc.data(), COLLECTIONS.LOUNGE_GALLERY),
          ),
        );
      }
      const hasMore = combinedDocs.length > safeQuery.limit;
      const pagedData = combinedDocs.slice(0, safeQuery.limit);
      const nextCursor =
        hasMore && pagedData.length > 0 ? pagedData[pagedData.length - 1].id : null;
      return {
        data: pagedData,
        meta: {
          totalItems: totalCount,
          totalPages,
          currentPage: Math.min(safeQuery.page, totalPages),
          limit: safeQuery.limit,
          nextCursor,
          hasMore,
        },
        summary: {
          unlockedCount,
          totalCount,
        },
      };
    }

    const currentPage = Math.min(safeQuery.page, totalPages);
    const startOffset = (currentPage - 1) * safeQuery.limit;
    const storedPageData: LoungeGalleryItem[] = [];

    if (startOffset < unlockedCount) {
      const unlockedPagedQuery =
        startOffset > 0 ? unlockedQuery.offset(startOffset) : unlockedQuery;
      const unlockedSnap = await unlockedPagedQuery.limit(safeQuery.limit).get();
      storedPageData.push(
        ...unlockedSnap.docs.map((doc) =>
          scoped.assertOwned(doc.data(), COLLECTIONS.LOUNGE_GALLERY),
        ),
      );
    }

    if (storedLockedCount > 0 && storedPageData.length < safeQuery.limit) {
      const lockedOffset = Math.max(0, startOffset - unlockedCount);
      const lockedLimit = safeQuery.limit - storedPageData.length;
      if (lockedOffset < storedLockedCount) {
        const lockedPagedQuery =
          lockedOffset > 0 ? storedLockedQuery.offset(lockedOffset) : storedLockedQuery;
        const lockedSnap = await lockedPagedQuery.limit(lockedLimit).get();
        storedPageData.push(
          ...lockedSnap.docs.map((doc) =>
            scoped.assertOwned(doc.data(), COLLECTIONS.LOUNGE_GALLERY),
          ),
        );
      }
    }

    const hasMoreStoredDocs = startOffset + storedPageData.length < totalStoredItems;

    const expectedPageCount = Math.min(safeQuery.limit, Math.max(0, totalCount - startOffset));
    const lockedNeeded = Math.max(0, expectedPageCount - storedPageData.length);
    const lockedPlaceholders: LoungeGalleryItem[] = Array.from(
      { length: lockedNeeded },
      (_, idx) => {
        const slotNumber = startOffset + storedPageData.length + idx + 1;
        return {
          id: `${uid}_locked_${slotNumber}`,
          uid,
          assetId: `locked_${slotNumber}`,
          imageUrl: '',
          unlocked: false,
        };
      },
    );

    const pagedData = [...storedPageData, ...lockedPlaceholders];
    const hasMore = startOffset + pagedData.length < totalCount;
    const nextCursor =
      hasMoreStoredDocs && storedPageData.length > 0
        ? storedPageData[storedPageData.length - 1].id
        : null;

    return {
      data: pagedData,
      meta: {
        totalItems: totalCount,
        totalPages,
        currentPage,
        limit: safeQuery.limit,
        nextCursor,
        hasMore,
      },
      summary: {
        unlockedCount,
        totalCount,
      },
    };
  }

  /**
   * Persists a Bot illustration asset displayed during chat into the user's Gallery idempotently
   * while verifying inside the transaction that `lounge_users/{uid}` is `ACTIVE` and that
   * `images/{assetId}` still exists with `AssetStatus.SUCCESS` (preventing TOCTOU unlocks of
   * concurrently deleted assets). Returns `isNewlyUnlocked: false` when already unlocked.
   */
  public async unlockGalleryItem(
    uid: string,
    assetId: string,
    imageUrl: string,
    sessionId: string,
  ): Promise<LoungeGalleryUnlockResult | null> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_GALLERY);
    const scoped = createUserScopedLoungeGalleryDb(this.collections, uid);
    const docRef = scoped.galleryDoc(assetId);
    const imageRef = this.collections.images.doc(assetId);

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const [userSnap, existingSnap, imageSnap] = await Promise.all([
        tx.get(scoped.userDoc()),
        tx.get(docRef),
        tx.get(imageRef),
      ]);
      const userDoc = userSnap.data();
      if (!userSnap.exists || !userDoc || userDoc.status !== 'ACTIVE') {
        return null;
      }

      const imageDoc = imageSnap.data();
      if (!imageSnap.exists || !imageDoc || imageDoc.status !== AssetStatus.SUCCESS) {
        return null;
      }

      const existing = existingSnap.data();
      if (existingSnap.exists && existing && existing.unlocked) {
        return {
          item: scoped.assertOwned(existing, COLLECTIONS.LOUNGE_GALLERY),
          isNewlyUnlocked: false,
        };
      }

      const item: LoungeGalleryItem = {
        id: `${uid}_${assetId}`,
        uid,
        assetId,
        imageUrl,
        unlocked: true,
        unlockedAt: existing?.unlockedAt ?? new Date().toISOString(),
        sourceSessionId: sessionId,
      };
      tx.set(docRef, item);
      return {
        item,
        isNewlyUnlocked: true,
      };
    });
  }

  /** @inheritdoc */
  public async countUnlockedGalleryItems(uid: string): Promise<number> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_GALLERY);
    const scoped = createUserScopedLoungeGalleryDb(this.collections, uid);
    const snap = await scoped.galleryQuery().where('unlocked', '==', true).count().get();
    return snap.data().count;
  }

  /** Permanently deletes all gallery items owned by `uid` in chunks (`<= 450`). */
  public async deleteAllUserGalleryItems(uid: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_GALLERY);
    const scoped = createUserScopedLoungeGalleryDb(this.collections, uid);
    await deleteQueryInBatches(this.firestore, scoped.galleryQuery());
  }

  /** @inheritdoc */
  public async findUnlockedGalleryItem(
    uid: string,
    assetId: string,
  ): Promise<LoungeGalleryItem | null> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_GALLERY);
    const scoped = createUserScopedLoungeGalleryDb(this.collections, uid);
    const snap = await scoped.galleryDoc(assetId).get();
    const data = snap.data();
    if (!snap.exists || !data || !data.unlocked) {
      return null;
    }
    return scoped.assertOwned(data, COLLECTIONS.LOUNGE_GALLERY);
  }

  /** @inheritdoc */
  public async findReadyBotImageUrl(assetId: string): Promise<string | null> {
    const snap = await this.collections.images.doc(assetId).get();
    const data = snap.data();
    if (
      !snap.exists ||
      !data ||
      data.status !== AssetStatus.SUCCESS ||
      typeof data.url !== 'string'
    ) {
      return null;
    }
    const trimmed = data.url.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
