/**
 * @fileoverview Validated Firestore data converters for `lounge_announcements` and `lounge_announcement_reads`.
 */

import type { DocumentData, FirestoreDataConverter, QueryDocumentSnapshot } from '@google-cloud/firestore';
import {
  LOUNGE_ANNOUNCEMENT_SEVERITIES,
  LOUNGE_SUPPORTED_LANGUAGES,
} from '@rebecca/types';
import {
  COLLECTIONS,
  type LoungeAnnouncementContentLocale,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementReadDoc,
} from '../../schema';
import {
  toOptionalString,
  toRequiredBoolean,
  toRequiredEnum,
  toRequiredFirestoreTimestamp,
  toRequiredLoungeIso,
  toRequiredString,
} from '../converter.helpers';

const LOUNGE_ANNOUNCEMENT_CONTENT_LOCALES: readonly LoungeAnnouncementContentLocale[] = [
  ...LOUNGE_SUPPORTED_LANGUAGES,
  'bilingual',
];

/**
 * Builds the deterministic Firestore document ID for a user announcement read receipt.
 */
export function buildLoungeAnnouncementReadDocId(uid: string, announcementId: string): string {
  return `${uid}_${announcementId}`;
}

/**
 * Converter for admin-authored in-app `lounge_announcements` documents.
 */
export const loungeAnnouncementConverter: FirestoreDataConverter<LoungeAnnouncementDoc> = {
  toFirestore(doc: LoungeAnnouncementDoc): DocumentData {
    const data: DocumentData = {
      title: doc.title,
      content: doc.content,
      severity: doc.severity,
      contentLocale: doc.contentLocale,
      isPublished: doc.isPublished,
      publishedAt: toRequiredFirestoreTimestamp(doc.publishedAt, 'publishedAt'),
      createdAt: toRequiredFirestoreTimestamp(doc.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(doc.updatedAt, 'updatedAt'),
    };
    if (doc.createdBy !== undefined) {
      data['createdBy'] = doc.createdBy;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeAnnouncementDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const createdBy = toOptionalString(
      data['createdBy'],
      COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
      id,
      'createdBy',
    );
    return {
      id,
      title: toRequiredString(data['title'], COLLECTIONS.LOUNGE_ANNOUNCEMENTS, id, 'title'),
      content: toRequiredString(data['content'], COLLECTIONS.LOUNGE_ANNOUNCEMENTS, id, 'content'),
      severity: toRequiredEnum(
        data['severity'],
        LOUNGE_ANNOUNCEMENT_SEVERITIES,
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'severity',
      ),
      contentLocale: toRequiredEnum(
        data['contentLocale'],
        LOUNGE_ANNOUNCEMENT_CONTENT_LOCALES,
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'contentLocale',
      ),
      isPublished: toRequiredBoolean(
        data['isPublished'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'isPublished',
      ),
      publishedAt: toRequiredLoungeIso(
        data['publishedAt'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'publishedAt',
      ),
      createdAt: toRequiredLoungeIso(
        data['createdAt'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'createdAt',
      ),
      updatedAt: toRequiredLoungeIso(
        data['updatedAt'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'updatedAt',
      ),
      ...(createdBy !== undefined ? { createdBy } : {}),
    };
  },
};

/**
 * Converter for deterministic `${uid}_${announcementId}` `lounge_announcement_reads` documents.
 */
export const loungeAnnouncementReadConverter: FirestoreDataConverter<LoungeAnnouncementReadDoc> = {
  toFirestore(doc: LoungeAnnouncementReadDoc): DocumentData {
    return {
      uid: doc.uid,
      announcementId: doc.announcementId,
      readAt: toRequiredFirestoreTimestamp(doc.readAt, 'readAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeAnnouncementReadDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS, id, 'uid'),
      announcementId: toRequiredString(
        data['announcementId'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS,
        id,
        'announcementId',
      ),
      readAt: toRequiredLoungeIso(
        data['readAt'],
        COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS,
        id,
        'readAt',
      ),
    };
  },
};
