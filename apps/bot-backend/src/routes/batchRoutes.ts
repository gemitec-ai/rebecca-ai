import { Router } from 'express';
import type { BotRuntimeConfig } from '../config';
import { AppDependencies } from '../types';
import { createBatchAuthMiddleware } from '../middleware/batchAuth';

import { createMentionsModule } from '../features/mentions';
import { createGlobalDreamingModule } from '../features/dreaming';
import { createGlobalEvolutionModule } from '../features/evolution';
import { createProactiveNewsModule } from '../features/news';
import { createStealthOnboardingModule } from '../features/onboarding';
import { createRandomEngagementModule } from '../features/engagement';
import { createSoliloquyModule } from '../features/soliloquy';
import { createAssetEmbeddingsModule } from '../features/assets';
import { createProactiveAnniversaryModule } from '../features/anniversary';
import { createSelfReflectionModule } from '../features/self-reflection';
import { createCampaignPostModule } from '../features/campaign';
import { createPollModule } from '../features/poll';

/** Creates and mounts all `/batch` routes secured with injected server-to-server auth config. */
export const createBatchRoutes = (
  deps: AppDependencies,
  runtimeConfig: BotRuntimeConfig,
): Router => {
  const router = Router();

  const batchAuth = createBatchAuthMiddleware({
    workerUrl: runtimeConfig.gcp.workerUrl,
    batchSecret: runtimeConfig.batchSecret,
    serviceAccountEmail: runtimeConfig.gcp.serviceAccountEmail,
    isDeployedCloudRuntime: runtimeConfig.isDeployedCloudRuntime,
  });
  router.use(batchAuth);

  const rateLimits = {
    timezone: runtimeConfig.appTimezone,
    globalDailyLimit: runtimeConfig.limits.globalDailyLimit,
    userDailyLimit: runtimeConfig.limits.userDailyLimit,
    spamMinuteLimit: runtimeConfig.limits.spamMinuteLimit,
  };

  router.use('/mentions', createMentionsModule(deps, { myUserId: runtimeConfig.xApi.myUserId }));
  router.use('/self-reflection', createSelfReflectionModule(deps));
  router.use('/dreaming', createGlobalDreamingModule(deps));
  router.use(
    '/evolution',
    createGlobalEvolutionModule(deps, { lookbackDays: runtimeConfig.evolution.lookbackDays }),
  );
  router.use(
    '/news-post',
    createProactiveNewsModule(deps, {
      geminiApiKey: runtimeConfig.gemini.apiKey,
      searchModel: runtimeConfig.gemini.searchModel,
      dedupLookbackDays: runtimeConfig.news.dedupLookbackDays,
      dedupSimilarityThreshold: runtimeConfig.news.dedupSimilarityThreshold,
      timezone: runtimeConfig.appTimezone,
    }),
  );
  router.use(
    '/soliloquy-post',
    createSoliloquyModule(deps, { timezone: runtimeConfig.appTimezone }),
  );
  router.use(
    '/anniversary-post',
    createProactiveAnniversaryModule(deps, { timezone: runtimeConfig.appTimezone }),
  );
  router.use(
    '/stealth-onboarding',
    createStealthOnboardingModule(deps, {
      myUserId: runtimeConfig.xApi.myUserId,
      targetListId: runtimeConfig.xApi.targetListId,
      followersPageSize: runtimeConfig.xApi.followersPageSize,
      followersMaxResults: runtimeConfig.xApi.followersMaxResults,
    }),
  );
  router.use(
    '/random-engagement',
    createRandomEngagementModule(deps, {
      cooldownDays: runtimeConfig.engagement.cooldownDays,
      rateLimits,
    }),
  );
  router.use('/asset-embeddings', createAssetEmbeddingsModule(deps));
  router.use(
    '/campaign-post',
    createCampaignPostModule(deps, {
      timezone: runtimeConfig.appTimezone,
      bucketName: runtimeConfig.images.bucketName,
    }),
  );
  router.use(
    '/poll',
    createPollModule(deps, {
      timezone: runtimeConfig.appTimezone,
      durationMinutes: runtimeConfig.poll.durationMinutes,
    }),
  );

  return router;
};
