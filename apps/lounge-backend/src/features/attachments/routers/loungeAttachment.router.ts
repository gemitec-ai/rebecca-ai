import { Router, type NextFunction, type Response } from 'express';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeAttachmentController } from '../controllers/loungeAttachment.controller';

/**
 * Mounts `/attachments` BFF proxy routes strictly behind verified Firebase authentication.
 */
export function createLoungeAttachmentRouter(
  controller: LoungeAttachmentController,
  requireAuth: (req: LoungeAuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>,
): Router {
  const router = Router();
  router.get(
    '/:attachmentId/image',
    requireAuth,
    (req: LoungeAuthenticatedRequest, res: Response) =>
      controller.getAttachmentImage(req, res),
  );
  return router;
}
