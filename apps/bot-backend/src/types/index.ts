/**
 * apps/bot-backend/src/types/index.ts
 *
 * Re-exports all shared data models from @rebecca/types and adds
 * backend-only service/repository contracts.
 */

export * from '@rebecca/types';
export * from './interfaces';

import type { IPersonaDefinition } from '@rebecca/persona';
import type {
  IGeminiDialogueService,
  IGeminiEmbeddingService,
  IGeminiMemoryService,
  IMemoryAndImageAssetsRepository,
  IPersonaAndTimelineRepository,
  ISocialAndCampaignRepository,
  IStorageService,
  ISupportAndRewardsRepository,
  ITasksService,
  IUserAndRateLimitRepository,
  IXApiService,
} from './interfaces';

/** Aggregates all ISP-segregated service and repository dependencies injected at the application root. */
export interface AppDependencies {
  userRepo: IUserAndRateLimitRepository;
  timelineRepo: IPersonaAndTimelineRepository;
  assetRepo: IMemoryAndImageAssetsRepository;
  socialRepo: ISocialAndCampaignRepository;
  supportRepo: ISupportAndRewardsRepository;
  geminiDialogue: IGeminiDialogueService;
  geminiMemory: IGeminiMemoryService;
  geminiEmbedding: IGeminiEmbeddingService;
  xApi: IXApiService;
  tasks: ITasksService;
  storage: IStorageService;
  persona: IPersonaDefinition;
}

/**
 * Canonical base result contract for proactive timeline batch use cases (News, Soliloquy, Anniversary).
 */
export interface ProactiveBatchResult {
  /** The execution status of the batch job. */
  status: 'success' | 'skipped' | 'failed';
  /** A descriptive reason if the status is skipped or failed. */
  reason?: string;
  /** The content of the tweet that was posted, if successful. */
  post?: string;
  /** Indicates whether media (e.g., an image) was attached to the post. */
  attachedMedia?: boolean;
}
