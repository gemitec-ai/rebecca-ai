import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { Firestore } from 'firebase-admin/firestore';
import { Storage } from '@google-cloud/storage';
import { getGcsStorageClient } from './lib/storage';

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

  // Mount Public Routes
  app.use('/api/v1/config', configRouter);


  // Healthcheck endpoint
  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'OK', service: 'dashboard-bff' });
  });

  // Mount Protected Routes with verifyAuth middleware
  app.use('/api/v1/auth', verifyAuth, authRouter);
  app.use('/api/v1/copilot', verifyAuth, copilotRouter);
  app.use('/api/v1', verifyAuth, timelineRouter);
  app.use('/api/v1/posts', verifyAuth, postsRouter);
  app.use('/api/v1/users', verifyAuth, usersRouter);
  app.use('/api/v1/memory', verifyAuth, systemMemoryRouter);
  app.use('/api/v1/assets', verifyAuth, assetsRouter);
  app.use('/api/v1/images', verifyAuth, assetsRouter);
  app.use('/api/v1/settings', verifyAuth, settingsRouter);
  app.use('/api/v1/campaigns', verifyAuth, campaignsRouter);
  app.use('/api/v1/supporters', verifyAuth, supportersRouter);

  return app;
}
