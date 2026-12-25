/**
 * Application Composition Root and Entry Point.
 *
 * Centralizes startup runtime config wiring, instantiates ISP-segregated services
 * and constructor-DI repositories, mounts routers, and starts the HTTP server.
 */
import express from 'express';
import { getActivePersona } from '@rebecca/persona';
import config, { type BotRuntimeConfig } from './config';
import { createFirestoreRepositories } from './services/firestore';
import { createGeminiServices } from './services/gemini';
import { XApiService } from './services/xApi';
import { CloudTasksService } from './services/tasks';
import { GcsStorageService } from './services/storage';
import type { AppDependencies } from './types';

import { createBatchRoutes } from './routes/batchRoutes';
import { createWorkerRoutes } from './routes/workerRoutes';
import { createPublicRoutes } from './routes/publicRoutes';
import {
  batchRateLimiter,
  createPublicRateLimiter,
  workerRateLimiter,
} from './middleware/apiRateLimiter';
import { logger } from './utils/logger';

/**
 * Instantiates the default application dependencies using explicit runtime configuration.
 */
export const createDefaultDependencies = (
  runtimeConfig: BotRuntimeConfig = config,
): AppDependencies => {
  const { userRepo, timelineRepo, assetRepo, socialRepo, supportRepo } =
    createFirestoreRepositories({
      projectId: runtimeConfig.gcp.projectId,
      logRetentionDays: runtimeConfig.retention.logRetentionDays,
      maxRagMemories: runtimeConfig.rag.maxMemories,
      imageSimilarityThreshold: runtimeConfig.images.similarityThreshold,
      imageCooldownDays: runtimeConfig.images.cooldownDays,
      appTimezone: runtimeConfig.appTimezone,
    });

  const { geminiDialogue, geminiMemory, geminiEmbedding } = createGeminiServices({
    ...runtimeConfig.gemini,
    appTimezone: runtimeConfig.appTimezone,
  });

  return {
    userRepo,
    timelineRepo,
    assetRepo,
    socialRepo,
    supportRepo,
    geminiDialogue,
    geminiMemory,
    geminiEmbedding,
    xApi: new XApiService(runtimeConfig.xApi),
    tasks: new CloudTasksService(runtimeConfig.gcp),
    storage: new GcsStorageService({
      bucketName: runtimeConfig.images.bucketName,
      emulatorHost: runtimeConfig.images.emulatorHost,
      allowLocalStorageEmulator: runtimeConfig.allowLocalStorageEmulator,
    }),
    persona: getActivePersona(runtimeConfig.persona.activeId),
  };
};

/**
 * Creates and configures the Express application instance with explicit dependency and config injection.
 */
export const createApp = (
  customDeps?: Partial<AppDependencies>,
  runtimeConfig: BotRuntimeConfig = config,
): express.Express => {
  const deps: AppDependencies = {
    ...createDefaultDependencies(runtimeConfig),
    ...customDeps,
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  const publicRateLimiter = createPublicRateLimiter(runtimeConfig.limits.publicIpRateLimit);
  app.use(
    '/api/v1',
    publicRateLimiter,
    createPublicRoutes(deps, {
      ...runtimeConfig.support,
      isProduction: runtimeConfig.isProduction,
    }),
  );
  app.use('/batch', batchRateLimiter, createBatchRoutes(deps, runtimeConfig));
  app.use('/worker', workerRateLimiter, createWorkerRoutes(deps, runtimeConfig));

  return app;
};

if (require.main === module) {
  const app = createApp();
  app.listen(config.port, () => {
    logger.info('Rebecca AI Chatbot server started', { port: config.port });
  });
}
