import { FieldValue, Firestore } from 'firebase-admin/firestore';

const COLLECTIONS = {
  LOUNGE_GALLERY: 'lounge_gallery',
  LOUNGE_MESSAGES: 'lounge_messages',
} as const;

/**
 * Maximum Firestore write operations per atomic batch.
 * Kept below Firestore's hard limit of 500 writes/batch to preserve headroom.
 */
export const PURGE_BATCH_LIMIT = 400;

/**
 * Summary of Private Lounge references purged after an illustration asset is deleted.
 */
export interface PurgeDeletedImageAssetResult {
  readonly assetId: string;
  readonly deletedGalleryCount: number;
  readonly scrubbedMessageCount: number;
  readonly galleryBatchesCommitted: number;
  readonly messageBatchesCommitted: number;
}

/**
 * Purges all Private Lounge references to a deleted illustration asset (`images/{assetId}`).
 *
 * - Physically deletes all matching `lounge_gallery` unlock records (`where('assetId', '==', assetId)`).
 * - Scrubs `imageAssetId` and `imageUrl` via `FieldValue.delete()` on all matching `lounge_messages`
 *   documents (`where('imageAssetId', '==', assetId)`) while preserving the assistant's text reply,
 *   session turn ordering, `messageCount`, and quota ledger.
 *
 * Operations are executed in bounded chunks (`<= PURGE_BATCH_LIMIT`) and are inherently idempotent
 * across Eventarc at-least-once redeliveries: any partial failure leaves remaining documents
 * discoverable on subsequent retries until zero references remain.
 *
 * @param db Firestore client instance.
 * @param rawAssetId Document ID of the deleted `images/{assetId}` record.
 * @param batchLimit Maximum mutations per Firestore WriteBatch (1..500).
 * @returns Aggregated counts of deleted gallery docs and scrubbed message docs.
 * @throws Error when `rawAssetId` is blank or `batchLimit` is out of range, or when Firestore I/O fails.
 */
export async function purgeDeletedImageAssetReferences(
  db: Firestore,
  rawAssetId: string,
  batchLimit: number = PURGE_BATCH_LIMIT
): Promise<PurgeDeletedImageAssetResult> {
  const assetId = rawAssetId.trim();
  if (!assetId) {
    throw new Error('assetId must be a non-empty string');
  }

  if (!Number.isInteger(batchLimit) || batchLimit < 1 || batchLimit > 500) {
    throw new Error(`batchLimit must be an integer between 1 and 500 (received ${String(batchLimit)})`);
  }

  let deletedGalleryCount = 0;
  let galleryBatchesCommitted = 0;

  while (true) {
    const gallerySnap = await db
      .collection(COLLECTIONS.LOUNGE_GALLERY)
      .where('assetId', '==', assetId)
      .limit(batchLimit)
      .get();

    if (gallerySnap.empty) {
      break;
    }

    const batch = db.batch();
    for (const doc of gallerySnap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();

    deletedGalleryCount += gallerySnap.size;
    galleryBatchesCommitted += 1;

    if (gallerySnap.size < batchLimit) {
      break;
    }
  }

  let scrubbedMessageCount = 0;
  let messageBatchesCommitted = 0;

  while (true) {
    const messageSnap = await db
      .collection(COLLECTIONS.LOUNGE_MESSAGES)
      .where('imageAssetId', '==', assetId)
      .limit(batchLimit)
      .get();

    if (messageSnap.empty) {
      break;
    }

    const batch = db.batch();
    for (const doc of messageSnap.docs) {
      batch.update(doc.ref, {
        imageAssetId: FieldValue.delete(),
        imageUrl: FieldValue.delete(),
      });
    }
    await batch.commit();

    scrubbedMessageCount += messageSnap.size;
    messageBatchesCommitted += 1;

    if (messageSnap.size < batchLimit) {
      break;
    }
  }

  return {
    assetId,
    deletedGalleryCount,
    scrubbedMessageCount,
    galleryBatchesCommitted,
    messageBatchesCommitted,
  };
}
