/**
 * @fileoverview Validated Firestore data converters for `lounge_announcements` and `lounge_announcement_reads`.
 */

import type { DocumentData, FirestoreDataConverter, QueryDocumentSnapshot } from '@google-cloud/firestore';
import {
  DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE,
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_SEVERITIES,
  LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES,
  LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  LOUNGE_SUPPORTED_LANGUAGES,
  type LoungeAnnouncementSourceLocale,
  type LoungeAnnouncementTranslations,
  type LoungeLanguage,
} from '@rebecca/types';
import {
  COLLECTIONS,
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

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(LOUNGE_SUPPORTED_LANGUAGES);

function parseTranslations(
  raw: unknown,
  sourceLocale: LoungeAnnouncementSourceLocale,
  docId: string,
): LoungeAnnouncementTranslations {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(
      `Invalid or missing "translations" object in ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
    );
  }
  const parsed: LoungeAnnouncementTranslations = {};
  for (const [localeKey, entryValue] of Object.entries(raw as Record<string, unknown>)) {
    if (!SUPPORTED_LANGUAGE_SET.has(localeKey)) {
      throw new Error(
        `Unsupported locale "${localeKey}" in "translations" of ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
      );
    }
    if (typeof entryValue !== 'object' || entryValue === null || Array.isArray(entryValue)) {
      throw new Error(
        `Invalid translation entry for "${localeKey}" in ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
      );
    }
    const entry = entryValue as Record<string, unknown>;
    const title = entry['title'];
    const content = entry['content'];
    if (
      typeof title !== 'string' ||
      title.trim().length < 1 ||
      title.length > LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH
    ) {
      throw new Error(
        `Invalid "title" for locale "${localeKey}" in ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
      );
    }
    if (
      typeof content !== 'string' ||
      content.trim().length < 1 ||
      content.length > LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH
    ) {
      throw new Error(
        `Invalid "content" for locale "${localeKey}" in ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
      );
    }
    parsed[localeKey as LoungeLanguage] = { title, content };
  }
  if (parsed[sourceLocale] === undefined) {
    throw new Error(
      `Missing sourceLocale "${sourceLocale}" entry in "translations" of ${COLLECTIONS.LOUNGE_ANNOUNCEMENTS} doc "${docId}"`,
    );
  }
  return parsed;
}

/**
 * Builds the deterministic Firestore document ID for a user announcement read receipt.
 */
export function buildLoungeAnnouncementReadDocId(uid: string, announcementId: string): string {
  return `${uid}_${announcementId}`;
}

/**
 * Converter for admin-authored multi-language in-app `lounge_announcements` documents.
 */
export const loungeAnnouncementConverter: FirestoreDataConverter<LoungeAnnouncementDoc> = {
  toFirestore(doc: LoungeAnnouncementDoc): DocumentData {
    const validatedTranslations = parseTranslations(doc.translations, doc.sourceLocale, doc.id);
    const data: DocumentData = {
      sourceLocale: doc.sourceLocale,
      translations: validatedTranslations,
      severity: doc.severity,
      targetAudience: doc.targetAudience,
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
    const sourceLocale = toRequiredEnum(
      data['sourceLocale'],
      LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES,
      COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
      id,
      'sourceLocale',
    );
    const translations = parseTranslations(data['translations'], sourceLocale, id);
    const createdBy = toOptionalString(
      data['createdBy'],
      COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
      id,
      'createdBy',
    );
    return {
      id,
      sourceLocale,
      translations,
      severity: toRequiredEnum(
        data['severity'],
        LOUNGE_ANNOUNCEMENT_SEVERITIES,
        COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
        id,
        'severity',
      ),
      targetAudience:
        data['targetAudience'] === undefined
          ? DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE
          : toRequiredEnum(
              data['targetAudience'],
              LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES,
              COLLECTIONS.LOUNGE_ANNOUNCEMENTS,
              id,
              'targetAudience',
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
