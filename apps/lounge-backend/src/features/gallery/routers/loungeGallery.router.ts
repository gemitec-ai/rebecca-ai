import { Router, type Response } from 'express';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeGalleryController } from '../controllers/loungeGallery.controller';

/**
 * Registers `/gallery` routes. Caller must mount this router inside an authenticated Security Zone.
 */
export function createLoungeGalleryRouter(controller: LoungeGalleryController): Router {
  const router = Router();
  router.get('/', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.listGallery(req, res),
  );
  router.get('/:assetId/image', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getGalleryImage(req, res),
  );
  return router;
}
