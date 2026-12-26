import { Router, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeBillingController } from '../controllers/loungeBilling.controller';

/**
 * Registers `/api/v1/lounge/billing/*` REST routes with a dedicated billing rate-limit tier
 * layered inside the global limiter. Caller must mount this router inside an authenticated Security Zone.
 */
export function createLoungeBillingRouter(controller: LoungeBillingController): Router {
  const router = Router();
  const billingRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  });
  router.use(billingRateLimiter);
  router.get('/catalog', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getCatalog(req, res),
  );
  router.post('/checkout', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.createCheckout(req, res),
  );
  router.post('/checkout/verify', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.verifyCheckout(req, res),
  );
  router.post('/portal', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.createPortal(req, res),
  );
  router.get('/subscription', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getSubscription(req, res),
  );
  router.post('/subscription/resume', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.resumeSubscription(req, res),
  );
  router.post('/eu-withdrawal', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.withdrawEu(req, res),
  );
  router.get('/orders', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.listOrders(req, res),
  );
  router.get('/orders/:chargeId/receipt', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getReceipt(req, res),
  );
  return router;
}
