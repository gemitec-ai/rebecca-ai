import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import { LoungeAuthController } from '../controllers/loungeAuth.controller';

/**
 * Mounts `/auth/x/authorize`, `/auth/x/exchange`, optional local-only `/auth/x/emulator-authorize`,
 * `/auth/signup`, `/auth/login`, and `/auth/logout` routes.
 */
export function createLoungeAuthRouter(
  controller: LoungeAuthController,
  requireAuth: (req: LoungeAuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>,
  options?: { readonly enableLocalEmulatorAuthorize?: boolean },
): Router {
  const router = Router();
  const oauthExchangeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const authSessionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
  });
  if (options?.enableLocalEmulatorAuthorize === true) {
    router.get('/x/emulator-authorize', oauthExchangeLimiter, (req: Request, res: Response) =>
      controller.authorizeLocalEmulatorXOAuth2(req, res),
    );
  }
  router.post('/x/authorize', oauthExchangeLimiter, (req: Request, res: Response) =>
    controller.startXOAuth2Authorize(req, res),
  );
  router.post('/x/exchange', oauthExchangeLimiter, (req: Request, res: Response) =>
    controller.exchangeXOAuth2Code(req, res),
  );
  router.post('/signup', authSessionLimiter, (req: Request, res: Response) =>
    controller.signUp(req, res),
  );
  router.post('/login', authSessionLimiter, (req: Request, res: Response) =>
    controller.login(req, res),
  );
  router.post('/logout', requireAuth, (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.logout(req, res),
  );
  return router;
}
