/**
 * @fileoverview Validated Firestore data converters for `lounge_sessions`, `lounge_messages`, `lounge_rag_memories`, `lounge_gallery`, and `lounge_attachments`.
 */

import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type FirestoreDataConverter,
  type QueryDocumentSnapshot,
} from '@google-cloud/firestore';
import {
  COLLECTIONS,
  type LoungeAttachmentDoc,
  type LoungeEmotionState,
  type LoungeGalleryItemDoc,
  type LoungeMemoryCategory,
  type LoungeMessageDoc,
  type LoungeRagMemoryDoc,
  type LoungeSafetySignal,
  type LoungeSafetyState,
  type LoungeSenderRole,
  type LoungeSessionDoc,
  type LoungeTokenUsage,
} from '../../schema';
import {
  parseEmbeddingVector,
  toNonNegativeInteger,
  toNullableLoungeIso,
  toOptionalLoungeIso,
  toOptionalString,
  toPositiveInteger,
  toRequiredBoolean,
  toRequiredEnum,
  toRequiredFirestoreTimestamp,
  toRequiredLoungeIso,
  toRequiredNumber,
  toRequiredString,
  toValidatedString,
} from '../converter.helpers';

const LOUNGE_EMOTION_STATES: readonly LoungeEmotionState[] = [
  'NEUTRAL',
  'HAPPY',
  'TEASING',
  'SHY',
  'EXCITED',
  'THOUGHTFUL',
  'SURPRISED',
];
const LOUNGE_SENDER_ROLES: readonly LoungeSenderRole[] = ['USER', 'ASSISTANT', 'SYSTEM'];
const LOUNGE_MEMORY_CATEGORIES: readonly LoungeMemoryCategory[] = [
  'EPISODE',
  'PREFERENCE',
  'PROMISE',
  'NICKNAME',
];
const LOUNGE_SAFETY_SIGNALS: readonly LoungeSafetySignal[] = ['NONE', 'SOFT', 'CRISIS'];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseNullableSafetyTimestamp(
  value: unknown,
  docId: string,
  fieldName: string,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!(value instanceof Timestamp) && !(value instanceof Date) && typeof value !== 'string') {
    throw new Error(
      `Invalid datetime field "${fieldName}" in ${COLLECTIONS.LOUNGE_SESSIONS} doc "${docId}"`,
    );
  }
  return toNullableLoungeIso(value, COLLECTIONS.LOUNGE_SESSIONS, docId, fieldName);
}

/**
 * Converter for isolated `lounge_sessions` conversation threads.
 */
