import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { Firestore } from 'firebase-admin/firestore';
import { Storage } from '@google-cloud/storage';
import { getGcsStorageClient } from './lib/storage';
import { logger } from './utils/logger';

import { config } from './config';
// Middleware
import { verifyAuth } from './middleware/auth';

// Modules
import { initializeAuthModule } from './features/auth';
import { initializeCopilotModule } from './features/copilot';
import { initializeTimelineModule } from './features/timeline';
import { initializeUsersModule } from './features/users';
import { initializeSystemMemoryModule } from './features/system-memory';
import { initializeAssetsModule } from './features/assets';
import { initializeSettingsModule } from './features/settings';
import { initializeConfigModule } from './features/config';
import { initializeCampaignsModule } from './features/campaign';
import { initializeSupportersModule } from './features/supporters';
import { initializeLoungeAdminModule } from './features/lounge';

/**
 * Creates and configures the Express application instance with dependency injection.
 * 
 * @param firestore - The Firestore instance to be injected into feature modules.
 * @param storage - The Storage instance to be injected into features (defaults to singleton getGcsStorageClient at composition root).
 * @returns Configured Express application instance.
 */
export function createApp(
  firestore: Firestore,
  storage: Storage = getGcsStorageClient(),
): Express {
  const app = express();

  // Trust the first proxy (Google Cloud Run / Firebase Hosting) to fix express-rate-limit ValidationError
  app.set('trust proxy', 1);

  // Middleware
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no origin (like curl, mobile apps, or same-origin)
        if (!origin) return callback(null, true);

        // Allow localhost and 127.0.0.1 in non-production environments
        if (process.env.NODE_ENV !== 'production') {
          try {
            const url = new URL(origin);
            if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
              return callback(null, true);
            }
          } catch {
            // ignore URL parse errors
          }
        }

        if (
          (process.env.NODE_ENV !== 'production' && config.cors.allowedOrigins.includes('*')) ||
          config.cors.allowedOrigins.includes(origin)
        ) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    })
  );
  // Prevent browser or proxy caching on all /api/v1/* responses including early parser/rate-limit rejections.
  app.use('/api/v1', function dashboardNoStoreMiddleware(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(express.json({ limit: '20mb' }));

  // Rate Limiting (Protection for BFF: 100 req/min average, burst up to 1500 per 15m)
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1500,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use(limiter);

  // Initialize Features (Modules)
  const authRouter = initializeAuthModule();
  const copilotRouter = initializeCopilotModule(firestore);
  const { dashboardRouter: timelineRouter, postsRouter } = initializeTimelineModule(firestore);
  const usersRouter = initializeUsersModule(firestore);
  const systemMemoryRouter = initializeSystemMemoryModule(firestore);
  const { assetsRouter } = initializeAssetsModule(firestore, storage);
  const settingsRouter = initializeSettingsModule(firestore);
  const configRouter = initializeConfigModule();
  const { campaignsRouter } = initializeCampaignsModule(firestore, storage);
  const { supportersRouter } = initializeSupportersModule(firestore, storage);
  const loungeAdminRouter = initializeLoungeAdminModule(firestore);

  // Mount Public Zone (explicitly unauthenticated endpoints only)
  app.use('/api/v1/config', configRouter);

  // Healthcheck endpoint
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'OK', service: 'dashboard-bff' });
  });

  // Mount Protected Zone — verifyAuth applies once to every router mounted inside protectedApi.
  const protectedApi = express.Router();
  protectedApi.use(verifyAuth);
  protectedApi.use('/auth', authRouter);
  protectedApi.use('/copilot', copilotRouter);
  protectedApi.use('/posts', postsRouter);
  protectedApi.use('/users', usersRouter);
  protectedApi.use('/memory', systemMemoryRouter);
  protectedApi.use('/assets', assetsRouter);
  protectedApi.use('/images', assetsRouter);
  protectedApi.use('/settings', settingsRouter);
  protectedApi.use('/campaigns', campaignsRouter);
  protectedApi.use('/supporters', supportersRouter);
  protectedApi.use('/lounge', loungeAdminRouter);
  protectedApi.use('/', timelineRouter);
  app.use('/api/v1', protectedApi);

  // Global Express error boundary preventing HTML stack-trace leakage on malformed/oversized payloads.
  app.use(function dashboardGlobalErrorBoundary(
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
}
