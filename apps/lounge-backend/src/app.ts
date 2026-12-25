import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { Firestore } from '@google-cloud/firestore';
import { getCollections } from '@rebecca/db';
import { getActivePersona } from '@rebecca/persona';
import type {
  LoungeFirebaseWebConfig,
  LoungeLegalUrlsDto,
  LoungePersonaBranding,
  LoungeRuntimeConfigDto,
} from '@rebecca/types';
import {
  loadLoungeRuntimeConfig,
  type LoungeRuntimeEnvironmentConfig,
} from './config/loungeConfig';
import {
  createLoungeAuthMiddleware,
} from './middleware/loungeAuth';
import type { ILoungeAuthVerifierPort } from './features/auth/ports/loungeAuthVerifier.port';
import { createLoungeBatchAuthMiddleware } from './middleware/loungeBatchAuth';
import {
  createFirebaseIdentityClient,
  FirebaseLoungeAuthVerifier,
} from './features/auth/adapters/firebaseLoungeAuthVerifier.adapter';
import {
  LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
  LocalEmulatorXOAuth2Adapter,
} from './features/auth/adapters/localEmulatorXOAuth2.adapter';
import { XOAuth2HttpAdapter } from './features/auth/adapters/xOAuth2Http.adapter';
import type { ILoungeXOAuth2Port } from './features/auth/ports/loungeXOAuth2.port';
import { LoungeAuthController } from './features/auth/controllers/loungeAuth.controller';
import { createLoungeAuthRouter } from './features/auth/routers/loungeAuth.router';
import {
  LoungeAuthRepository,
  type ILoungeAuthRepository,
} from './features/auth/repositories/loungeAuth.repository';
import {
  LoungeAuthUseCase,
  type ILoungeAuthUseCase,
} from './features/auth/usecases/loungeAuth.usecase';
import { LoungeAccountController } from './features/account/controllers/loungeAccount.controller';
import { createLoungeAccountRouter } from './features/account/routers/loungeAccount.router';
import {
  LoungeAccountRepository,
  type ILoungeAccountRepository,
} from './features/account/repositories/loungeAccount.repository';
import {
  LoungeAccountUseCase,
  type ILoungeAccountUseCase,
} from './features/account/usecases/loungeAccount.usecase';
import { FirestoreBotImageVectorSearchAdapter } from './features/sessions/adapters/firestoreBotImageVectorSearch.adapter';
import { FirestorePublicXMemoryReadAdapter } from './features/sessions/adapters/firestorePublicXMemoryRead.adapter';
import { GeminiLoungeAiAdapter } from './features/sessions/adapters/geminiLoungeAi.adapter';
import { LocalEmulatorLoungeAiAdapter } from './features/sessions/adapters/localEmulatorLoungeAi.adapter';
import type {
  IBotImageAssetSearchPort,
  ILoungeChatPipelinePort,
  ILoungeEmbeddingPort,
  IPublicXMemoryReadPort,
} from './features/sessions/ports/loungeAi.port';
import { LoungeSessionController } from './features/sessions/controllers/loungeSession.controller';
import { createLoungeSessionRouter } from './features/sessions/routers/loungeSession.router';
import {
  LoungeSessionRepository,
  type ILoungeSessionRepository,
} from './features/sessions/repositories/loungeSession.repository';
import {
  LoungeSessionUseCase,
  type ILoungeSessionUseCase,
} from './features/sessions/usecases/loungeSession.usecase';
import {
  BotImageThumbnailMemoryCache,
  GcsBotImageBinaryStorageAdapter,
  InMemoryBotImageBinaryStorageAdapter,
} from './features/gallery/adapters/gcsBotImageBinaryStorage.adapter';
import { LoungeGalleryController } from './features/gallery/controllers/loungeGallery.controller';
import type { IBotImageBinaryStoragePort } from './features/gallery/ports/botImageBinaryStorage.port';
import { createLoungeGalleryRouter } from './features/gallery/routers/loungeGallery.router';
import {
  LoungeGalleryRepository,
  type ILoungeGalleryRepository,
} from './features/gallery/repositories/loungeGallery.repository';
import {
  LoungeGalleryUseCase,
  type ILoungeGalleryUseCase,
} from './features/gallery/usecases/loungeGallery.usecase';
import {
  GcsLoungeAttachmentStorageAdapter,
  InMemoryLoungeAttachmentStorageAdapter,
  LoungeAttachmentMemoryCache,
} from './features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import { LoungeAttachmentController } from './features/attachments/controllers/loungeAttachment.controller';
import type { ILoungeAttachmentStoragePort } from './features/attachments/ports/loungeAttachmentStorage.port';
import { FirestoreLoungeAttachmentRepository } from './features/attachments/repositories/loungeAttachment.repository';
import { createLoungeAttachmentRouter } from './features/attachments/routers/loungeAttachment.router';
import {
  LoungeAttachmentUseCase,
  type ILoungeAttachmentUseCase,
} from './features/attachments/usecases/loungeAttachment.usecase';
import { DisabledLoungeStripeGatewayAdapter } from './features/billing/adapters/disabledLoungeStripeGateway.adapter';
import { LocalTestStripeGatewayAdapter } from './features/billing/adapters/localTestStripeGateway.adapter';
import type { ILoungeStripeGatewayPort } from './features/billing/ports/loungeStripe.port';
import { StripeSdkGatewayAdapter } from './features/billing/adapters/stripeSdkGateway.adapter';
import { LoungeBillingController } from './features/billing/controllers/loungeBilling.controller';
import { LoungeBillingCheckoutRepository } from './features/billing/repositories/loungeBillingCheckout.repository';
import { LoungeBillingQueryRepository } from './features/billing/repositories/loungeBillingQuery.repository';
import { LoungeBillingWebhookRepository } from './features/billing/repositories/loungeBillingWebhook.repository';
import { createLoungeBillingRouter } from './features/billing/routers/loungeBilling.router';
import {
  LoungeBillingUseCase,
  type ILoungeBillingUseCase,
} from './features/billing/usecases/loungeBilling.usecase';
import {
  FirestoreLoungeDreamingStore,
  LoungeDreamingBatchService,
  createLoungeBatchRouter,
} from './features/dreaming/loungeDreaming.service';
import type { TrustedGeoHeaderName } from './utils/clientGeo';
import { extractTraceHeader } from './utils/errors';
import { loungeLogger, toSingleLineLog } from './utils/logger';
import type { TrialHmacKeyring } from './utils/trialGrantHmac';