export const loungeSessionConverter: FirestoreDataConverter<LoungeSessionDoc> = {
  toFirestore(session: LoungeSessionDoc): DocumentData {
    const data: DocumentData = {
      uid: session.uid,
      title: session.title,
      messageCount: session.messageCount,
      currentEmotion: session.currentEmotion,
      publicXMemorySyncedAt: toRequiredFirestoreTimestamp(
        session.publicXMemorySyncedAt,
        'publicXMemorySyncedAt',
      ),
      lastMessagePreview: session.lastMessagePreview,
      createdAt: toRequiredFirestoreTimestamp(session.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(session.updatedAt, 'updatedAt'),
    };
    if (session.archivedAt !== undefined) {
      data['archivedAt'] = toRequiredFirestoreTimestamp(session.archivedAt, 'archivedAt');
    }
    if (session.safetyState !== undefined) {
      data['safetyState'] = {
        safetyState: session.safetyState.safetyState,
        calmTurnStreak: session.safetyState.calmTurnStreak,
        lastCrisisAt:
          session.safetyState.lastCrisisAt !== null
            ? toRequiredFirestoreTimestamp(
                session.safetyState.lastCrisisAt,
                'safetyState.lastCrisisAt',
              )
            : null,
        lastSupportCardShownAt:
          session.safetyState.lastSupportCardShownAt !== null
            ? toRequiredFirestoreTimestamp(
                session.safetyState.lastSupportCardShownAt,
                'safetyState.lastSupportCardShownAt',
              )
            : null,
        updatedAt:
          session.safetyState.updatedAt !== null
            ? toRequiredFirestoreTimestamp(session.safetyState.updatedAt, 'safetyState.updatedAt')
            : null,
      };
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeSessionDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const rawSafety = data['safetyState'];
    let safetyState: LoungeSafetyState | undefined;
    if (rawSafety !== undefined && rawSafety !== null) {
      if (!isPlainRecord(rawSafety)) {
        throw new Error(
          `Invalid non-object field "safetyState" in ${COLLECTIONS.LOUNGE_SESSIONS} doc "${id}"`,
        );
      }
      safetyState = {
        safetyState: toRequiredEnum(
          rawSafety['safetyState'],
          LOUNGE_SAFETY_SIGNALS,
          COLLECTIONS.LOUNGE_SESSIONS,
          id,
          'safetyState.safetyState',
        ),
        calmTurnStreak: toNonNegativeInteger(
          rawSafety['calmTurnStreak'],
          COLLECTIONS.LOUNGE_SESSIONS,
          id,
          'safetyState.calmTurnStreak',
        ),
        lastCrisisAt: parseNullableSafetyTimestamp(
          rawSafety['lastCrisisAt'],
          id,
          'safetyState.lastCrisisAt',
        ),
        lastSupportCardShownAt: parseNullableSafetyTimestamp(
          rawSafety['lastSupportCardShownAt'],
          id,
          'safetyState.lastSupportCardShownAt',
        ),
        updatedAt: parseNullableSafetyTimestamp(
          rawSafety['updatedAt'],
          id,
          'safetyState.updatedAt',
        ),
      };
    }
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_SESSIONS, id, 'uid'),
      title: toRequiredString(data['title'], COLLECTIONS.LOUNGE_SESSIONS, id, 'title'),
      messageCount: toRequiredNumber(data['messageCount'], COLLECTIONS.LOUNGE_SESSIONS, id, 'messageCount'),
      currentEmotion: toRequiredEnum(data['currentEmotion'], LOUNGE_EMOTION_STATES, COLLECTIONS.LOUNGE_SESSIONS, id, 'currentEmotion'),
      publicXMemorySyncedAt: toRequiredLoungeIso(
        data['publicXMemorySyncedAt'],
        COLLECTIONS.LOUNGE_SESSIONS,
        id,
        'publicXMemorySyncedAt',
      ),
      lastMessagePreview: toValidatedString(data['lastMessagePreview'], COLLECTIONS.LOUNGE_SESSIONS, id, 'lastMessagePreview'),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'createdAt'),
      updatedAt: toRequiredLoungeIso(data['updatedAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'updatedAt'),
      archivedAt: toOptionalLoungeIso(data['archivedAt'], COLLECTIONS.LOUNGE_SESSIONS, id, 'archivedAt'),
      ...(safetyState !== undefined ? { safetyState } : {}),
    };
  },
};

/**
 * Converter for isolated `lounge_messages` turn logs.
 */
export const loungeMessageConverter: FirestoreDataConverter<LoungeMessageDoc> = {
  toFirestore(message: LoungeMessageDoc): DocumentData {
    const data: DocumentData = {
      sessionId: message.sessionId,
      uid: message.uid,
      role: message.role,
      content: message.content,
      emotion: message.emotion,
      createdAt: toRequiredFirestoreTimestamp(message.createdAt, 'createdAt'),
    };
    if (message.attachmentId !== undefined) {
      data['attachmentId'] = message.attachmentId;
    }
    if (message.attachmentMimeType !== undefined) {
      data['attachmentMimeType'] = message.attachmentMimeType;
    }
    if (message.attachmentSummary !== undefined) {
      data['attachmentSummary'] = message.attachmentSummary;
    }
    if (message.imageAssetId !== undefined) {
      data['imageAssetId'] = message.imageAssetId;
    }
    if (message.imageUrl !== undefined) {
      data['imageUrl'] = message.imageUrl;
    }
    if (message.imageCaption !== undefined) {
      data['imageCaption'] = message.imageCaption;
    }
    if (message.tokenUsage !== undefined) {
      data['tokenUsage'] = message.tokenUsage;
    }
    if (message.thought !== undefined) {
      data['thought'] = message.thought;
    }
    if (message.deletedAt !== undefined) {
      data['deletedAt'] = toRequiredFirestoreTimestamp(message.deletedAt, 'deletedAt');
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeMessageDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const rawUsage = data['tokenUsage'];
    let tokenUsage: LoungeTokenUsage | undefined;
    if (rawUsage !== undefined && rawUsage !== null) {
      if (typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
        throw new Error(
          `Invalid non-object field "tokenUsage" in ${COLLECTIONS.LOUNGE_MESSAGES} doc "${id}"`,
        );
      }
      const u = rawUsage as Record<string, unknown>;
      tokenUsage = {
        promptTokens: toRequiredNumber(u['promptTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.promptTokens'),
        candidatesTokens: toRequiredNumber(u['candidatesTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.candidatesTokens'),
        totalTokens: toRequiredNumber(u['totalTokens'], COLLECTIONS.LOUNGE_MESSAGES, id, 'tokenUsage.totalTokens'),
      };
    }
    const attachmentId = toOptionalString(
      data['attachmentId'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentId',
    );
    const attachmentMimeType = toOptionalString(
      data['attachmentMimeType'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentMimeType',
    );
    const attachmentSummary = toOptionalString(
      data['attachmentSummary'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'attachmentSummary',
    );
    const imageCaption = toOptionalString(
      data['imageCaption'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'imageCaption',
    );
    const thought = toOptionalString(data['thought'], COLLECTIONS.LOUNGE_MESSAGES, id, 'thought');
    const deletedAt = toOptionalLoungeIso(
      data['deletedAt'],
      COLLECTIONS.LOUNGE_MESSAGES,
      id,
      'deletedAt',
    );
    return {
      id,
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_MESSAGES, id, 'sessionId'),
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_MESSAGES, id, 'uid'),
      role: toRequiredEnum(data['role'], LOUNGE_SENDER_ROLES, COLLECTIONS.LOUNGE_MESSAGES, id, 'role'),
      content: toValidatedString(data['content'], COLLECTIONS.LOUNGE_MESSAGES, id, 'content'),
      emotion: toRequiredEnum(data['emotion'], LOUNGE_EMOTION_STATES, COLLECTIONS.LOUNGE_MESSAGES, id, 'emotion'),
      ...(attachmentId !== undefined ? { attachmentId } : {}),
      ...(attachmentMimeType !== undefined ? { attachmentMimeType } : {}),
      ...(attachmentSummary !== undefined ? { attachmentSummary } : {}),
      imageAssetId: toOptionalString(data['imageAssetId'], COLLECTIONS.LOUNGE_MESSAGES, id, 'imageAssetId'),
      imageUrl: toOptionalString(data['imageUrl'], COLLECTIONS.LOUNGE_MESSAGES, id, 'imageUrl'),
      ...(imageCaption !== undefined ? { imageCaption } : {}),
      tokenUsage,
      ...(thought !== undefined ? { thought } : {}),
      ...(deletedAt !== undefined ? { deletedAt } : {}),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_MESSAGES, id, 'createdAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_rag_memories` private episodic memory records.
 */
export const loungeRagMemoryConverter: FirestoreDataConverter<LoungeRagMemoryDoc> = {
  toFirestore(memory: LoungeRagMemoryDoc): DocumentData {
    const data: DocumentData = {
      uid: memory.uid,
      sessionId: memory.sessionId,
      category: memory.category,
      summary: memory.summary,
      embedding:
        memory.embedding.length > 0 ? FieldValue.vector(memory.embedding) : [],
      createdAt: toRequiredFirestoreTimestamp(memory.createdAt, 'createdAt'),
      updatedAt: toRequiredFirestoreTimestamp(memory.updatedAt, 'updatedAt'),
    };
    if (memory.sourceMessageId !== undefined) {
      data['sourceMessageId'] = memory.sourceMessageId;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeRagMemoryDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    const sourceMessageId = toOptionalString(
      data['sourceMessageId'],
      COLLECTIONS.LOUNGE_RAG_MEMORIES,
      id,
      'sourceMessageId',
    );
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'uid'),
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'sessionId'),
      ...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
      category: toRequiredEnum(data['category'], LOUNGE_MEMORY_CATEGORIES, COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'category'),
      summary: toRequiredString(data['summary'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'summary'),
      embedding: parseEmbeddingVector(data['embedding'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'createdAt'),
      updatedAt: toRequiredLoungeIso(data['updatedAt'], COLLECTIONS.LOUNGE_RAG_MEMORIES, id, 'updatedAt'),
    };
  },
};

/**
 * Converter for isolated `lounge_gallery` user illustration unlock records.
 */
export const loungeGalleryConverter: FirestoreDataConverter<LoungeGalleryItemDoc> = {
  toFirestore(item: LoungeGalleryItemDoc): DocumentData {
    const data: DocumentData = {
      uid: item.uid,
      assetId: item.assetId,
      imageUrl: item.imageUrl,
      unlocked: item.unlocked,
    };
    if (item.unlockedAt !== undefined) {
      data['unlockedAt'] = toRequiredFirestoreTimestamp(item.unlockedAt, 'unlockedAt');
    }
    if (item.sourceSessionId !== undefined) {
      data['sourceSessionId'] = item.sourceSessionId;
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeGalleryItemDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_GALLERY, id, 'uid'),
      assetId: toRequiredString(data['assetId'], COLLECTIONS.LOUNGE_GALLERY, id, 'assetId'),
      imageUrl: toValidatedString(data['imageUrl'], COLLECTIONS.LOUNGE_GALLERY, id, 'imageUrl'),
      unlocked: toRequiredBoolean(data['unlocked'], COLLECTIONS.LOUNGE_GALLERY, id, 'unlocked'),
      unlockedAt: toOptionalLoungeIso(data['unlockedAt'], COLLECTIONS.LOUNGE_GALLERY, id, 'unlockedAt'),
      sourceSessionId: toOptionalString(data['sourceSessionId'], COLLECTIONS.LOUNGE_GALLERY, id, 'sourceSessionId'),
    };
  },
};

const LOUNGE_ATTACHMENT_STORED_MIMES = ['image/webp'] as const;

/**
 * Converter for isolated `lounge_attachments` user-uploaded WebP thumbnail ownership records.
 */
export const loungeAttachmentConverter: FirestoreDataConverter<LoungeAttachmentDoc> = {
  toFirestore(attachment: LoungeAttachmentDoc): DocumentData {
    return {
      uid: attachment.uid,
      sessionId: attachment.sessionId,
      messageId: attachment.messageId,
      gcsPath: attachment.gcsPath,
      mimeType: attachment.mimeType,
      width: attachment.width,
      height: attachment.height,
      byteSize: attachment.byteSize,
      createdAt: toRequiredFirestoreTimestamp(attachment.createdAt, 'createdAt'),
      expireAt: toRequiredFirestoreTimestamp(attachment.expireAt, 'expireAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): LoungeAttachmentDoc {
    const data = snapshot.data();
    const id = snapshot.id;
    return {
      id,
      uid: toRequiredString(data['uid'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'uid'),
      sessionId: toRequiredString(data['sessionId'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'sessionId'),
      messageId: toRequiredString(data['messageId'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'messageId'),
      gcsPath: toRequiredString(data['gcsPath'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'gcsPath'),
      mimeType: toRequiredEnum(
        data['mimeType'],
        LOUNGE_ATTACHMENT_STORED_MIMES,
        COLLECTIONS.LOUNGE_ATTACHMENTS,
        id,
        'mimeType',
      ),
      width: toPositiveInteger(data['width'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'width'),
      height: toPositiveInteger(data['height'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'height'),
      byteSize: toPositiveInteger(data['byteSize'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'byteSize'),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'createdAt'),
      expireAt: toRequiredLoungeIso(data['expireAt'], COLLECTIONS.LOUNGE_ATTACHMENTS, id, 'expireAt'),
    };
  },
};
