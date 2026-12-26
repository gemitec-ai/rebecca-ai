/**
 * Application Composition Root and Entry Point.
 *
 * Centralizes startup runtime config wiring, instantiates ISP-segregated services
 * and constructor-DI repositories, mounts routers, and starts the HTTP server.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { getActivePersona } from '@rebecca/persona';
import config, { type BotRuntimeConfig } from './config';
import { createFirestoreRepositories } from './services/firestore';
import { createGeminiServices } from './services/gemini';
import { XApiService } from './services/xApi';
import { CloudTasksService } from './services/tasks';
import { GcsStorageService } from './services/storage';
import { PublicSupportController } from './features/support/publicController';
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
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  const supportConfig = {
    ...runtimeConfig.support,
    isProduction: runtimeConfig.isProduction,
  };
  const supportController = new PublicSupportController(deps, supportConfig);

  // CRITICAL: Mount Stripe webhook BEFORE publicRateLimiter so Stripe retry bursts are never throttled.
  app.post('/api/v1/webhooks/stripe', supportController.handleWebhook);

  const publicRateLimiter = createPublicRateLimiter(runtimeConfig.limits.publicIpRateLimit);
  const publicZone = express.Router();
  publicZone.use(publicRateLimiter);
  publicZone.use(createPublicRoutes(deps, supportConfig, supportController));
  app.use('/api/v1', publicZone);

  const batchZone = express.Router();
  batchZone.use(batchRateLimiter);
  batchZone.use(createBatchRoutes(deps, runtimeConfig));
  app.use('/batch', batchZone);

  const workerZone = express.Router();
  workerZone.use(workerRateLimiter);
  workerZone.use(createWorkerRoutes(deps, runtimeConfig));
  app.use('/worker', workerZone);

  // Global Express error boundary preventing HTML stack-trace leakage on malformed/oversized payloads.
  app.use(function botGlobalErrorBoundary(
    err: unknown,
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (res.headersSent) {
      next(err);
      return;
    }
    const bodyErrType =
      typeof err === 'object' && err !== null && 'type' in err
        ? (err as { type?: unknown }).type
        : undefined;
    const bodyErrStatus =
      typeof err === 'object' && err !== null && 'status' in err
        ? (err as { status?: unknown }).status
        : undefined;
    if (err instanceof SyntaxError && bodyErrType === 'entity.parse.failed') {
      logger.warn('Rejected malformed JSON payload', {
        path: req.path.replace(/[\r\n]+/g, ' '),
      });
      res.status(400).json({ error: 'Malformed JSON request body' });
      return;
    }
    if (bodyErrType === 'entity.too.large' || bodyErrStatus === 413) {
      logger.warn('Rejected oversized request payload', {
        path: req.path.replace(/[\r\n]+/g, ' '),
      });
      res.status(413).json({ error: 'Request payload too large' });
      return;
    }
    const normalized =
      err instanceof Error ? err : new Error('Unhandled Express middleware failure', { cause: err });
    logger.error('Unhandled Express middleware error', normalized, {
      path: req.path.replace(/[\r\n]+/g, ' '),
    });
    res.status(500).json({ error: 'Internal Server Error' });
  });

  return app;
};

if (require.main === module) {
  const app = createApp();
  app.listen(config.port, () => {
    logger.info('Rebecca AI Chatbot server started', { port: config.port });
  });
}
