/**
 * @fileoverview Constructor-DI Firestore repository for system persona prompt/summary state
 * and timeline post history.
 */

import type { DocumentData, Firestore, Query } from '@google-cloud/firestore';
import { COLLECTIONS, type DbCollections } from '@rebecca/db';
import {
  PostStatus,
  type GetRecentTimelinePostsOptions,
  type IPersonaAndTimelineRepository,
  type SaveTimelinePostParams,
  type TimelinePost,
} from '../../types';

/** Required runtime settings for {@link PersonaAndTimelineRepository}. */
export interface PersonaAndTimelineRepositoryConfig {
  readonly logRetentionDays: number;
}

/**
 * Manages Layer 1/2 persona system state and timeline post history records.
 */
export class PersonaAndTimelineRepository implements IPersonaAndTimelineRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly db: Pick<DbCollections, 'timelineHistory'>,
    private readonly config: PersonaAndTimelineRepositoryConfig,
  ) {}

  /** Retrieves the AI's extended system persona prompt, or an empty string if not yet set. */
  public async getExtendedPrompt(): Promise<string> {
    const doc = await this.firestore.collection(COLLECTIONS.SYSTEM).doc('persona').get();
    return doc.exists ? (doc.data()?.['extended_prompt'] ?? '') : '';
  }

  /** Persists the AI's extended system persona prompt. */
  public async saveExtendedPrompt(promptText: string): Promise<void> {
    await this.firestore.collection(COLLECTIONS.SYSTEM).doc('persona').set(
      { extended_prompt: promptText, updatedAt: new Date().toISOString() },
      { merge: true },
    );
  }

  /** Retrieves the summarized timeline history stored in the persona document. */
  public async getTimelineSummary(): Promise<string> {
    const doc = await this.firestore.collection(COLLECTIONS.SYSTEM).doc('persona').get();
    return doc.exists ? (doc.data()?.['timeline_summary'] ?? '') : '';
  }

  /**
   * Persists an updated timeline summary.
   *
   * @throws Error When `summaryText` is blank or whitespace-only.
   */
  public async saveTimelineSummary(summaryText: string): Promise<void> {
    const trimmed = summaryText.trim();
    if (!trimmed) {
      throw new Error('[PersonaAndTimelineRepository] Cannot save empty or blank timeline summary.');
    }
    await this.firestore.collection(COLLECTIONS.SYSTEM).doc('persona').set(
      { timeline_summary: trimmed, timelineSummaryUpdatedAt: new Date().toISOString() },
      { merge: true },
    );
  }

  /** Saves a timeline post to history with TTL expiration anchored to injected `logRetentionDays`. */
  public async saveTimelinePost(params: SaveTimelinePostParams): Promise<void> {
    const ref = this.db.timelineHistory.doc();
    const now = new Date();
    const expireAt = new Date(now.getTime() + this.config.logRetentionDays * 24 * 60 * 60 * 1000);

    const mediaList = params.mediaUrls ?? [];
    await ref.set({
      text: params.text,
      timestamp: now.toISOString(),
      expireAt: expireAt.toISOString(),
      mediaUrls: mediaList,
      ...(params.thought ? { thought: params.thought } : {}),
      ...(params.assetId ? { assetId: params.assetId } : {}),
      ...(params.mediaCaption ? { mediaCaption: params.mediaCaption } : {}),
      ...(params.tweetId ? { tweetId: params.tweetId } : {}),
      ...(params.postType ? { postType: params.postType } : {}),
      ...(params.newsTitle ? { newsTitle: params.newsTitle } : {}),
      ...(params.newsEmbedding ? { newsEmbedding: params.newsEmbedding } : {}),
      ...(params.anniversaryTitle ? { anniversaryTitle: params.anniversaryTitle } : {}),
      ...(params.poll ? { poll: params.poll } : {}),
      ...(params.pollResultStatus ? { pollResultStatus: params.pollResultStatus } : {}),
      ...(params.pollResultTweetId ? { pollResultTweetId: params.pollResultTweetId } : {}),
      impressions: 0,
      likes: 0,
      reposts: 0,
      replies: 0,
      status: PostStatus.SUCCESS,
    });
  }

  /** Retrieves the titles and embeddings of recent news posts within the specified lookback days. */
  public async getRecentNewsEmbeddings(
    days = 30,
  ): Promise<Array<{ title: string; embedding: number[] }>> {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const snapshot = await this.db.timelineHistory
      .where('timestamp', '>=', cutoff)
      .orderBy('timestamp', 'desc')
      .get();

    const newsItems: Array<{ title: string; embedding: number[] }> = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      if (data?.newsTitle && Array.isArray(data?.newsEmbedding) && data.newsEmbedding.length > 0) {
        newsItems.push({
          title: data.newsTitle,
          embedding: data.newsEmbedding,
        });
      }
    });
    return newsItems;
  }

  /** Retrieves the most recent timeline posts in chronological order (oldest first). */
  public async getRecentTimelinePosts(
    options: GetRecentTimelinePostsOptions = {},
  ): Promise<TimelinePost[]> {
    const { limit = 3, postType } = options;
    let query: Query<TimelinePost> = this.db.timelineHistory;
    if (postType) {
      query = query.where('postType', '==', postType);
    }
    const snapshot = await query.orderBy('timestamp', 'desc').limit(limit).get();
    return snapshot.docs.map((doc) => doc.data()).reverse();
  }

  /** Retrieves a timeline post by its unique X tweet ID, merged with its Firestore document ID. */
  public async getTimelinePostByTweetId(
    tweetId: string,
  ): Promise<(TimelinePost & { id: string }) | null> {
    if (!tweetId) {
      return null;
    }
    const snapshot = await this.db.timelineHistory
      .where('tweetId', '==', tweetId)
      .limit(1)
      .get();
    if (snapshot.empty) {
      return null;
    }
    const doc = snapshot.docs[0];
    return { id: doc.id, ...doc.data() };
  }

  /** Retrieves the most recent unanswered poll post (`postType === 'poll'` and `pollResultStatus === 'pending'`). */
  public async getLatestPendingPoll(): Promise<(TimelinePost & { id: string }) | null> {
    const snapshot = await this.db.timelineHistory
      .where('postType', '==', 'poll')
      .orderBy('timestamp', 'desc')
      .limit(10)
      .get();

    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (data.pollResultStatus === 'pending') {
        return { ...data, id: doc.id };
      }
    }
    return null;
  }

  /** Merges partial updates into an existing timeline post document. */
  public async updateTimelinePost(docId: string, data: Partial<TimelinePost>): Promise<void> {
    await this.firestore
      .collection(COLLECTIONS.TIMELINE_HISTORY)
      .doc(docId)
      .set(data as DocumentData, { merge: true });
  }
}
