import crypto from 'node:crypto';
import { FieldValue, type Firestore, type Transaction } from '@google-cloud/firestore';
import {
  COLLECTIONS,
  assertLoungeRecordOwnedByUid,
  createUserScopedLoungeSessionDb,
  type DbCollections,
} from '@rebecca/db';
import {
  AssetStatus,
  LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN,
  LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
  toPublicLoungeMessage,
  toPublicLoungeSession,
  type ConversationLogEntry,
  type LoungeEmotionState,
  type LoungeMemoryCategory,
  type LoungeMessage,
  type LoungeMessageDoc,
  type LoungeMessageListResponseDto,
  type LoungePaginationQueryDto,
  type LoungeRagMemory,
  type LoungeRagMemoryDoc,
  type LoungeSafetySignal,
  type LoungeSession,
  type LoungeSessionDoc,
  type LoungeTokenUsage,
} from '@rebecca/types';
import {
  transitionLoungeSafetyState,
  type LoungeSafetyTransitionResult,
} from '../domain/loungeSafetyState.engine';
import {
  LoungeAuthError,
  LoungeForbiddenError,
  LoungeNotFoundError,
  LoungeValidationError,
  normalizePaginationLimit,
  normalizePaginationQuery,
} from '../../../utils/errors';
import { deleteQueryInBatches } from '../../../utils/firestoreBatch';

const MAX_EPISODIC_BUFFER_ENTRIES = 40;
const MAX_LOUNGE_RAG_MEMORIES = 100;
const LEGACY_RAG_MATCH_WINDOW_MS = 60_000;

/**
 * Target message snapshot and pre-queried RAG memory IDs prepared prior to fail-closed GCS deletion.
 */
export interface MessageDeletionPreRead {
  readonly message: LoungeMessageDoc;
  readonly ragMemoryIds: readonly string[];
}

/**
 * Input required to commit a content-free message tombstone and scrub related records atomically.
 */
export interface CommitMessageDeletionInput {
  readonly uid: string;
  readonly messageId: string;
  readonly nowIso: string;
  readonly attachmentId?: string;
  readonly ragMemoryIds: readonly string[];
}

/**
 * Scrubs episodic buffer entries linked to a deleted `USER` message (by deterministic
 * `sourceMessageId` or legacy timestamp/content fallback) and strips internal `thought`
 * from the paired `model` turn while keeping spoken continuity intact.
 */
export function scrubEpisodicBufferForDeletedMessage(
  buffer: readonly ConversationLogEntry[],
  params: {
    readonly messageId: string;
    readonly userCreatedAt: string;
    readonly userContent: string;
    readonly attachmentSummary?: string;
  },
): { readonly entries: ConversationLogEntry[]; readonly changed: boolean } {
  if (buffer.length === 0) {
    return { entries: [], changed: false };
  }
  const userCreatedMs = Date.parse(params.userCreatedAt);
  const legacyTimestamps = Number.isFinite(userCreatedMs)
    ? new Set([params.userCreatedAt, new Date(userCreatedMs + 1).toISOString()])
    : new Set([params.userCreatedAt]);
  const summaryPart = params.attachmentSummary?.trim()
    ? `[Attachment: ${params.attachmentSummary.trim()}]`
    : '';
  const expectedRagUserText = [params.userContent, summaryPart].filter(Boolean).join(' ');

  let changed = false;
  const next: ConversationLogEntry[] = [];
  for (const entry of buffer) {
    const matchesSourceId = entry.sourceMessageId === params.messageId;
    const isLegacyMatch =
      entry.sourceMessageId === undefined &&
      entry.timestamp !== undefined &&
      legacyTimestamps.has(entry.timestamp);

    if (entry.role === 'user') {
      if (matchesSourceId || (isLegacyMatch && entry.content === expectedRagUserText)) {
        changed = true;
        continue;
      }
      next.push(entry);
      continue;
    }

    if (matchesSourceId || isLegacyMatch) {
      if (entry.thought !== undefined || entry.sourceMessageId !== undefined) {
        const sanitizedModelEntry: ConversationLogEntry = {
          role: 'model',
          content: entry.content,
          ...(entry.displayedIllustrationCaption !== undefined
            ? { displayedIllustrationCaption: entry.displayedIllustrationCaption }
            : {}),
          ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        };
        next.push(sanitizedModelEntry);
        changed = true;
        continue;
      }
    }
    next.push(entry);
  }
  return { entries: next, changed };
}