/**
 * Dependency injection container for wiring the Private Lounge BFF Express application.
 */
export interface LoungeAppDependencies {
  readonly authVerifier: ILoungeAuthVerifierPort;
  readonly authUseCase: ILoungeAuthUseCase;
  readonly accountUseCase: ILoungeAccountUseCase;
  readonly sessionUseCase: ILoungeSessionUseCase;
  readonly galleryUseCase: ILoungeGalleryUseCase;
  readonly attachmentUseCase?: ILoungeAttachmentUseCase;
  readonly billingUseCase?: ILoungeBillingUseCase;
  readonly batchRouter?: Router;
  readonly allowedOrigins: readonly string[];
  readonly appVersion: string;
  readonly disclaimerVersion: number;
  readonly personaBranding: LoungePersonaBranding;
  readonly legalUrls?: LoungeLegalUrlsDto;
  readonly defaultGeoCountryCode: string;
  readonly trustedGeoHeader: TrustedGeoHeaderName;
  readonly firebaseWebConfig?: LoungeFirebaseWebConfig;
  readonly xOAuth2ClientId?: string;
  readonly xOAuth2AuthorizeEndpoint?: string;
  readonly localEmulatorOAuth2?: LocalEmulatorXOAuth2Adapter;
  readonly pkceCookieKeyring?: TrialHmacKeyring;
  readonly phase2EeaEnabled?: boolean;
  readonly allowDefaultGeoFallback: boolean;
  readonly isCloudRun?: boolean;
  readonly noAuth?: boolean;
  readonly nodeEnv?: string;
  readonly authEmulatorHost?: string;
  readonly useEmulators?: boolean;
  readonly billingEnabled?: boolean;
  readonly contactEmail?: string | null;
}

/**
 * Instantiates full production/emulator dependencies backed by Firestore (`10 lounge_* collections`),
 * Firebase Auth, Gemini Flash-Lite + Gemini 3 `search_web`, Stripe SDK `^23.2.0` (test-key enforced outside prod),
 * and `@rebecca/memory` Nightly Batch Dreaming.
 */
