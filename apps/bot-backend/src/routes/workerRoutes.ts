import { Router } from 'express';
import type { BotRuntimeConfig } from '../config';
import { AppDependencies } from '../types';
import { createWorkerAuthMiddleware } from '../middleware/workerAuth';
import { handleControllerError } from '../utils/httpError';

import { createReplyTaskModule } from '../features/reply';
import { createSupportTaskModule } from '../features/support';

/** Creates and mounts all `/worker` routes secured with injected server-to-server auth config. */
export const createWorkerRoutes = (
  deps: AppDependencies,
  runtimeConfig: BotRuntimeConfig,
): Router => {
  const router = Router();

  const workerAuth = createWorkerAuthMiddleware({
    workerUrl: runtimeConfig.gcp.workerUrl,
    batchSecret: runtimeConfig.batchSecret,
    serviceAccountEmail: runtimeConfig.gcp.serviceAccountEmail,
    isDeployedCloudRuntime: runtimeConfig.isDeployedCloudRuntime,
  });
  router.use(workerAuth);

  router.use(
    '/reply',
    createReplyTaskModule(deps, {
      rateLimits: {
        timezone: runtimeConfig.appTimezone,
        globalDailyLimit: runtimeConfig.limits.globalDailyLimit,
        userDailyLimit: runtimeConfig.limits.userDailyLimit,
        spamMinuteLimit: runtimeConfig.limits.spamMinuteLimit,
      },
      allowedImageDomains: runtimeConfig.images.allowedDomains,
    }),
  );
  router.use('/support-post', createSupportTaskModule(deps, runtimeConfig.support));

  router.delete('/tweets/:id', async (req, res) => {
    const tweetId = req.params.id;
    try {
      await deps.xApi.deleteTweet(tweetId);
      res.status(200).json({ success: true, message: 'Tweet successfully deleted' });
    } catch (err) {
      handleControllerError(res, err, 'Worker Error: Failed to delete tweet');
    }
  });

  return router;
};
