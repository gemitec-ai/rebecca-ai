import { Router, type Response } from 'express';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeAccountController } from '../controllers/loungeAccount.controller';

/**
 * Registers `/account` routes. Caller must mount this router inside an authenticated Security Zone.
 */
export function createLoungeAccountRouter(controller: LoungeAccountController): Router {
  const router = Router();
  router.get('/', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getSummary(req, res),
  );
  router.patch('/preferences', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.updatePreferences(req, res),
  );
  router.post('/consent', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.updateConsent(req, res),
  );
  router.delete('/', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.deleteAccount(req, res),
  );
  return router;
}