export function createProductionLoungeDependencies(
  env: NodeJS.ProcessEnv = {},
  overrides: {
    readonly config?: LoungeRuntimeEnvironmentConfig;
    readonly firestore?: Firestore;
    readonly stripeGateway?: ILoungeStripeGatewayPort;
    readonly authVerifier?: ILoungeAuthVerifierPort;
    readonly attachmentStorage?: ILoungeAttachmentStoragePort;
    readonly botImageStorage?: IBotImageBinaryStoragePort;
  } = {},
): LoungeAppDependencies {
  const config = overrides.config ?? loadLoungeRuntimeConfig(env);

  const firestore =
    overrides.firestore ??
    new Firestore(config.projectId ? { projectId: config.projectId } : undefined);
  const collections = getCollections(firestore);

  const activePersona = getActivePersona(config.activePersonaId);
  const personaBranding: LoungePersonaBranding = {
    displayName: activePersona.metadata.displayName,
    englishName: activePersona.metadata.englishName,
    brandName: activePersona.metadata.lounge.brandName,
    avatarPath: activePersona.metadata.lounge.avatarPath,
    chatIconPath: activePersona.metadata.lounge.chatIconPath,
    emotionAvatarPaths: activePersona.metadata.lounge.emotionAvatarPaths,
  };

  const useEmulators = config.isLocalEmulatorMode && !config.isDeployedEnv;
  const useAuthEmulator = Boolean(config.authEmulatorHost) && !config.isDeployedEnv;
  const useFirestoreEmulator = Boolean(config.firestoreEmulatorHost) && !config.isDeployedEnv;
  const firebaseAuthClient = createFirebaseIdentityClient(
    config.projectId,
    config.firebaseTenantId,
    'lounge-bff-auth',
    config.firebaseServiceAccountId,
  );
  const authVerifier: ILoungeAuthVerifierPort =
    overrides.authVerifier ??
    new FirebaseLoungeAuthVerifier(firebaseAuthClient, useAuthEmulator);
  let xOAuth2Port: ILoungeXOAuth2Port | undefined;
  let effectiveXOAuth2ClientId: string | undefined = config.xOAuth2ClientId;
  let xOAuth2AuthorizeEndpoint: string | undefined;
  let localEmulatorOAuth2: LocalEmulatorXOAuth2Adapter | undefined;
  if (config.xOAuth2ClientId && config.xOAuth2ClientSecret) {
    xOAuth2Port = new XOAuth2HttpAdapter(config.xOAuth2ClientId, config.xOAuth2ClientSecret);
  } else if (useAuthEmulator) {
    localEmulatorOAuth2 = new LocalEmulatorXOAuth2Adapter();
    xOAuth2Port = localEmulatorOAuth2;
    effectiveXOAuth2ClientId = LOCAL_EMULATOR_XOAUTH2_CLIENT_ID;
    xOAuth2AuthorizeEndpoint = `${config.loungePublicOrigin}/api/v1/lounge/auth/x/emulator-authorize`;
  } else if (config.isDeployedEnv) {
    throw new Error(
      'LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required in production, staging, and Cloud Run',
    );
  }

  let aiAdapter: GeminiLoungeAiAdapter | LocalEmulatorLoungeAiAdapter;
  if (config.geminiApiKey) {
    aiAdapter = new GeminiLoungeAiAdapter({
      apiKey: config.geminiApiKey,
      chatModel: config.geminiChatModel,
      searchModel: config.geminiSearchModel,
      dreamingModel: config.geminiDreamingModel,
      embeddingModel: config.geminiEmbeddingModel,
      thinkingLevel: config.geminiThinkingLevel,
      maxOutputTokens: config.geminiMaxOutputTokens,
      activePersonaId: config.activePersonaId,
    });
  } else if (useEmulators) {
    aiAdapter = new LocalEmulatorLoungeAiAdapter();
  } else {
    throw new Error('GEMINI_API_KEY is required outside local emulator mode');
  }

  const embeddingPort: ILoungeEmbeddingPort = aiAdapter;
  const chatPipeline: ILoungeChatPipelinePort = aiAdapter;

  const publicXMemoryPort: IPublicXMemoryReadPort = new FirestorePublicXMemoryReadAdapter(
    firestore,
    collections,
    useFirestoreEmulator,
  );
  const botImageSearchPort: IBotImageAssetSearchPort = new FirestoreBotImageVectorSearchAdapter(
    firestore,
    collections,
    embeddingPort,
    config.imageSimilarityThreshold,
    useFirestoreEmulator,
  );

  let stripeGateway: ILoungeStripeGatewayPort;
  if (overrides.stripeGateway) {
    stripeGateway = overrides.stripeGateway;
  } else if (config.stripeSecretKey) {
    stripeGateway = new StripeSdkGatewayAdapter(config.stripeSecretKey);
  } else if (useEmulators) {
    stripeGateway = new LocalTestStripeGatewayAdapter(config.loungePublicOrigin);
  } else if (!config.billingEnabled) {
    stripeGateway = new DisabledLoungeStripeGatewayAdapter();
  } else {
    throw new Error('STRIPE_SECRET_KEY is required outside local emulator mode');
  }

  const authRepository: ILoungeAuthRepository = new LoungeAuthRepository(
    firestore,
    collections,
    config.trialHmacKeyring,
    firebaseAuthClient,
  );
  const accountRepository: ILoungeAccountRepository = new LoungeAccountRepository(
    firestore,
    collections,
  );
  const sessionRepository: ILoungeSessionRepository = new LoungeSessionRepository(
    firestore,
    collections,
    useFirestoreEmulator,
  );
  const galleryRepository: ILoungeGalleryRepository = new LoungeGalleryRepository(
    firestore,
    collections,
  );

  const billingUseCase = new LoungeBillingUseCase(
    {
      queries: new LoungeBillingQueryRepository(firestore, collections),
      checkout: new LoungeBillingCheckoutRepository(firestore, collections),
      webhooks: new LoungeBillingWebhookRepository(firestore, collections),
    },
    stripeGateway,
    config,
  );

  const dreamingStore = new FirestoreLoungeDreamingStore(firestore, collections);
  const dreamingService = new LoungeDreamingBatchService(
    dreamingStore,
    aiAdapter,
    config.activePersonaId,
    config.isProd ? 4500 : 0,
  );
  const batchAuth = createLoungeBatchAuthMiddleware({
    nodeEnv: config.nodeEnv,
    isCloudRun: config.isCloudRun,
    batchSecretKey: config.batchSecretKey,
    expectedAudience: config.batchOidcAudience,
    expectedServiceAccountEmail: config.batchOidcServiceAccountEmail,
  });
  const geoPolicy = {
    phase2EeaEnabled: config.phase2EeaEnabled,
    allowDefaultGeoFallback: config.allowDefaultGeoFallback,
  };
  let attachmentStorage: ILoungeAttachmentStoragePort;
  if (overrides.attachmentStorage) {
    attachmentStorage = overrides.attachmentStorage;
  } else if (config.attachmentBucketName) {
    attachmentStorage = new GcsLoungeAttachmentStorageAdapter(config.attachmentBucketName);
  } else if (config.isLocalEmulatorMode) {
    attachmentStorage = new InMemoryLoungeAttachmentStorageAdapter();
  } else {
    throw new Error('LOUNGE_ATTACHMENT_BUCKET_NAME is required outside local emulator mode');
  }
  const attachmentRepository = new FirestoreLoungeAttachmentRepository(firestore);
  const attachmentMemoryCache = new LoungeAttachmentMemoryCache();
  const attachmentUseCase = new LoungeAttachmentUseCase(
    attachmentRepository,
    attachmentStorage,
    authRepository,
    attachmentMemoryCache,
    geoPolicy,
  );

  let botImageStorage: IBotImageBinaryStoragePort;
  if (overrides.botImageStorage) {
    botImageStorage = overrides.botImageStorage;
  } else if (config.botImageBucketName) {
    botImageStorage = new GcsBotImageBinaryStorageAdapter(config.botImageBucketName);
  } else if (config.isLocalEmulatorMode) {
    botImageStorage = new InMemoryBotImageBinaryStorageAdapter();
  } else {
    throw new Error('IMAGE_BUCKET_NAME is required outside local emulator mode');
  }
  const botImageThumbnailCache = new BotImageThumbnailMemoryCache();

  return {
    authVerifier,
    authUseCase: new LoungeAuthUseCase(
      authRepository,
      authVerifier,
      config.appVersion,
      config.disclaimerVersion,
      config.globalDailySignupCap,
      geoPolicy,
      xOAuth2Port,
      firebaseAuthClient,
      config.allowedXUserIds,
    ),
    accountUseCase: new LoungeAccountUseCase(
      authRepository,
      accountRepository,
      galleryRepository,
      sessionRepository,
      config.appVersion,
      stripeGateway,
      personaBranding,
      config.disclaimerVersion,
      config.phase2EeaEnabled,
      geoPolicy,
      attachmentUseCase,
    ),
    sessionUseCase: new LoungeSessionUseCase(
      sessionRepository,
      authRepository,
      accountRepository,
      galleryRepository,
      embeddingPort,
      publicXMemoryPort,
      chatPipeline,
      botImageSearchPort,
      config.disclaimerVersion,
      config.globalDailyTurnCap,
      geoPolicy,
      attachmentUseCase,
    ),
    galleryUseCase: new LoungeGalleryUseCase(
      galleryRepository,
      authRepository,
      geoPolicy,
      botImageStorage,
      botImageThumbnailCache,
      {
        allowedBucketName: config.botImageBucketName,
        forbiddenBucketName: config.attachmentBucketName,
        allowAnyBucketForLocalEmulator: config.isLocalEmulatorMode,
      },
    ),
    attachmentUseCase,
    billingUseCase,
    batchRouter: createLoungeBatchRouter(dreamingService, batchAuth),
    allowedOrigins: config.corsAllowedOrigins,
    appVersion: config.appVersion,
    disclaimerVersion: config.disclaimerVersion,
    personaBranding,
    legalUrls: config.legalUrls,
    defaultGeoCountryCode: config.defaultGeoCountryCode,
    trustedGeoHeader: config.trustedGeoHeader,
    firebaseWebConfig: config.firebaseWebConfig,
    ...(effectiveXOAuth2ClientId ? { xOAuth2ClientId: effectiveXOAuth2ClientId } : {}),
    ...(xOAuth2AuthorizeEndpoint ? { xOAuth2AuthorizeEndpoint } : {}),
    ...(localEmulatorOAuth2 ? { localEmulatorOAuth2 } : {}),
    pkceCookieKeyring: config.trialHmacKeyring,
    phase2EeaEnabled: config.phase2EeaEnabled,
    allowDefaultGeoFallback: config.allowDefaultGeoFallback,
    isCloudRun: config.isCloudRun,
    noAuth: config.noAuth,
    nodeEnv: config.nodeEnv,
    authEmulatorHost: config.authEmulatorHost,
    useEmulators: useAuthEmulator,
    billingEnabled: config.billingEnabled,
    contactEmail: config.contactEmail,
  };
}

