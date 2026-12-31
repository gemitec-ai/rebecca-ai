import cors from 'cors';
import express, {
  Router,
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { LoungeRuntimeConfigDto } from '@rebecca/types';
import { createLoungeAuthMiddleware } from './middleware/loungeAuth';
import { createLoungeEdgeSecretMiddleware } from './middleware/loungeEdgeAuth';
import { LoungeAuthController } from './features/auth/controllers/loungeAuth.controller';
import { createLoungeAuthRouter } from './features/auth/routers/loungeAuth.router';
import { LoungeAccountController } from './features/account/controllers/loungeAccount.controller';
import { createLoungeAccountRouter } from './features/account/routers/loungeAccount.router';
import { LoungeSessionController } from './features/sessions/controllers/loungeSession.controller';
import { createLoungeSessionRouter } from './features/sessions/routers/loungeSession.router';
import { LoungeGalleryController } from './features/gallery/controllers/loungeGallery.controller';
import { createLoungeGalleryRouter } from './features/gallery/routers/loungeGallery.router';
import { LoungeAttachmentController } from './features/attachments/controllers/loungeAttachment.controller';
import { createLoungeAttachmentRouter } from './features/attachments/routers/loungeAttachment.router';
import { LoungeAnnouncementController } from './features/announcements/controllers/loungeAnnouncement.controller';
import { createLoungeAnnouncementRouter } from './features/announcements/routers/loungeAnnouncement.router';
import { LoungeBillingController } from './features/billing/controllers/loungeBilling.controller';
import { createLoungeBillingRouter } from './features/billing/routers/loungeBilling.router';
import { extractTraceHeader, handleLoungeControllerError } from './utils/errors';
import { loungeLogger, toSingleLineLog } from './utils/logger';
import {
  createProductionLoungeDependencies,
  type LoungeAppDependencies,
} from './loungeDependencies.helpers';

export { createProductionLoungeDependencies, type LoungeAppDependencies };

/**
 * Mounts a feature router inside an isolated Security Zone that applies `requireAuth` once
 * to every sub-route without shadowing disabled public endpoints or `/batch`.
 */
function mountAuthenticatedLoungeZone(
  app: Express,
  mountPath: string,
  requireAuth: RequestHandler,
  subRouter: Router,
): void {
  const zone = Router();
  zone.use(requireAuth);
  zone.use(subRouter);
  app.use(mountPath, zone);
}

/**
 * Constructs a configured Express 5 BFF application for `/api/v1/lounge/*`.
 * Mounts Stripe webhooks using `express.raw` BEFORE `express.json()` and global rate limiting.
 */
export function createLoungeApp(deps: LoungeAppDependencies): Express {
  const app = express();
  app.set('trust proxy', deps.trustProxyHops ?? 1);
  app.use(helmet());
  app.use(
    cors({
      origin: (requestOrigin, callback) => {
        if (!requestOrigin || deps.allowedOrigins.includes(requestOrigin)) {
          callback(null, true);
          return;
        }
        loungeLogger.warn('Rejected CORS request from disallowed origin', {
          origin: toSingleLineLog(requestOrigin),
        });
        callback(null, false);
      },
      credentials: true,
      exposedHeaders: ['Retry-After'],
    }),
  );
  // Prevent browser or proxy caching on all /api/v1/lounge/* and /internal/lounge/* responses.
  app.use(
    ['/api/v1/lounge', '/internal/lounge'],
    function loungeNoStoreMiddleware(_req: Request, res: Response, next: NextFunction): void {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
  );

  const trustedGeoHeader = deps.trustedGeoHeader;
  const billingController = deps.billingUseCase
    ? new LoungeBillingController(
        deps.billingUseCase,
        deps.defaultGeoCountryCode,
        trustedGeoHeader,
      )
    : null;

  // CRITICAL: Stripe webhooks require unparsed raw body bytes BEFORE express.json(), edge auth, and global IP rate limiting.
  if (billingController) {
    app.post(
      '/api/v1/lounge/webhooks/stripe',
      express.raw({ type: 'application/json', limit: '256kb' }),
      (req: Request, res: Response) => billingController.handleWebhook(req, res),
    );
  }

  app.get('/api/v1/lounge/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'lounge-backend',
      version: deps.appVersion,
    });
  });

  if (deps.batchRouter) {
    app.use('/api/v1/lounge/batch', express.json({ limit: '256kb' }), deps.batchRouter);
  }
  if (deps.internalAdminRouter) {
    app.use('/internal/lounge', express.json({ limit: '256kb' }), deps.internalAdminRouter);
  }

  // Enforce opt-in edge shared secret BEFORE global express.json() and IP rate limiting
  // so unauthorized direct-origin hits consume zero body parsing or rate-limit quota.
  // (Stripe webhooks, health, batch OIDC, and internal admin OIDC bypass this check above.)
  app.use(
    '/api/v1/lounge',
    createLoungeEdgeSecretMiddleware({
      secret: deps.edgeSharedSecret,
      previousSecret: deps.edgeSharedSecretPrevious,
      headerName: deps.edgeSecretHeaderName,
    }),
  );

  app.use(express.json({ limit: '256kb' }));
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1500,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );

  const requireAuth = createLoungeAuthMiddleware({
    verifier: deps.authVerifier,
    noAuth: deps.noAuth,
    nodeEnv: deps.nodeEnv,
    isCloudRun: deps.isCloudRun,
    authEmulatorHost: deps.authEmulatorHost,
  });

  const isNonDeployedEmulatorConfig =
    deps.useEmulators === true &&
    deps.nodeEnv !== 'production' &&
    deps.nodeEnv !== 'staging' &&
    !deps.isCloudRun;

  app.get('/api/v1/lounge/config', async (req: Request, res: Response) => {
    const traceHeader = extractTraceHeader(req);
    try {
      const capStatus = await deps.authUseCase.getDailySignupCapStatus();
      const configPayload: LoungeRuntimeConfigDto = {
        appVersion: deps.appVersion,
        disclaimerVersion: deps.disclaimerVersion,
        persona: deps.personaBranding,
        ...(deps.legalUrls ? { legalUrls: deps.legalUrls } : {}),
        ...(deps.firebaseWebConfig ? { firebase: deps.firebaseWebConfig } : {}),
        ...(deps.xOAuth2ClientId ? { xOAuth2ClientId: deps.xOAuth2ClientId } : {}),
        ...(isNonDeployedEmulatorConfig && deps.xOAuth2AuthorizeEndpoint
          ? { xOAuth2AuthorizeEndpoint: deps.xOAuth2AuthorizeEndpoint }
          : {}),
        ...(deps.useEmulators !== undefined ? { useEmulators: deps.useEmulators } : {}),
        ...(deps.nodeEnv !== undefined
          ? {
              production:
                deps.nodeEnv === 'production' ||
                deps.nodeEnv === 'staging' ||
                Boolean(deps.isCloudRun),
            }
          : {}),
        ...(deps.phase2EeaEnabled !== undefined
          ? { phase2EeaEnabled: deps.phase2EeaEnabled }
          : {}),
        ...(deps.billingEnabled !== undefined ? { billingEnabled: deps.billingEnabled } : {}),
        ...(deps.newPurchasesPaused !== undefined
          ? { newPurchasesPaused: deps.newPurchasesPaused }
          : {}),
        dailySignupCapReached: capStatus.dailySignupCapReached,
        signupsPaused: capStatus.signupsPaused,
        ...(deps.contactEmail !== undefined ? { contactEmail: deps.contactEmail } : {}),
      };
      res.status(200).json(configPayload);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /api/v1/lounge/config', traceHeader);
    }
  });

  const enableLocalEmulatorAuthorize =
    Boolean(deps.localEmulatorOAuth2) && isNonDeployedEmulatorConfig;
  const isProductionRuntime =
    deps.nodeEnv === 'production' || deps.nodeEnv === 'staging' || Boolean(deps.isCloudRun);
  const pkceConfig =
    deps.xOAuth2ClientId && deps.pkceCookieKeyring
      ? {
          clientId: deps.xOAuth2ClientId,
          ...(enableLocalEmulatorAuthorize && deps.xOAuth2AuthorizeEndpoint
            ? { authorizeEndpoint: deps.xOAuth2AuthorizeEndpoint }
            : {}),
          keyring: deps.pkceCookieKeyring,
          isProduction: isProductionRuntime,
          geoPolicy: {
            phase2EeaEnabled: Boolean(deps.phase2EeaEnabled),
            allowDefaultGeoFallback: deps.allowDefaultGeoFallback,
          },
        }
      : undefined;
  const authController = new LoungeAuthController(
    deps.authUseCase,
    deps.defaultGeoCountryCode,
    trustedGeoHeader,
    deps.allowedOrigins,
    enableLocalEmulatorAuthorize ? deps.localEmulatorOAuth2 : undefined,
    pkceConfig,
  );
  const accountController = new LoungeAccountController(
    deps.accountUseCase,
    deps.defaultGeoCountryCode,
    trustedGeoHeader,
  );
  const sessionController = new LoungeSessionController(
    deps.sessionUseCase,
    deps.defaultGeoCountryCode,
    trustedGeoHeader,
  );
  const galleryController = new LoungeGalleryController(
    deps.galleryUseCase,
    deps.defaultGeoCountryCode,
    trustedGeoHeader,
  );

  app.use(
    '/api/v1/lounge/auth',
    createLoungeAuthRouter(authController, requireAuth, { enableLocalEmulatorAuthorize }),
  );
  mountAuthenticatedLoungeZone(
    app,
    '/api/v1/lounge/account',
    requireAuth,
    createLoungeAccountRouter(accountController),
  );
  mountAuthenticatedLoungeZone(
    app,
    '/api/v1/lounge/session',
    requireAuth,
    createLoungeSessionRouter(sessionController),
  );
  mountAuthenticatedLoungeZone(
    app,
    '/api/v1/lounge/gallery',
    requireAuth,
    createLoungeGalleryRouter(galleryController),
  );
  if (deps.attachmentUseCase) {
    const attachmentController = new LoungeAttachmentController(
      deps.attachmentUseCase,
      deps.defaultGeoCountryCode,
      trustedGeoHeader,
    );
    mountAuthenticatedLoungeZone(
      app,
      '/api/v1/lounge/attachments',
      requireAuth,
      createLoungeAttachmentRouter(attachmentController),
    );
  }

  if (deps.announcementUseCase) {
    const announcementController = new LoungeAnnouncementController(
      deps.announcementUseCase,
      deps.defaultGeoCountryCode,
      trustedGeoHeader,
    );
    mountAuthenticatedLoungeZone(
      app,
      '/api/v1/lounge/announcements',
      requireAuth,
      createLoungeAnnouncementRouter(announcementController),
    );
  }

  if (billingController) {
    mountAuthenticatedLoungeZone(
      app,
      '/api/v1/lounge/billing',
      requireAuth,
      createLoungeBillingRouter(billingController),
    );
  }

  // Express error boundary catching malformed JSON / oversized payloads and unexpected middleware failures
  app.use(function loungeGlobalErrorBoundary(
    err: unknown,
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (res.headersSent) {
      next(err);
      return;
    }
    const traceHeader = extractTraceHeader(req);
    const bodyErrType =
      typeof err === 'object' && err !== null && 'type' in err
        ? (err as { type?: unknown }).type
        : undefined;
    const bodyErrStatus =
      typeof err === 'object' && err !== null && 'status' in err
        ? (err as { status?: unknown }).status
        : undefined;
    if (err instanceof SyntaxError && bodyErrType === 'entity.parse.failed') {
      loungeLogger.warn(
        'Rejected malformed JSON payload',
        { path: toSingleLineLog(req.path) },
        traceHeader,
      );
      res.status(400).json({ error: 'Malformed JSON request body' });
      return;
    }
    if (bodyErrType === 'entity.too.large' || bodyErrStatus === 413) {
      loungeLogger.warn(
        'Rejected oversized request payload',
        { path: toSingleLineLog(req.path) },
        traceHeader,
      );
      res.status(413).json({ error: 'Request payload too large' });
      return;
    }
    const normalized =
      err instanceof Error ? err : new Error('Unhandled Express middleware failure', { cause: err });
    loungeLogger.error(
      'Unhandled Express middleware error',
      normalized,
      { path: toSingleLineLog(req.path) },
      traceHeader,
    );
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
