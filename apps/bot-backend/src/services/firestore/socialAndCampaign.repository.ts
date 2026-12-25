/**
 * @fileoverview Constructor-DI Firestore repository for X mention idempotency,
 * follower processing state, list interaction history, cached list members, and campaigns.
 */

import { FieldValue, type DocumentData, type Firestore } from '@google-cloud/firestore';
import { COLLECTIONS, type DbCollections } from '@rebecca/db';
import { getZonedDateParts } from '@rebecca/prompt';
import type {
  CampaignDoc,
  FollowerListStatus,
  ISocialAndCampaignRepository,
  ListInteraction,
  ProcessedFollower,
  XApiUser,
} from '../../types';
import { logger } from '../../utils/logger';

/** Required runtime settings for {@link SocialAndCampaignRepository}. */
export interface SocialAndCampaignRepositoryConfig {
  readonly appTimezone: string;
}

/**
 * Manages X mention idempotency, follower onboarding, list interactions, and campaigns.
 */
export class SocialAndCampaignRepository implements ISocialAndCampaignRepository {
  constructor(
    private readonly firestore: Firestore,
    private readonly db: Pick<
      DbCollections,
      'processedFollowers' | 'listInteractionHistory' | 'campaigns'
    >,
    private readonly config: SocialAndCampaignRepositoryConfig,
  ) {}

  /** Checks whether a tweet has already been processed. */
  public async hasProcessedMention(tweetId: string): Promise<boolean> {
    const doc = await this.firestore.collection(COLLECTIONS.PROCESSED_MENTIONS).doc(tweetId).get();
    return doc.exists;
  }

  /** Marks a tweet as processed to prevent duplicate handling. */
  public async markMentionProcessed(tweetId: string): Promise<void> {
    await this.firestore
      .collection(COLLECTIONS.PROCESSED_MENTIONS)
      .doc(tweetId)
      .set({ processedAt: FieldValue.serverTimestamp() });
  }

  /** Retrieves the ID of the most recently processed mention, or `null` if unset. */
  public async getLastMentionId(): Promise<string | null> {
    const doc = await this.firestore.collection(COLLECTIONS.SYSTEM).doc('x_api_state').get();
    const raw = doc.exists ? doc.data()?.['last_mention_id'] : undefined;
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  }

  /** Updates the last processed mention ID in system state. */
  public async setLastMentionId(mentionId: string): Promise<void> {
    await this.firestore.collection(COLLECTIONS.SYSTEM).doc('x_api_state').set(
      { last_mention_id: mentionId, updatedAt: new Date().toISOString() },
      { merge: true },
    );
  }

  /** Checks whether a follower has already been processed by the onboarding pipeline. */
  public async hasProcessedFollower(userId: string): Promise<boolean> {
    const doc = await this.db.processedFollowers.doc(userId).get();
    return doc.exists;
  }

  /** Records a follower as processed with an explicit list status. */
  public async markFollowerProcessed(
    userId: string,
    status: FollowerListStatus = 'ADDED',
  ): Promise<void> {
    const follower: ProcessedFollower = {
      userId,
      timestamp: new Date().toISOString(),
      listStatus: status,
    };
    await this.db.processedFollowers.doc(userId).set(follower);
  }

  /**
   * Retrieves followers whose onboarding failed for self-healing retries.
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on Firestore query failure after emitting `ERROR`
   *   so the scheduled retry pass degrades gracefully without blocking new follower ingestion.
   */
  public async getFailedFollowers(limit = 10): Promise<ProcessedFollower[]> {
    try {
      const snapshot = await this.db.processedFollowers
        .where('listStatus', '==', 'FAILED')
        .orderBy('timestamp', 'asc')
        .limit(limit)
        .get();
      return snapshot.docs.map((doc) => doc.data());
    } catch (error) {
      logger.error('Failed to get failed followers for retry', error);
      return [];
    }
  }

  /** Updates the list status of an existing processed follower. */
  public async updateFollowerListStatus(
    userId: string,
    status: FollowerListStatus,
  ): Promise<void> {
    await this.db.processedFollowers.doc(userId).set(
      { listStatus: status } as unknown as ProcessedFollower,
      { merge: true },
    );
  }

