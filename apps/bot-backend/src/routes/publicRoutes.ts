/**
 * @fileoverview Express router configuring public API endpoints for the bot backend.
 */

import { Router } from 'express';
import { AppDependencies } from '../types';
import { PublicSupportController } from '../features/support/publicController';
import type { PublicSupportConfig } from '../features/support/types';

/**
 * Creates and mounts rate-limited public API routes with injected support configuration.
 * Stripe webhooks (`/api/v1/webhooks/stripe`) are mounted directly in the composition root
 * prior to `publicRateLimiter` so Stripe retry bursts are never throttled with 429.
 */
export const createPublicRoutes = (
  deps: AppDependencies,
  supportConfig: PublicSupportConfig,
  controller?: PublicSupportController,
): Router => {
  const router = Router();
  const supportController = controller ?? new PublicSupportController(deps, supportConfig);

  router.get('/support/verify-session', supportController.verifySession);
  router.get('/support/credits', supportController.getCredits);
  router.get('/support/plans', supportController.getSupportPlans);
  router.get('/support/rewards/download', supportController.downloadReward);

  return router;
};
