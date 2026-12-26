import { Router, type Response } from 'express';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeAttachmentController } from '../controllers/loungeAttachment.controller';

/**
 * Registers `/attachments` BFF proxy routes. Caller must mount this router inside an authenticated Security Zone.
 */
export function createLoungeAttachmentRouter(controller: LoungeAttachmentController): Router {
  const router = Router();
  router.get('/:attachmentId/image', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getAttachmentImage(req, res),
  );
  return router;
}
