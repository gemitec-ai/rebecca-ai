import { Router } from 'express';
import type { Firestore } from '@google-cloud/firestore';
import { LoungeAdminController } from './controller';
import { LoungeAdminRepository } from './repository';
import { LoungeAdminUseCase } from './usecase';

/**
 * Initializes the Admin Dashboard Private Lounge feature module (`accounts` + `announcements`).
 */
export function initializeLoungeAdminModule(firestore: Firestore): Router {
  const router = Router();
  const repo = new LoungeAdminRepository(firestore);
  const useCase = new LoungeAdminUseCase(repo);
  const controller = new LoungeAdminController(useCase);

  router.get('/users', controller.listUsers.bind(controller));
  router.get('/users/:uid', controller.getUserDetail.bind(controller));
  router.post('/users/:uid/suspend', controller.suspendUser.bind(controller));
  router.post('/users/:uid/unsuspend', controller.unsuspendUser.bind(controller));

  router.get('/announcements', controller.listAnnouncements.bind(controller));
  router.post('/announcements', controller.createAnnouncement.bind(controller));
  router.patch('/announcements/:id', controller.updateAnnouncement.bind(controller));
  router.delete('/announcements/:id', controller.deleteAnnouncement.bind(controller));

  return router;
}
