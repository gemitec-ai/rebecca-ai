import { Router, type Request, type Response } from 'express';
import type { LoungeAnnouncementController } from '../controllers/loungeAnnouncement.controller';

/**
 * Constructs Express router for authenticated Private Lounge announcement endpoints.
 */
export function createLoungeAnnouncementRouter(
  controller: LoungeAnnouncementController,
): Router {
  const router = Router();
  router.get('/', (req: Request, res: Response) => controller.listAnnouncements(req, res));
  router.get('/unread', (req: Request, res: Response) =>
    controller.listUnreadAnnouncements(req, res),
  );
  router.post('/read', (req: Request, res: Response) =>
    controller.markAnnouncementsReadBatch(req, res),
  );
  router.post('/:id/read', (req: Request, res: Response) =>
    controller.markAnnouncementRead(req, res),
  );
  return router;
}
