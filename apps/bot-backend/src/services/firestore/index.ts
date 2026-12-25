/**
 * @fileoverview Factory and exports for constructor-DI Firestore repositories in `bot-backend`.
 */

import { Firestore } from '@google-cloud/firestore';
import { getCollections } from '@rebecca/db';
import {
  MemoryAndImageAssetsRepository,
  type MemoryAndImageAssetsRepositoryConfig,
} from './memoryAndImageAssets.repository';
import {
  PersonaAndTimelineRepository,
  type PersonaAndTimelineRepositoryConfig,
} from './personaAndTimeline.repository';
import {
  SocialAndCampaignRepository,
  type SocialAndCampaignRepositoryConfig,
} from './socialAndCampaign.repository';
import { SupportAndRewardsRepository } from './supportAndRewards.repository';
import {
  UserAndRateLimitRepository,
  type UserAndRateLimitRepositoryConfig,
} from './userAndRateLimit.repository';

export {
  MemoryAndImageAssetsRepository,
  type MemoryAndImageAssetsRepositoryConfig,
  PersonaAndTimelineRepository,
  type PersonaAndTimelineRepositoryConfig,
  SocialAndCampaignRepository,
  type SocialAndCampaignRepositoryConfig,
  SupportAndRewardsRepository,
  UserAndRateLimitRepository,
  type UserAndRateLimitRepositoryConfig,
};

/** Configuration required to instantiate all `bot-backend` Firestore repositories. */
export interface FirestoreRepositoriesConfig
  extends UserAndRateLimitRepositoryConfig,
    PersonaAndTimelineRepositoryConfig,
    MemoryAndImageAssetsRepositoryConfig,
    SocialAndCampaignRepositoryConfig {
  readonly projectId?: string;
}

/** Aggregated ISP-segregated Firestore repositories sharing one Firestore client pool. */
export interface BotFirestoreRepositories {
  readonly userRepo: UserAndRateLimitRepository;
  readonly timelineRepo: PersonaAndTimelineRepository;
  readonly assetRepo: MemoryAndImageAssetsRepository;
  readonly socialRepo: SocialAndCampaignRepository;
  readonly supportRepo: SupportAndRewardsRepository;
}

/** Instantiates all five Firestore repositories bound to a shared connection pool. */
export function createFirestoreRepositories(
  config: FirestoreRepositoriesConfig,
  firestoreInstance?: Firestore,
): BotFirestoreRepositories {
  const firestore =
    firestoreInstance ??
    new Firestore(config.projectId ? { projectId: config.projectId } : undefined);
  const db = getCollections(firestore);
  return {
    userRepo: new UserAndRateLimitRepository(firestore, db, {
      logRetentionDays: config.logRetentionDays,
    }),
    timelineRepo: new PersonaAndTimelineRepository(firestore, db, {
      logRetentionDays: config.logRetentionDays,
    }),
    assetRepo: new MemoryAndImageAssetsRepository(firestore, db, {
      maxRagMemories: config.maxRagMemories,
      imageSimilarityThreshold: config.imageSimilarityThreshold,
      imageCooldownDays: config.imageCooldownDays,
      appTimezone: config.appTimezone,
    }),
    socialRepo: new SocialAndCampaignRepository(firestore, db, {
      appTimezone: config.appTimezone,
    }),
    supportRepo: new SupportAndRewardsRepository(db),
  };
}
