import type { Firestore } from '@google-cloud/firestore';
import {
  COLLECTIONS,
  createUserScopedLoungeAttachmentDb,
  getCollections,
  type DbCollections,
} from '@rebecca/db';
import type { LoungeAttachmentDoc } from '@rebecca/types';

const FIRESTORE_BATCH_DELETE_LIMIT = 450;

/**
 * Tenant-scoped persistence contract for `lounge_attachments` metadata documents.
 */
export interface ILoungeAttachmentRepository {
  /** Persists new attachment ownership metadata in `lounge_attachments`. */
  saveAttachmentMetadata(doc: LoungeAttachmentDoc): Promise<void>;
  /** Retrieves `attachmentId` strictly if it exists AND belongs to `uid`; otherwise returns `null`. */
  getOwnedAttachment(uid: string, attachmentId: string): Promise<LoungeAttachmentDoc | null>;
  /** Removes a single attachment metadata record owned by `uid`. */
  deleteAttachmentMetadata(uid: string, attachmentId: string): Promise<void>;
  /** Lists all attachment ownership records belonging to `uid`. */
  listOwnedAttachments(uid: string): Promise<readonly LoungeAttachmentDoc[]>;
  /** Batch-deletes all `lounge_attachments` records for `uid` and returns deleted docs for GCS cleanup. */
  deleteAllUserAttachments(uid: string): Promise<readonly LoungeAttachmentDoc[]>;
}

/**
 * Firestore repository managing `lounge_attachments` via `createUserScopedLoungeAttachmentDb`.
 */
export class FirestoreLoungeAttachmentRepository implements ILoungeAttachmentRepository {
  private readonly collections: DbCollections;

  constructor(private readonly db: Firestore) {
    this.collections = getCollections(db);
  }

  public async saveAttachmentMetadata(doc: LoungeAttachmentDoc): Promise<void> {
    const scoped = createUserScopedLoungeAttachmentDb(this.collections, doc.uid);
    scoped.assertOwned(doc, COLLECTIONS.LOUNGE_ATTACHMENTS);
    await scoped.attachmentDoc(doc.id).set(doc);
  }

  public async getOwnedAttachment(
    uid: string,
    attachmentId: string,
  ): Promise<LoungeAttachmentDoc | null> {
    const scoped = createUserScopedLoungeAttachmentDb(this.collections, uid);
    const snap = await scoped.attachmentDoc(attachmentId).get();
    if (!snap.exists) {
      return null;
    }
    const record = snap.data();
    if (!record || record.uid !== scoped.uid) {
      return null;
    }
    return scoped.assertOwned(record, COLLECTIONS.LOUNGE_ATTACHMENTS);
  }

  public async deleteAttachmentMetadata(uid: string, attachmentId: string): Promise<void> {
    const scoped = createUserScopedLoungeAttachmentDb(this.collections, uid);
    const existing = await scoped.attachmentDoc(attachmentId).get();
    if (!existing.exists) {
      return;
    }
    const data = existing.data();
    if (!data || data.uid !== scoped.uid) {
      return;
    }
    await scoped.attachmentDoc(attachmentId).delete();
  }

  public async listOwnedAttachments(uid: string): Promise<readonly LoungeAttachmentDoc[]> {
    const scoped = createUserScopedLoungeAttachmentDb(this.collections, uid);
    const snap = await scoped.attachmentsQuery().get();
    return snap.docs.map((docSnap) =>
      scoped.assertOwned(docSnap.data(), COLLECTIONS.LOUNGE_ATTACHMENTS),
    );
  }

  public async deleteAllUserAttachments(uid: string): Promise<readonly LoungeAttachmentDoc[]> {
    const scoped = createUserScopedLoungeAttachmentDb(this.collections, uid);
    const snap = await scoped.attachmentsQuery().get();
    if (snap.empty) {
      return [];
    }
    const docs = snap.docs.map((docSnap) =>
      scoped.assertOwned(docSnap.data(), COLLECTIONS.LOUNGE_ATTACHMENTS),
    );
    for (let i = 0; i < snap.docs.length; i += FIRESTORE_BATCH_DELETE_LIMIT) {
      const batch = this.db.batch();
      const slice = snap.docs.slice(i, i + FIRESTORE_BATCH_DELETE_LIMIT);
      for (const docSnap of slice) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
    }
    return docs;
  }
}
