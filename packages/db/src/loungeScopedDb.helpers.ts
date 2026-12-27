/**
 * @fileoverview Tenant-scoped Private Lounge collection accessors preventing cross-tenant queries.
 */

import type { CollectionReference } from '@google-cloud/firestore';
import { buildLoungeAnnouncementReadDocId } from './converters/lounge/loungeAnnouncement.converters';
import type {
  LoungeAnnouncementDoc,
  LoungeAnnouncementReadDoc,
  LoungeAttachmentDoc,
  LoungeCreditLotDoc,
  LoungeGalleryItemDoc,
  LoungeMessageDoc,
  LoungeQuotaLedgerDoc,
  LoungeRagMemoryDoc,
  LoungeSessionDoc,
  LoungeSubscriptionDoc,
  LoungeUserDoc,
} from './schema';

/** Minimal typed Lounge collection references required to construct user-scoped accessors. */
export interface LoungeDbCollections {
  readonly loungeUsers: CollectionReference<LoungeUserDoc>;
  readonly loungeSubscriptions: CollectionReference<LoungeSubscriptionDoc>;
  readonly loungeSessions: CollectionReference<LoungeSessionDoc>;
  readonly loungeMessages: CollectionReference<LoungeMessageDoc>;
  readonly loungeRagMemories: CollectionReference<LoungeRagMemoryDoc>;
  readonly loungeGallery: CollectionReference<LoungeGalleryItemDoc>;
  readonly loungeCreditLots: CollectionReference<LoungeCreditLotDoc>;
  readonly loungeQuotaLedger: CollectionReference<LoungeQuotaLedgerDoc>;
  readonly loungeAttachments: CollectionReference<LoungeAttachmentDoc>;
  readonly loungeAnnouncements?: CollectionReference<LoungeAnnouncementDoc>;
  readonly loungeAnnouncementReads?: CollectionReference<LoungeAnnouncementReadDoc>;
}

/**
 * Verifies at runtime that a fetched Private Lounge record belongs exclusively to `expectedUid`
 * to prevent cross-tenant data leakage even if a downstream query filter were misconfigured.
 *
 * @throws Error When `expectedUid` is blank or `record.uid !== expectedUid`.
 */
export function assertLoungeRecordOwnedByUid<T extends { uid: string }>(
  record: T,
  expectedUid: string,
  collectionName: string,
): T {
  const normalizedUid = expectedUid.trim();
  if (!normalizedUid) {
    throw new Error(`Tenant UID must not be empty when accessing ${collectionName}`);
  }
  if (record.uid !== normalizedUid) {
    throw new Error(
      `Cross-tenant access blocked on ${collectionName}: expected uid "${normalizedUid}" but got "${record.uid}"`,
    );
  }
  return record;
}

function normalizeScopedLoungeUid(uid: string): string {
  const scopedUid = uid.trim();
  if (!scopedUid) {
    throw new Error('Cannot construct user-scoped Lounge DB accessor with empty uid');
  }
  return scopedUid;
}

