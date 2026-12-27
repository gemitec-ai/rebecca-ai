import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { LoungeInternalAdminController } from '../controllers/loungeInternalAdmin.controller';

/**
 * Constructs Express router for OIDC-protected internal admin suspension endpoints.
 */
export function createLoungeInternalAdminRouter(
  controller: LoungeInternalAdminController,
  batchAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(batchAuth);
  router.post('/users/:uid/suspend', (req: Request, res: Response) =>
    controller.suspendUser(req, res),
  );
  router.post('/users/:uid/unsuspend', (req: Request, res: Response) =>
    controller.unsuspendUser(req, res),
  );
  return router;
}