/** Computes normalized cosine similarity in `[-1, 1]` between equal-length vectors. */
export function computeCosineSimilarity(
  a: ReadonlyArray<number>,
  b: ReadonlyArray<number>,
): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA <= 0 || normB <= 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Input required to append a user/assistant message turn atomically to `lounge_messages`.
 */
export interface AppendLoungeMessagePairInput {
  readonly uid: string;
  readonly sessionId: string;
  /** Optional pre-generated message ID so attached thumbnails can link back deterministically. */
  readonly userMessageId?: string;
  readonly userContent: string;
  readonly userEmotion: LoungeEmotionState;
  readonly userAttachmentId?: string;
  readonly userAttachmentMimeType?: string;
  readonly userAttachmentSummary?: string;
  readonly assistantContent: string;
  readonly assistantThought?: string;
  readonly assistantEmotion: LoungeEmotionState;
  readonly assistantTokenUsage: LoungeTokenUsage;
  /** Single-pass psychological safety signal emitted alongside the assistant reply. */
  readonly safetySignal: LoungeSafetySignal;
  readonly imageAssetId?: string;
  readonly imageUrl?: string;
  readonly publicXMemorySyncedAt?: string;
}

/**
 * Result returned after persisting a bidirectional Lounge chat turn.
 */
export interface AppendLoungeMessagePairResult {
  readonly session: LoungeSession;
  readonly userMessage: LoungeMessage;
  readonly assistantMessage: LoungeMessage;
  readonly safetyTransition: LoungeSafetyTransitionResult;
}

/**
 * Persistence contract for the single-session-per-user Private Lounge conversation store
 * (`lounge_sessions`, `lounge_messages`, and vectorized `lounge_rag_memories`).
 */