/**
 * Creates a strictly tenant-scoped accessor for Private Lounge Account billing/quota collections.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeAccountDb(
  collections: Pick<
    LoungeDbCollections,
    'loungeSubscriptions' | 'loungeCreditLots' | 'loungeQuotaLedger'
  >,
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  return {
    uid: scopedUid,
    subscriptionDoc: () => collections.loungeSubscriptions.doc(scopedUid),
    creditLotDoc: (lotId: string) => collections.loungeCreditLots.doc(lotId),
    creditLotsQuery: () => collections.loungeCreditLots.where('uid', '==', scopedUid),
    quotaLedgerQuery: () => collections.loungeQuotaLedger.where('uid', '==', scopedUid),
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}

/**
 * Creates a strictly tenant-scoped accessor for Private Lounge Gallery collections.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeGalleryDb(
  collections: Pick<LoungeDbCollections, 'loungeUsers' | 'loungeGallery'>,
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  return {
    uid: scopedUid,
    userDoc: () => collections.loungeUsers.doc(scopedUid),
    galleryDoc: (assetId: string) => collections.loungeGallery.doc(`${scopedUid}_${assetId}`),
    galleryQuery: () => collections.loungeGallery.where('uid', '==', scopedUid),
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}

/**
 * Creates a strictly tenant-scoped accessor for Private Lounge Session/Message/RAG collections.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeSessionDb(
  collections: Pick<
    LoungeDbCollections,
    'loungeUsers' | 'loungeSessions' | 'loungeMessages' | 'loungeRagMemories'
  >,
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  return {
    uid: scopedUid,
    userDoc: () => collections.loungeUsers.doc(scopedUid),
    sessionDoc: () => collections.loungeSessions.doc(scopedUid),
    messagesQuery: () => collections.loungeMessages.where('uid', '==', scopedUid),
    ragMemoriesQuery: () => collections.loungeRagMemories.where('uid', '==', scopedUid),
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}

/**
 * Creates a strictly tenant-scoped accessor for Private Lounge Attachment ownership documents.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeAttachmentDb(
  collections: Pick<LoungeDbCollections, 'loungeUsers' | 'loungeAttachments'>,
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  return {
    uid: scopedUid,
    userDoc: () => collections.loungeUsers.doc(scopedUid),
    attachmentDoc: (attachmentId: string) => collections.loungeAttachments.doc(attachmentId),
    attachmentsQuery: () => collections.loungeAttachments.where('uid', '==', scopedUid),
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}

/**
 * Creates a strictly tenant-scoped accessor for Private Lounge announcement read receipts.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeAnnouncementReadDb(
  collections: {
    readonly loungeAnnouncementReads: CollectionReference<LoungeAnnouncementReadDoc>;
  },
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  return {
    uid: scopedUid,
    readDoc: (announcementId: string) =>
      collections.loungeAnnouncementReads.doc(
        buildLoungeAnnouncementReadDocId(scopedUid, announcementId),
      ),
    readsQuery: () => collections.loungeAnnouncementReads.where('uid', '==', scopedUid),
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}

/**
 * Creates a strictly tenant-scoped accessor over isolated `lounge_*` collections so repositories
 * cannot execute unscoped queries or access another user's records accidentally.
 *
 * @throws Error When `uid` is empty or whitespace.
 */
export function createUserScopedLoungeDb(
  collections: Pick<
    LoungeDbCollections,
    | 'loungeUsers'
    | 'loungeSubscriptions'
    | 'loungeSessions'
    | 'loungeMessages'
    | 'loungeRagMemories'
    | 'loungeGallery'
    | 'loungeCreditLots'
    | 'loungeQuotaLedger'
  >,
  uid: string,
) {
  const scopedUid = normalizeScopedLoungeUid(uid);
  const account = createUserScopedLoungeAccountDb(collections, scopedUid);
  const gallery = createUserScopedLoungeGalleryDb(collections, scopedUid);
  const session = createUserScopedLoungeSessionDb(collections, scopedUid);
  return {
    uid: scopedUid,
    userDoc: () => collections.loungeUsers.doc(scopedUid),
    subscriptionDoc: account.subscriptionDoc,
    sessionDoc: session.sessionDoc,
    galleryDoc: gallery.galleryDoc,
    creditLotDoc: account.creditLotDoc,
    messagesQuery: session.messagesQuery,
    ragMemoriesQuery: session.ragMemoriesQuery,
    galleryQuery: gallery.galleryQuery,
    creditLotsQuery: account.creditLotsQuery,
    quotaLedgerQuery: account.quotaLedgerQuery,
    assertOwned: <T extends { uid: string }>(record: T, collectionName: string): T =>
      assertLoungeRecordOwnedByUid(record, scopedUid, collectionName),
  };
}
