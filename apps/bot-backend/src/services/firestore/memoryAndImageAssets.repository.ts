/**
 * @fileoverview Constructor-DI Firestore repository for vectorized RAG memories
 * and illustration asset metadata/embedding queries.
 */

import { FieldValue, type Firestore, type Timestamp } from '@google-cloud/firestore';
import { COLLECTIONS, type DbCollections } from '@rebecca/db';
import { formatZonedDateTime } from '@rebecca/prompt';
import type { ImageDoc, ImageDocWithId, IMemoryAndImageAssetsRepository } from '../../types';
import { logger } from '../../utils/logger';

/** Required runtime settings for {@link MemoryAndImageAssetsRepository}. */
export interface MemoryAndImageAssetsRepositoryConfig {
  readonly maxRagMemories: number;
  readonly imageSimilarityThreshold: number;
  readonly imageCooldownDays: number;
  readonly appTimezone: string;
}

/**
 * Manages vectorized RAG memories and image asset metadata/embeddings.
 */
export class MemoryAndImageAssetsRepository implements IMemoryAndImageAssetsRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly db: Pick<DbCollections, 'images'>,
    private readonly config: MemoryAndImageAssetsRepositoryConfig,
  ) {}

  /**
   * Persists a new RAG memory entry and prunes the oldest entries if the user
   * exceeds the injected `maxRagMemories` ceiling.
   */
  public async saveRagMemory(userId: string, text: string, embedding: number[]): Promise<void> {
    const memRef = this.firestore.collection(COLLECTIONS.RAG_MEMORIES).doc();
    await memRef.set({
      userId,
      text,
      embedding: FieldValue.vector(embedding),
      timestamp: new Date().toISOString(),
    });

    const snapshot = await this.firestore
      .collection(COLLECTIONS.RAG_MEMORIES)
      .where('userId', '==', userId)
      .orderBy('timestamp', 'asc')
      .get();

    if (snapshot.size > this.config.maxRagMemories) {
      const docsToDelete = snapshot.size - this.config.maxRagMemories;
      const batch = this.firestore.batch();
      for (let i = 0; i < docsToDelete; i++) {
        batch.delete(snapshot.docs[i].ref);
      }
      await batch.commit();
    }
  }

  /**
   * Performs a Firestore vector search to find the most semantically relevant memories for a user.
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on vector query failures after emitting `ERROR`.
   */
  public async findRagMemories(
    userId: string,
    queryVector: number[],
    limit = 3,
  ): Promise<string[]> {
    try {
      const snapshot = await this.firestore
        .collection(COLLECTIONS.RAG_MEMORIES)
        .where('userId', '==', userId)
        .findNearest({
          vectorField: 'embedding',
          queryVector: FieldValue.vector(queryVector),
          limit,
          distanceMeasure: 'COSINE',
        })
        .get();

      const memories: string[] = [];
      snapshot.forEach((doc) => {
        const data = doc.data();
        const text = data?.['text'];
        if (text) {
          const timeHeader = data?.['timestamp']
            ? `[${formatZonedDateTime(data['timestamp'], this.config.appTimezone)}]\n`
            : '';
          memories.push(`${timeHeader}${text}`);
        }
      });
      return memories;
    } catch (e) {
      logger.error('[MemoryAndImageAssetsRepository] Vector search (findNearest) failed', e);
      return [];
    }
  }

  /** Persists image metadata and its vector embedding. */
  public async saveImageMetadata(
    hash: string,
    url: string,
    caption: string,
    embedding: number[],
  ): Promise<void> {
    await this.firestore.collection(COLLECTIONS.IMAGES).doc(hash).set({
      url,
      caption,
      embedding: FieldValue.vector(embedding),
      lastUsedAt: null,
      useCount: 0,
      createdAt: new Date().toISOString(),
    });
  }

  /** Retrieves image metadata by its unique hash. */
  public async getImageByHash(hash: string): Promise<ImageDocWithId | null> {
    const snap = await this.db.images.doc(hash).get();
    if (!snap.exists) return null;
    const data = snap.data();
    return data ? { id: snap.id, ...data } : null;
  }

  /**
   * Searches image documents using vector nearest-neighbor search, filtering out images
   * currently in cooldown, and returns matching candidates sorted by similarity descending.
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on vector query failures after emitting `ERROR`.
   */
  public async findImagesByVector(
    queryVector: number[],
    similarityThreshold = this.config.imageSimilarityThreshold,
    limit = 3,
  ): Promise<ImageDocWithId[]> {
    try {
      const snapshot = await this.firestore
        .collection(COLLECTIONS.IMAGES)
        .findNearest({
          vectorField: 'embedding',
          queryVector: FieldValue.vector(queryVector),
          limit: Math.max(limit, 30),
          distanceMeasure: 'COSINE',
          distanceResultField: 'vectorDistance',
        })
        .get();

      if (snapshot.empty) return [];

      const now = new Date();
      const cooldownMs = this.config.imageCooldownDays * 24 * 60 * 60 * 1000;
      const availableImages: Array<ImageDocWithId & { similarity: number }> = [];

      for (const doc of snapshot.docs) {
        const data = doc.data() as ImageDoc & { vectorDistance?: number };
        const vectorDistance = typeof data.vectorDistance === 'number' ? data.vectorDistance : 1;
        const similarity = 1 - vectorDistance;

        if (similarity < similarityThreshold) {
          continue;
        }

        const rawLastUsed = data.lastUsedAt as unknown;
        const lastUsed =
          rawLastUsed != null && typeof (rawLastUsed as { toDate?: unknown }).toDate === 'function'
            ? (rawLastUsed as Timestamp).toDate()
            : rawLastUsed
              ? new Date(rawLastUsed as string)
              : null;

        if (!lastUsed || now.getTime() - lastUsed.getTime() > cooldownMs) {
          availableImages.push({ id: doc.id, ...data, similarity });
        }
      }

      availableImages.sort((a, b) => b.similarity - a.similarity);
      return availableImages.slice(0, limit);
    } catch (e) {
      logger.error('[MemoryAndImageAssetsRepository] Image vector search failed', e);
      return [];
    }
  }

  /** Records that an image was used by updating `lastUsedAt` and incrementing `useCount`. */
  public async updateImageLastUsed(hash: string): Promise<void> {
    await this.firestore.collection(COLLECTIONS.IMAGES).doc(hash).set(
      { lastUsedAt: FieldValue.serverTimestamp(), useCount: FieldValue.increment(1) },
      { merge: true },
    );
  }

  /**
   * Retrieves image assets that have a non-empty caption and storage `url` but are missing an
   * embedding vector. Emits a warning and skips assets missing a usable `url`.
   */
  public async getAssetsPendingEmbedding(): Promise<
    Array<{ id: string; caption: string; url: string }>
  > {
    const snapshot = await this.firestore.collection(COLLECTIONS.IMAGES).get();
    if (snapshot.empty) return [];

    const pending: Array<{ id: string; caption: string; url: string }> = [];
    for (const doc of snapshot.docs) {
      const data = doc.data();
      const caption = typeof data['caption'] === 'string' ? data['caption'].trim() : '';
      const url = typeof data['url'] === 'string' ? data['url'].trim() : '';
      if (caption.length > 0) {
        const embedding = data['embedding'];
        const hasValidEmbedding =
          embedding !== undefined &&
          embedding !== null &&
          (Array.isArray(embedding) ? embedding.length > 0 : true);
        if (!hasValidEmbedding) {
          if (url.length === 0) {
            logger.warn(
              '[MemoryAndImageAssetsRepository] Skipping image asset pending embedding because storage url is missing',
              { assetId: doc.id },
            );
          } else {
            pending.push({ id: doc.id, caption, url });
          }
        }
      }
    }
    return pending;
  }

  /** Updates an asset's embedding with a Firestore VectorValue and sets status to SUCCESS. */
  public async updateAssetEmbedding(id: string, embedding: number[]): Promise<void> {
    await this.firestore.collection(COLLECTIONS.IMAGES).doc(id).set(
      {
        embedding: FieldValue.vector(embedding),
        status: 'SUCCESS',
      },
      { merge: true },
    );
  }
}
