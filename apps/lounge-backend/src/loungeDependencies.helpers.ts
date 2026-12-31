/**
 * @fileoverview Dependency injection container and production/emulator factory for the Private Lounge BFF.
 */

import { Firestore } from '@google-cloud/firestore';
import { getCollections } from '@rebecca/db';
import { getActivePersona } from '@rebecca/persona';
import type {
  LoungeFirebaseWebConfig,
  LoungeLegalUrlsDto,
  LoungePersonaBranding,
} from '@rebecca/types';
import {
  loadLoungeRuntimeConfig,
  type LoungeRuntimeEnvironmentConfig,
} from './config/loungeConfig';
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
import {
  LoungeAuthRepository,
  type ILoungeAuthRepository,
} from './features/auth/repositories/loungeAuth.repository';
import {
  LoungeAuthUseCase,
  type ILoungeAuthUseCase,
} from './features/auth/usecases/loungeAuth.usecase';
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
import type { IBotImageBinaryStoragePort } from './features/gallery/ports/botImageBinaryStorage.port';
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
import type { ILoungeAttachmentStoragePort } from './features/attachments/ports/loungeAttachmentStorage.port';
import { FirestoreLoungeAttachmentRepository } from './features/attachments/repositories/loungeAttachment.repository';
import {
  LoungeAttachmentUseCase,
  type ILoungeAttachmentUseCase,
} from './features/attachments/usecases/loungeAttachment.usecase';
import { DisabledLoungeStripeGatewayAdapter } from './features/billing/adapters/disabledLoungeStripeGateway.adapter';
import { LocalTestStripeGatewayAdapter } from './features/billing/adapters/localTestStripeGateway.adapter';
import type { ILoungeStripeGatewayPort } from './features/billing/ports/loungeStripe.port';
import { StripeSdkGatewayAdapter } from './features/billing/adapters/stripeSdkGateway.adapter';
import { LoungeBillingCheckoutRepository } from './features/billing/repositories/loungeBillingCheckout.repository';
import { LoungeBillingQueryRepository } from './features/billing/repositories/loungeBillingQuery.repository';
import { LoungeBillingWebhookRepository } from './features/billing/repositories/loungeBillingWebhook.repository';
import {
  LoungeBillingUseCase,
  type ILoungeBillingUseCase,
} from './features/billing/usecases/loungeBilling.usecase';
import {
  LoungeDreamingBatchService,
  FirestoreLoungeDreamingStore,
  createLoungeBatchRouter,
} from './features/dreaming/loungeDreaming.service';
import { LoungeAnnouncementRepository } from './features/announcements/repositories/loungeAnnouncement.repository';
import {
  LoungeAnnouncementUseCase,
  type ILoungeAnnouncementUseCase,
} from './features/announcements/usecases/loungeAnnouncement.usecase';
import { LoungeInternalAdminController } from './features/internalAdmin/controllers/loungeInternalAdmin.controller';
import { LoungeInternalAdminRepository } from './features/internalAdmin/repositories/loungeInternalAdmin.repository';
import { createLoungeInternalAdminRouter } from './features/internalAdmin/routers/loungeInternalAdmin.router';
import { LoungeInternalAdminUseCase } from './features/internalAdmin/usecases/loungeInternalAdmin.usecase';
import type { TrustedGeoHeaderName } from './utils/clientGeo';
import type { TrialHmacKeyring } from './utils/trialGrantHmac';

import type { Router } from 'express';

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
  readonly announcementUseCase?: ILoungeAnnouncementUseCase;
  readonly billingUseCase?: ILoungeBillingUseCase;
  readonly batchRouter?: Router;
  readonly internalAdminRouter?: Router;
  readonly allowedOrigins: readonly string[];
  readonly appVersion: string;
  readonly disclaimerVersion: number;
  readonly personaBranding: LoungePersonaBranding;
  readonly legalUrls?: LoungeLegalUrlsDto;
  readonly defaultGeoCountryCode: string;
  readonly trustedGeoHeader: TrustedGeoHeaderName;
  readonly edgeSharedSecret?: string;
  readonly edgeSharedSecretPrevious?: string;
  readonly edgeSecretHeaderName?: string;
  readonly trustProxyHops?: number;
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
  readonly newPurchasesPaused?: boolean;
  readonly contactEmail?: string | null;
}

/**
 * Instantiates full production/emulator dependencies backed by Firestore (`15 lounge_* collections`),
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
      faqEmbeddingModel: config.faqEmbeddingModel,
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
  const announcementRepository = new LoungeAnnouncementRepository(firestore, collections);
  const announcementUseCase = new LoungeAnnouncementUseCase(
    announcementRepository,
    authRepository,
    geoPolicy,
  );
  const internalAdminRepository = new LoungeInternalAdminRepository(firestore, collections);
  const internalAdminUseCase = new LoungeInternalAdminUseCase(
    internalAdminRepository,
    stripeGateway,
  );
  const internalAdminController = new LoungeInternalAdminController(internalAdminUseCase);
  const internalAdminRouter = createLoungeInternalAdminRouter(internalAdminController, batchAuth);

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
      announcementUseCase,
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
    announcementUseCase,
    billingUseCase,
    batchRouter: createLoungeBatchRouter(dreamingService, batchAuth),
    internalAdminRouter,
    allowedOrigins: config.corsAllowedOrigins,
    appVersion: config.appVersion,
    disclaimerVersion: config.disclaimerVersion,
    personaBranding,
    legalUrls: config.legalUrls,
    defaultGeoCountryCode: config.defaultGeoCountryCode,
    trustedGeoHeader: config.trustedGeoHeader,
    ...(config.edgeSharedSecret !== undefined ? { edgeSharedSecret: config.edgeSharedSecret } : {}),
    ...(config.edgeSharedSecretPrevious !== undefined
      ? { edgeSharedSecretPrevious: config.edgeSharedSecretPrevious }
      : {}),
    edgeSecretHeaderName: config.edgeSecretHeaderName,
    trustProxyHops: config.trustProxyHops,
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
    newPurchasesPaused: config.newPurchasesPaused,
    contactEmail: config.contactEmail,
  };
}
