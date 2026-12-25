import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyServerToServerAuth } from './authUtils';
import { logger } from '../utils/logger';

/** Injected authentication settings for server-to-server batch/worker middleware. */
export interface ServerAuthMiddlewareConfig {
  readonly workerUrl?: string;
  readonly batchSecret?: string;
  readonly serviceAccountEmail?: string;
}

/**
 * Creates Express middleware authenticating requests to batch processing endpoints
 * via verified Google OIDC token (or local-only shared secret outside production).
 */
export const createBatchAuthMiddleware = (
  authConfig: ServerAuthMiddlewareConfig,
): RequestHandler => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isAuthenticated = await verifyServerToServerAuth(
        req,
        authConfig.workerUrl,
        authConfig.batchSecret,
        'x-batch-secret',
        authConfig.serviceAccountEmail,
      );

      if (isAuthenticated) {
        next();
        return;
      }

      logger.warn('[Security Alert] Unauthorized attempt to access batch endpoint');
      res.status(401).json({ error: 'Unauthorized' });
    } catch (e) {
      logger.error('Batch Auth Middleware Error', e);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
};
