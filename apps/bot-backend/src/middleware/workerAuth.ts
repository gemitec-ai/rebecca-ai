import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyServerToServerAuth } from './authUtils';
import type { ServerAuthMiddlewareConfig } from './batchAuth';
import { logger } from '../utils/logger';

/**
 * Creates Express middleware authenticating requests to Cloud Tasks worker endpoints
 * via verified Google OIDC token (or local-only shared secret outside deployed cloud runtimes).
 */
export const createWorkerAuthMiddleware = (
  authConfig: ServerAuthMiddlewareConfig,
): RequestHandler => {
  return async function workerAuthMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const isAuthenticated = await verifyServerToServerAuth(
        req,
        authConfig.workerUrl,
        authConfig.batchSecret,
        'x-worker-secret',
        authConfig.serviceAccountEmail,
        authConfig.isDeployedCloudRuntime,
      );

      if (isAuthenticated) {
        next();
        return;
      }

      logger.warn('[Security Alert] Unauthorized attempt to access worker endpoint');
      res.status(401).json({ error: 'Unauthorized' });
    } catch (e) {
      logger.error('Worker Auth Middleware Error', e);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
};