/**
 * Constructs a configured Express 5 BFF application for `/api/v1/lounge/*`.
 * Mounts Stripe webhooks using `express.raw` BEFORE `express.json()` and global rate limiting.
 */
export function createLoungeApp(deps: LoungeAppDependencies): Express {
  const app = express();
  app.set('trust proxy', 1);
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
    }),
  );
  // Prevent browser or proxy caching on all /api/v1/lounge/* responses including early parser/rate-limit rejections.
  app.use('/api/v1/lounge', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const trustedGeoHeader = deps.trustedGeoHeader;
  const billingController = deps.billingUseCase
    ? new LoungeBillingController(
        deps.billingUseCase,
        deps.defaultGeoCountryCode,
        trustedGeoHeader,
      )
    : null;

  // CRITICAL: Stripe webhooks require unparsed raw body bytes BEFORE express.json() and global IP rate limiting.
  if (billingController) {
    app.post(
      '/api/v1/lounge/webhooks/stripe',
      express.raw({ type: 'application/json', limit: '256kb' }),
      (req: Request, res: Response) => billingController.handleWebhook(req, res),
    );
  }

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

  app.get('/api/v1/lounge/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'lounge-backend',
      version: deps.appVersion,
    });
  });

  const isNonDeployedEmulatorConfig =
    deps.useEmulators === true &&
    deps.nodeEnv !== 'production' &&
    deps.nodeEnv !== 'staging' &&
    !deps.isCloudRun;

  app.get('/api/v1/lounge/config', (_req: Request, res: Response) => {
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
        ? { production: deps.nodeEnv === 'production' || deps.nodeEnv === 'staging' || Boolean(deps.isCloudRun) }
        : {}),
      ...(deps.phase2EeaEnabled !== undefined
        ? { phase2EeaEnabled: deps.phase2EeaEnabled }
        : {}),
      ...(deps.billingEnabled !== undefined ? { billingEnabled: deps.billingEnabled } : {}),
      ...(deps.contactEmail !== undefined ? { contactEmail: deps.contactEmail } : {}),
    };
    res.status(200).json(configPayload);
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
  app.use('/api/v1/lounge/account', createLoungeAccountRouter(accountController, requireAuth));
  app.use('/api/v1/lounge/session', createLoungeSessionRouter(sessionController, requireAuth));
  app.use('/api/v1/lounge/gallery', createLoungeGalleryRouter(galleryController, requireAuth));
  if (deps.attachmentUseCase) {
    const attachmentController = new LoungeAttachmentController(
      deps.attachmentUseCase,
      deps.defaultGeoCountryCode,
      trustedGeoHeader,
    );
    app.use(
      '/api/v1/lounge/attachments',
      createLoungeAttachmentRouter(attachmentController, requireAuth),
    );
  }

  if (billingController) {
    app.use('/api/v1/lounge/billing', createLoungeBillingRouter(billingController, requireAuth));
  }
  if (deps.batchRouter) {
    app.use('/api/v1/lounge/batch', deps.batchRouter);
  }

  // Express error boundary catching malformed JSON / oversized payloads and unexpected middleware failures
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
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