  /** Retrieves the timestamp of the most recent interaction with a list member. */
  public async getLastListInteraction(userId: string): Promise<Date | null> {
    const snap = await this.db.listInteractionHistory.doc(userId).get();
    if (!snap.exists) return null;

    const data = snap.data() as ListInteraction | undefined;
    if (!data?.lastInteractionAt) return null;
    return new Date(data.lastInteractionAt);
  }

  /** Retrieves all recorded list interaction timestamps keyed by X user ID. */
  public async getAllListInteractions(): Promise<Map<string, Date>> {
    const snapshot = await this.db.listInteractionHistory.get();
    const interactions = new Map<string, Date>();
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (data.lastInteractionAt) {
        interactions.set(doc.id, new Date(data.lastInteractionAt));
      }
    }
    return interactions;
  }

  /**
   * Retrieves the total count of processed followers in Firestore.
   *
   * @remarks Fault-Isolation Contract: Returns `0` on count aggregation failure after emitting `ERROR`
   *   so non-critical dashboard metric updates do not abort onboarding batches.
   */
  public async getProcessedFollowersCount(): Promise<number> {
    try {
      const snap = await this.db.processedFollowers.count().get();
      return snap.data().count;
    } catch (error) {
      logger.error('Failed to get processed followers count', error);
      return 0;
    }
  }

  /** Updates the global total followers statistic in the `system_stats` collection. */
  public async updateTotalFollowers(count: number): Promise<void> {
    const rawRef = this.firestore.collection(COLLECTIONS.SYSTEM_STATS).doc('global');
    await rawRef.set(
      { total_followers: count, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }

  /** Records the current timestamp as the latest interaction with a list member. */
  public async updateLastListInteraction(userId: string): Promise<void> {
    const rawRef = this.firestore.collection(COLLECTIONS.LIST_INTERACTION_HISTORY).doc(userId);
    await rawRef.set(
      { userId, lastInteractionAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }

  /** Returns all processed followers as minimal user stubs from Firestore. */
  public async getListMembersFromCache(): Promise<Pick<XApiUser, 'id'>[]> {
    const snapshot = await this.db.processedFollowers.get();
    return snapshot.docs.map((doc) => ({ id: doc.data().userId }));
  }

  /** Retrieves the currently active, unpaused campaign valid for today in the injected timezone. */
  public async getActiveCampaign(): Promise<CampaignDoc | null> {
    const snapshot = await this.db.campaigns
      .where('status', '==', 'active')
      .where('isPaused', '==', false)
      .get();

    if (snapshot.empty) {
      return null;
    }

    const { year, month, day } = getZonedDateParts(new Date(), this.config.appTimezone);
    const todayStr = `${year}-${month}-${day}`;

    for (const doc of snapshot.docs) {
      const campaign = doc.data();
      if (campaign.startDate <= todayStr && campaign.endDate >= todayStr) {
        return { ...campaign, id: doc.id };
      }
    }
    return null;
  }

  /** Retrieves a scheduled campaign whose `startDate` has arrived in the injected timezone. */
  public async getScheduledCampaignDueToday(): Promise<CampaignDoc | null> {
    const { year, month, day } = getZonedDateParts(new Date(), this.config.appTimezone);
    const todayStr = `${year}-${month}-${day}`;

    const snapshot = await this.db.campaigns
      .where('status', '==', 'scheduled')
      .where('isPaused', '==', false)
      .get();

    for (const doc of snapshot.docs) {
      const campaign = doc.data();
      if (campaign.startDate <= todayStr && campaign.endDate >= todayStr) {
        return { ...campaign, id: doc.id };
      }
    }
    return null;
  }

  /** Retrieves a campaign by its document ID. */
  public async getCampaignById(campaignId: string): Promise<CampaignDoc | null> {
    const doc = await this.db.campaigns.doc(campaignId).get();
    return doc.exists ? { ...doc.data()!, id: doc.id } : null;
  }

  /** Updates a campaign document by ID with partial updates. */
  public async updateCampaign(campaignId: string, data: Partial<CampaignDoc>): Promise<void> {
    await this.db.campaigns.doc(campaignId).set(data as DocumentData, { merge: true });
  }
}