export interface ILoungeSessionRepository {
  /** Retrieves the caller's existing singleton session document (including server-only `safetyState`), or `null` if none exists yet. */
  findSessionByUid(uid: string): Promise<LoungeSessionDoc | null>;
  /** Retrieves or atomically creates the single persistent session document owned 1:1 by `uid`. */
  getOrCreateSingletonSession(uid: string, publicXMemorySyncedAt: string): Promise<LoungeSessionDoc>;
  /**
   * Lists paginated public messages ordered chronologically (`[oldest..newest]`) per page.
   *
   * @throws LoungeValidationError When an explicit `cursor` does not exist or belongs to another user (`400`).
   */
  listMessages(
    uid: string,
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeMessageListResponseDto>;
  /** Queries the latest internal message documents returned oldest-to-newest for LLM continuity. */
  listRecentMessages(uid: string, limit?: number): Promise<LoungeMessageDoc[]>;
  /**
   * Executes cosine vector search over isolated `lounge_rag_memories` owned by `uid`.
   *
   * @throws Error When production vector search fails unexpectedly.
   */
  searchPrivateRagMemoriesByVector(
    uid: string,
    queryEmbedding: readonly number[],
    limit?: number,
  ): Promise<LoungeRagMemory[]>;
  /**
   * Atomically appends user and assistant turns while verifying `lounge_users/{uid}` remains `ACTIVE`.
   *
   * @throws LoungeAuthError When the owning user record is missing or no longer `ACTIVE` (`403`).
   */
  appendMessagePair(input: AppendLoungeMessagePairInput): Promise<AppendLoungeMessagePairResult>;
  /** Stores turn vector embedding, prunes overflow memories, and appends Dreaming episodic entries. */
  indexPrivateTurnMemory(input: {
    readonly uid: string;
    readonly sessionId: string;
    readonly sourceMessageId?: string;
    readonly category: LoungeMemoryCategory;
    readonly summary: string;
    readonly embedding: readonly number[];
    readonly episodicEntries: ReadonlyArray<ConversationLogEntry>;
  }): Promise<void>;
  /**
   * Pre-reads a message document owned by `uid` together with matching `lounge_rag_memories` IDs
   * for fail-closed deletion orchestration. Returns `null` when missing or owned by another user.
   */
  getMessageForDelete(uid: string, messageId: string): Promise<MessageDeletionPreRead | null>;
  /**
   * Atomically replaces an owned `USER` message with a content-free tombstone, removes its
   * `lounge_attachments` metadata and matched `lounge_rag_memories` docs, and scrubs `episodicBuffer`.
   *
   * @throws LoungeAuthError When account is no longer `ACTIVE` (`403`).
   * @throws LoungeNotFoundError When message is missing or owned by another user (`404`).
   * @throws LoungeForbiddenError When target message role is not `USER` (`403`).
   */
  commitMessageDeletion(input: CommitMessageDeletionInput): Promise<LoungeMessage>;
  /** Permanently deletes session metadata, messages, and RAG memories owned by `uid`. */
  deleteAllUserSessionData(uid: string): Promise<void>;
}

/**
 * Firestore repository operating strictly against `lounge_sessions`,
 * `lounge_messages`, and `lounge_rag_memories`.
 */
export class LoungeSessionRepository implements ILoungeSessionRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly collections: Pick<
      DbCollections,
      | 'loungeUsers'
      | 'loungeSessions'
      | 'loungeMessages'
      | 'loungeRagMemories'
      | 'loungeAttachments'
      | 'images'
    >,
    private readonly isEmulator: boolean = false,
  ) {}

  /** Retrieves the caller's existing singleton session document, or `null` when not yet initialized. */
  public async findSessionByUid(uid: string): Promise<LoungeSessionDoc | null> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_SESSIONS);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);
    const snap = await scoped.sessionDoc().get();
    const existing = snap.data();
    return snap.exists && existing ? scoped.assertOwned(existing, COLLECTIONS.LOUNGE_SESSIONS) : null;
  }

  /** Fetches or provisions the single persistent conversation session owned 1:1 by `uid`. */
  public async getOrCreateSingletonSession(
    uid: string,
    publicXMemorySyncedAt: string,
  ): Promise<LoungeSessionDoc> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_SESSIONS);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);
    const sessionRef = scoped.sessionDoc();

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(sessionRef);
      const existing = snap.data();
      if (snap.exists && existing) {
        return scoped.assertOwned(existing, COLLECTIONS.LOUNGE_SESSIONS);
      }
      const nowIso = new Date().toISOString();
      const created: LoungeSessionDoc = {
        id: uid,
        uid,
        title: 'Private Lounge',
        messageCount: 0,
        currentEmotion: 'NEUTRAL',
        publicXMemorySyncedAt,
        lastMessagePreview: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(sessionRef, created);
      return created;
    });
  }

  /**
   * Lists paginated public messages ordered chronologically (`[oldest..newest]`) per page
   * with server-only internal thoughts stripped.
   *
   * @throws LoungeValidationError When an explicit `cursor` does not exist or belongs to another user (`400`).
   */
  public async listMessages(
    uid: string,
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeMessageListResponseDto> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_MESSAGES);
    const safeQuery = normalizePaginationQuery(query);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);

    let cursorSnap:
      | Awaited<ReturnType<ReturnType<DbCollections['loungeMessages']['doc']>['get']>>
      | undefined;
    if (safeQuery.cursor) {
      cursorSnap = await this.collections.loungeMessages.doc(safeQuery.cursor).get();
      if (!cursorSnap.exists || cursorSnap.data()?.uid !== uid) {
        throw new LoungeValidationError('Invalid message pagination cursor');
      }
    }

    const countSnap = await scoped.messagesQuery().count().get();
    const totalItems = countSnap.data().count;
    const totalPages = Math.max(1, Math.ceil(totalItems / safeQuery.limit));

    if (totalItems === 0) {
      return {
        data: [],
        meta: {
          totalItems: 0,
          totalPages: 1,
          currentPage: 1,
          limit: safeQuery.limit,
          nextCursor: null,
          hasMore: false,
        },
      };
    }

    let descQuery = scoped
      .messagesQuery()
      .orderBy('createdAt', 'desc')
      .orderBy('__name__', 'desc');

    if (cursorSnap) {
      descQuery = descQuery.startAfter(cursorSnap);
    } else if (safeQuery.page > 1) {
      const offsetCount = (safeQuery.page - 1) * safeQuery.limit;
      descQuery = descQuery.offset(offsetCount);
    }

    const snap = await descQuery.limit(safeQuery.limit + 1).get();
    const hasMore = snap.docs.length > safeQuery.limit;
    const pageDocs = snap.docs
      .slice(0, safeQuery.limit)
      .map((d) => toPublicLoungeMessage(scoped.assertOwned(d.data(), COLLECTIONS.LOUNGE_MESSAGES)));

    // Flip newest-first Firestore slice into chronological order `[oldest..newest]`
    const chronological = [...pageDocs].reverse();
    const nextCursor =
      hasMore && chronological.length > 0 ? chronological[0].id : null;

    return {
      data: chronological,
      meta: {
        totalItems,
        totalPages,
        currentPage: Math.min(safeQuery.page, totalPages),
        limit: safeQuery.limit,
        nextCursor,
        hasMore,
      },
    };
  }

  /** Queries the latest `limit` internal message docs (`createdAt DESC`) returned oldest-to-newest for LLM context. */
  public async listRecentMessages(uid: string, limit?: number): Promise<LoungeMessageDoc[]> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_MESSAGES);
    const safeLimit = normalizePaginationLimit(limit);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);
    const snap = await scoped
      .messagesQuery()
      .orderBy('createdAt', 'desc')
      .limit(safeLimit)
      .get();

    return snap.docs
      .map((d) => scoped.assertOwned(d.data(), COLLECTIONS.LOUNGE_MESSAGES))
      .reverse();
  }

  /**
   * Executes cosine vector search over isolated `lounge_rag_memories` owned by `uid`.
   *
   * @throws Error When vector search fails outside local Firestore Emulator mode.
   */
  public async searchPrivateRagMemoriesByVector(
    uid: string,
    queryEmbedding: readonly number[],
    limit?: number,
  ): Promise<LoungeRagMemory[]> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_RAG_MEMORIES);
    const safeLimit = Math.min(normalizePaginationLimit(limit), 10);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);

    if (queryEmbedding.length === 0) {
      const snap = await scoped
        .ragMemoriesQuery()
        .orderBy('updatedAt', 'desc')
        .limit(safeLimit)
        .get();
      return snap.docs.map((d) => scoped.assertOwned(d.data(), COLLECTIONS.LOUNGE_RAG_MEMORIES));
    }

    try {
      const snap = await scoped
        .ragMemoriesQuery()
        .findNearest({
          vectorField: 'embedding',
          queryVector: FieldValue.vector([...queryEmbedding]),
          limit: safeLimit,
          distanceMeasure: 'COSINE',
        })
        .get();

      const results = snap.docs.map((d) =>
        scoped.assertOwned(d.data(), COLLECTIONS.LOUNGE_RAG_MEMORIES),
      );
      if (results.length > 0 || !this.isEmulator) {
        return results;
      }
    } catch (err) {
      if (!this.isEmulator) {
        throw new Error(`Private RAG vector query failed for "${uid}"`, { cause: err });
      }
    }

    // Deterministic cosine ranking fallback for Firestore Emulator environments
    const candidateSnap = await scoped.ragMemoriesQuery().limit(100).get();
    return candidateSnap.docs
      .map((d) => scoped.assertOwned(d.data(), COLLECTIONS.LOUNGE_RAG_MEMORIES))
      .map((mem) => ({
        mem,
        score: computeCosineSimilarity(queryEmbedding, mem.embedding),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, safeLimit)
      .map((entry) => entry.mem);
  }

  /**
   * Appends user and assistant message documents atomically while verifying `lounge_users/{uid}`
   * remains `ACTIVE` inside the transaction so concurrent account deletion aborts cleanly.
   *
   * @throws LoungeAuthError When `lounge_users/{uid}` is missing or not `ACTIVE` (`403`).
   */
  public async appendMessagePair(
    input: AppendLoungeMessagePairInput,
  ): Promise<AppendLoungeMessagePairResult> {
    assertLoungeRecordOwnedByUid({ uid: input.uid }, input.uid, COLLECTIONS.LOUNGE_MESSAGES);
    const scoped = createUserScopedLoungeSessionDb(this.collections, input.uid);
    const sessionRef = scoped.sessionDoc();

    const nowMs = Date.now();
    const userCreatedAt = new Date(nowMs).toISOString();
    const assistantCreatedAt = new Date(nowMs + 1).toISOString();

    const trimmedUserSummary = input.userAttachmentSummary?.trim();
    const userMessage: LoungeMessageDoc = {
      id: input.userMessageId ?? `msg_${nowMs}_u_${crypto.randomUUID().slice(0, 8)}`,
      sessionId: input.sessionId,
      uid: input.uid,
      role: 'USER',
      content: input.userContent,
      emotion: input.userEmotion,
      ...(input.userAttachmentId ? { attachmentId: input.userAttachmentId } : {}),
      ...(input.userAttachmentMimeType
        ? { attachmentMimeType: input.userAttachmentMimeType }
        : {}),
      ...(trimmedUserSummary ? { attachmentSummary: trimmedUserSummary } : {}),
      createdAt: userCreatedAt,
    };

    const trimmedThought = input.assistantThought?.trim();
    const assistantMessageId = `msg_${nowMs + 1}_a_${crypto.randomUUID().slice(0, 8)}`;

    const { session, assistantMessage, safetyTransition } = await this.firestore.runTransaction(
      async (tx: Transaction) => {
        const [userSnap, snap, imageSnap] = await Promise.all([
          tx.get(scoped.userDoc()),
          tx.get(sessionRef),
          input.imageAssetId
            ? tx.get(this.collections.images.doc(input.imageAssetId))
            : Promise.resolve(null),
        ]);
        const userDoc = userSnap.data();
        if (!userSnap.exists || !userDoc || userDoc.status !== 'ACTIVE') {
          throw new LoungeAuthError(403, 'Private Lounge account is not active');
        }

        const isAssetReady = Boolean(
          input.imageAssetId &&
            imageSnap?.exists &&
            imageSnap.data()?.status === AssetStatus.SUCCESS,
        );
        const rawImageCaption = imageSnap?.data()?.caption;
        const trimmedImageCaption =
          typeof rawImageCaption === 'string' ? rawImageCaption.trim() : '';

        const committedAssistantMessage: LoungeMessageDoc = {
          id: assistantMessageId,
          sessionId: input.sessionId,
          uid: input.uid,
          role: 'ASSISTANT',
          content: input.assistantContent,
          ...(trimmedThought ? { thought: trimmedThought } : {}),
          emotion: input.assistantEmotion,
          ...(isAssetReady && input.imageAssetId ? { imageAssetId: input.imageAssetId } : {}),
          ...(isAssetReady && input.imageUrl ? { imageUrl: input.imageUrl } : {}),
          ...(isAssetReady && trimmedImageCaption ? { imageCaption: trimmedImageCaption } : {}),
          tokenUsage: input.assistantTokenUsage,
          createdAt: assistantCreatedAt,
        };

        const existing = snap.data();
        const baseSession: LoungeSessionDoc =
          snap.exists && existing
            ? scoped.assertOwned(existing, COLLECTIONS.LOUNGE_SESSIONS)
            : {
                id: input.uid,
                uid: input.uid,
                title: 'Private Lounge',
                messageCount: 0,
                currentEmotion: 'NEUTRAL',
                publicXMemorySyncedAt: input.publicXMemorySyncedAt ?? userCreatedAt,
                lastMessagePreview: '',
                createdAt: userCreatedAt,
                updatedAt: userCreatedAt,
              };

        const transition = transitionLoungeSafetyState(
          baseSession.safetyState,
          input.safetySignal,
          assistantCreatedAt,
        );

        const nextSession: LoungeSessionDoc = {
          ...baseSession,
          messageCount: baseSession.messageCount + 2,
          currentEmotion: input.assistantEmotion,
          lastMessagePreview: input.assistantContent.slice(0, 120),
          ...(input.publicXMemorySyncedAt
            ? { publicXMemorySyncedAt: input.publicXMemorySyncedAt }
            : {}),
          safetyState: transition.nextState,
          updatedAt: assistantCreatedAt,
        };

        tx.set(sessionRef, nextSession);
        tx.set(this.collections.loungeMessages.doc(userMessage.id), userMessage);
        tx.set(
          this.collections.loungeMessages.doc(committedAssistantMessage.id),
          committedAssistantMessage,
        );
        return {
          session: nextSession,
          assistantMessage: committedAssistantMessage,
          safetyTransition: transition,
        };
      },
    );

    return {
      session: toPublicLoungeSession(session),
      userMessage: toPublicLoungeMessage(userMessage),
      assistantMessage: toPublicLoungeMessage(assistantMessage),
      safetyTransition,
    };
  }

  /**
   * Atomically verifies the source message is still undeleted before persisting both the turn RAG
   * memory doc in `lounge_rag_memories` and episodic entries in `lounge_users.episodicBuffer`,
   * eliminating TOCTOU races with concurrent message deletion.
   */
  public async indexPrivateTurnMemory(input: {
    readonly uid: string;
    readonly sessionId: string;
    readonly sourceMessageId?: string;
    readonly category: LoungeMemoryCategory;
    readonly summary: string;
    readonly embedding: readonly number[];
    readonly episodicEntries: ReadonlyArray<ConversationLogEntry>;
  }): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid: input.uid }, input.uid, COLLECTIONS.LOUNGE_RAG_MEMORIES);
    const nowIso = new Date().toISOString();
    const scoped = createUserScopedLoungeSessionDb(this.collections, input.uid);
    const shouldWriteRag = input.embedding.length > 0 && input.summary.trim().length > 0;
    const shouldWriteEpisodic = input.episodicEntries.length > 0;
    if (!shouldWriteRag && !shouldWriteEpisodic) {
      return;
    }

    const userRef = this.collections.loungeUsers.doc(input.uid);
    const sourceMsgRef = input.sourceMessageId
      ? this.collections.loungeMessages.doc(input.sourceMessageId)
      : null;
    const ragDoc: LoungeRagMemoryDoc | null = shouldWriteRag
      ? {
          id: `mem_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
          uid: input.uid,
          sessionId: input.sessionId,
          ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
          category: input.category,
          summary: input.summary.trim(),
          embedding: [...input.embedding],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : null;

    const wroteRag = await this.firestore.runTransaction(async (tx: Transaction) => {
      const [userSnap, sourceSnap] = await Promise.all([
        shouldWriteEpisodic ? tx.get(userRef) : Promise.resolve(null),
        sourceMsgRef ? tx.get(sourceMsgRef) : Promise.resolve(null),
      ]);

      if (sourceMsgRef) {
        const sourceData = sourceSnap?.data();
        if (
          !sourceSnap?.exists ||
          !sourceData ||
          sourceData.uid !== input.uid ||
          sourceData.deletedAt !== undefined
        ) {
          return false;
        }
      }

      if (ragDoc) {
        tx.set(this.collections.loungeRagMemories.doc(ragDoc.id), ragDoc);
      }

      if (shouldWriteEpisodic && userSnap?.exists) {
        const existing = userSnap.data();
        if (existing && existing.status !== 'DELETING') {
          const taggedEntries = input.sourceMessageId
            ? input.episodicEntries.map((entry) => ({
                ...entry,
                sourceMessageId: input.sourceMessageId,
              }))
            : input.episodicEntries;
          const combined = [...(existing.episodicBuffer ?? []), ...taggedEntries].slice(
            -MAX_EPISODIC_BUFFER_ENTRIES,
          );
          tx.set(userRef, {
            ...existing,
            episodicBuffer: combined,
            updatedAt: nowIso,
          });
        }
      }
      return Boolean(ragDoc);
    });

    if (wroteRag) {
      const overflowSnap = await scoped
        .ragMemoriesQuery()
        .orderBy('updatedAt', 'desc')
        .limit(MAX_LOUNGE_RAG_MEMORIES + 20)
        .get();
      if (overflowSnap.docs.length > MAX_LOUNGE_RAG_MEMORIES) {
        const pruneBatch = this.firestore.batch();
        for (const staleDoc of overflowSnap.docs.slice(MAX_LOUNGE_RAG_MEMORIES)) {
          pruneBatch.delete(staleDoc.ref);
        }
        await pruneBatch.commit();
      }
    }
  }

  /**
   * Pre-reads a target message owned by `uid` and resolves matching `lounge_rag_memories` IDs
   * (deterministic `sourceMessageId` lookup with best-effort legacy fallback for unindexed docs).
   */
  public async getMessageForDelete(
    uid: string,
    messageId: string,
  ): Promise<MessageDeletionPreRead | null> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_MESSAGES);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);
    const msgSnap = await this.collections.loungeMessages.doc(messageId).get();
    const msg = msgSnap.data();
    if (!msgSnap.exists || !msg || msg.uid !== uid) {
      return null;
    }
    if (msg.role !== 'USER' || msg.deletedAt !== undefined) {
      return {
        message: scoped.assertOwned(msg, COLLECTIONS.LOUNGE_MESSAGES),
        ragMemoryIds: [],
      };
    }

    const matchedRagIds = new Set<string>();
    const deterministicSnap = await scoped
      .ragMemoriesQuery()
      .where('sourceMessageId', '==', messageId)
      .get();
    for (const docSnap of deterministicSnap.docs) {
      matchedRagIds.add(docSnap.id);
    }

    if (matchedRagIds.size === 0) {
      const msgCreatedMs = Date.parse(msg.createdAt);
      const summaryAttachmentPart = msg.attachmentSummary?.trim()
        ? `[Attachment: ${msg.attachmentSummary.trim()}]`
        : '';
      const ragUserText = [msg.content, summaryAttachmentPart].filter(Boolean).join(' ');
      const expectedPrefix = `User: ${ragUserText.slice(0, 380)}\nAssistant:`;
      const legacyCandidatesSnap = await scoped
        .ragMemoriesQuery()
        .orderBy('updatedAt', 'desc')
        .limit(MAX_LOUNGE_RAG_MEMORIES)
        .get();
      for (const docSnap of legacyCandidatesSnap.docs) {
        const mem = docSnap.data();
        if (mem.sourceMessageId !== undefined) {
          continue;
        }
        const memCreatedMs = Date.parse(mem.createdAt);
        const withinWindow =
          Number.isFinite(msgCreatedMs) &&
          Number.isFinite(memCreatedMs) &&
          Math.abs(memCreatedMs - msgCreatedMs) <= LEGACY_RAG_MATCH_WINDOW_MS;
        if (withinWindow && mem.summary.startsWith(expectedPrefix)) {
          matchedRagIds.add(docSnap.id);
        }
      }
    }

    return {
      message: scoped.assertOwned(msg, COLLECTIONS.LOUNGE_MESSAGES),
      ragMemoryIds: Array.from(matchedRagIds),
    };
  }

  /**
   * Executes a single Firestore transaction that re-verifies account status and message ownership,
   * overwrites the message with a content-free tombstone via `tx.set` (physically removing attachment
   * fields), deletes `lounge_attachments/{attachmentId}` and matched `lounge_rag_memories`, and scrubs
   * matching entries from `lounge_users.episodicBuffer`.
   */
  public async commitMessageDeletion(
    input: CommitMessageDeletionInput,
  ): Promise<LoungeMessage> {
    assertLoungeRecordOwnedByUid({ uid: input.uid }, input.uid, COLLECTIONS.LOUNGE_MESSAGES);
    const scoped = createUserScopedLoungeSessionDb(this.collections, input.uid);
    const userRef = scoped.userDoc();
    const messageRef = this.collections.loungeMessages.doc(input.messageId);
    const ragRefs = input.ragMemoryIds.map((ragId) => this.collections.loungeRagMemories.doc(ragId));
    const initialAttachmentRef = input.attachmentId
      ? this.collections.loungeAttachments.doc(input.attachmentId)
      : null;

    return this.firestore.runTransaction(async (tx: Transaction) => {
      const [userSnap, msgSnap, attachmentSnap, ...ragSnaps] = await Promise.all([
        tx.get(userRef),
        tx.get(messageRef),
        initialAttachmentRef ? tx.get(initialAttachmentRef) : Promise.resolve(null),
        ...ragRefs.map((ref) => tx.get(ref)),
      ]);

      const userDoc = userSnap.data();
      if (!userSnap.exists || !userDoc) {
        throw new LoungeAuthError(401, 'Private Lounge user profile not found');
      }
      if (userDoc.status === 'DELETING') {
        throw new LoungeAuthError(403, 'Private Lounge account is being deleted', {
          code: LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
        });
      }
      if (userDoc.status !== 'ACTIVE') {
        throw new LoungeAuthError(403, 'Private Lounge account is suspended', {
          code: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
        });
      }

      const msgDoc = msgSnap.data();
      if (!msgSnap.exists || !msgDoc || msgDoc.uid !== input.uid) {
        throw new LoungeNotFoundError('Message not found', {
          code: LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
        });
      }
      if (msgDoc.role !== 'USER') {
        throw new LoungeForbiddenError('Only user messages can be deleted', {
          code: LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN,
        });
      }
      if (msgDoc.deletedAt !== undefined) {
        return toPublicLoungeMessage(msgDoc);
      }

      const tombstone: LoungeMessageDoc = {
        id: msgDoc.id,
        sessionId: msgDoc.sessionId,
        uid: msgDoc.uid,
        role: 'USER',
        content: '',
        emotion: 'NEUTRAL',
        deletedAt: input.nowIso,
        createdAt: msgDoc.createdAt,
      };
      tx.set(messageRef, tombstone);

      if (attachmentSnap?.exists && attachmentSnap.data()?.uid === input.uid) {
        tx.delete(attachmentSnap.ref);
      }

      for (const ragSnap of ragSnaps) {
        if (ragSnap.exists && ragSnap.data()?.uid === input.uid) {
          tx.delete(ragSnap.ref);
        }
      }

      const scrubbed = scrubEpisodicBufferForDeletedMessage(userDoc.episodicBuffer ?? [], {
        messageId: msgDoc.id,
        userCreatedAt: msgDoc.createdAt,
        userContent: msgDoc.content,
        attachmentSummary: msgDoc.attachmentSummary,
      });
      if (scrubbed.changed) {
        tx.set(userRef, {
          ...userDoc,
          episodicBuffer: scrubbed.entries,
          updatedAt: input.nowIso,
        });
      }

      return toPublicLoungeMessage(tombstone);
    });
  }

  /**
   * Permanently deletes the user's single session document, all raw messages in
   * `lounge_messages`, and all episodic vectors in `lounge_rag_memories` on withdrawal.
   */
  public async deleteAllUserSessionData(uid: string): Promise<void> {
    assertLoungeRecordOwnedByUid({ uid }, uid, COLLECTIONS.LOUNGE_SESSIONS);
    const scoped = createUserScopedLoungeSessionDb(this.collections, uid);
    await deleteQueryInBatches(this.firestore, scoped.messagesQuery());
    await deleteQueryInBatches(this.firestore, scoped.ragMemoriesQuery());
    await scoped.sessionDoc().delete();
  }
}
