import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { purgeDeletedImageAssetReferences } from '../usecases/purgeDeletedImageAsset.usecase';

const IMAGES_DOCUMENT_PATH = 'images/{assetId}';

function sanitizeLogValue(value: string): string {
  return value.replace(/[\r\n]/g, '');
}

/**
 * Cloud Function trigger executed whenever an illustration catalog document (`images/{assetId}`)
 * is deleted from Firestore (via Dashboard, maintenance CLI, or Console).
 *
 * Delegates idempotent Private Lounge reference cleanup (`lounge_gallery` deletion and
 * `lounge_messages` image attachment scrubbing) to `purgeDeletedImageAssetReferences`.
 * Deliberately omits `processed_events` early-skip so Eventarc retries can self-heal any
 * partial multi-batch execution.
 */
export const onImageAssetDeleted = onDocumentDeleted(IMAGES_DOCUMENT_PATH, async (event) => {
  const rawAssetId = event.params?.assetId ?? event.data?.id ?? '';
  const assetId = rawAssetId.trim();

  if (!assetId) {
    logger.warn('onImageAssetDeleted invoked without a valid assetId', {
      eventId: event.id,
    });
    return;
  }

  const safeAssetId = sanitizeLogValue(assetId);

  try {
    const result = await purgeDeletedImageAssetReferences(getFirestore(), assetId);
    logger.info('Purged deleted image asset references from Private Lounge', {
      eventId: event.id,
      assetId: safeAssetId,
      deletedGalleryCount: result.deletedGalleryCount,
      scrubbedMessageCount: result.scrubbedMessageCount,
      galleryBatchesCommitted: result.galleryBatchesCommitted,
      messageBatchesCommitted: result.messageBatchesCommitted,
    });
  } catch (err) {
    const errorObj = err instanceof Error ? err : new Error(String(err));
    logger.error('Failed to purge deleted image asset references from Private Lounge', {
      eventId: event.id,
      assetId: safeAssetId,
      error: {
        name: errorObj.name,
        message: errorObj.message,
        stack: errorObj.stack,
      },
    });
    throw new Error(`Failed to purge deleted image asset references for ${safeAssetId}`, {
      cause: err,
    });
  }
});
