import fs from 'node:fs';
import path from 'node:path';
import { Firestore } from '@google-cloud/firestore';
import type { Response } from 'express';
import request from 'supertest';
import { getCollections } from '@rebecca/db';
import type { LoungeUserDoc } from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import {
  assertSafeStripeKeyConfiguration,
  loadLoungeRuntimeConfig,
  loadTrialHmacKeyring,
  resolveDisclaimerVersion,
  resolveLoungeAppVersion,
} from '../../src/config/loungeConfig';
import {
  assertActiveLoungeUserStatus,
  requireActiveGeoEligibleUser,
  requireActiveLoungeUser,
} from '../../src/domain/loungeAccessPolicy';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthController } from '../../src/features/auth/controllers/loungeAuth.controller';
import {
  LoungeAuthRepository,
  type ILoungeAuthRepository,
} from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { LoungeSessionRepository } from '../../src/features/sessions/repositories/loungeSession.repository';
import { parseAndValidateSendMessageRequest } from '../../src/features/sessions/validators/loungeSession.validator';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../src/middleware/loungeAuth';
import { resolveClientGeo } from '../../src/utils/clientGeo';
import {
  extractTraceHeader,
  handleLoungeControllerError,
  LoungeAuthError,
  LoungeForbiddenError,
  LoungeHttpError,
  LoungeUpstreamUnavailableError,
  normalizePaginationLimit,
  normalizePaginationPage,
  normalizePaginationQuery,
  parsePaginationCursor,
} from '../../src/utils/errors';
import { normalizeIanaTimezoneOrDefault } from '../../src/utils/locale';
import { loungeLogger, toSingleLineLog } from '../../src/utils/logger';
import { createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';
import { buildFakeLoungeAppDeps } from '../helpers/loungeAppHarness.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-bff-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
      }),
    }),
  }),
}));

const createValidConsent = createValidLoungeConsent;
const buildFakeDeps = buildFakeLoungeAppDeps;

describe('Private Lounge Quota Guards, Boundary Helpers & Access Policies', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects exhausted quota (429), validates boundary helpers, and throws 501 on skeleton stubs', async () => {
    const quotaDeps = buildFakeDeps({
      subscription: {
        uid: 'uid_test_001',
        tier: 'FREE',
        status: 'ACTIVE',
        dailyTurnQuota: 5,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 0,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-22T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-23T00:00:00.000Z',
        currentPeriodEnd: '2026-12-22T00:00:00.000Z',
        trialTicketUsed: false,
        cancelAtPeriodEnd: false,
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    });
    const app = createLoungeApp(quotaDeps.deps);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'a'.repeat(300 * 1024) })
      ).status,
    ).toBe(413);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'こんにちは' })
      ).status,
    ).toBe(429);

    // Preferences validation + account/subscription error contracts
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({})
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ timezone: '   ' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send([])
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send([])
      ).status,
    ).toBe(400);

    const canceledSubApp = createLoungeApp(
      buildFakeDeps({
        subscription: {
          uid: 'uid_test_001',
          tier: 'FREE',
          status: 'CANCELED',
          dailyTurnQuota: 5,
          dailyRemainingTurns: 3,
          purchasedRemainingTurns: 0,
          remainingChatTurns: 3,
          earliestLotExpiresAt: null,
          lastDailyResetAt: '2026-11-22T00:00:00.000Z',
          lastQuotaResetTimezone: 'Asia/Tokyo',
          nextDailyResetAt: '2026-11-23T00:00:00.000Z',
          currentPeriodEnd: '2026-12-22T00:00:00.000Z',
          trialTicketUsed: false,
          cancelAtPeriodEnd: false,
          updatedAt: '2026-11-22T12:00:00.000Z',
        },
      }).deps,
    );
    expect(
      (
        await request(canceledSubApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hi' })
      ).status,
    ).toBe(201);

    const noSubApp = createLoungeApp(buildFakeDeps({ subscription: null }).deps);
    expect(
      (await request(noSubApp).get('/api/v1/lounge/account').set('Authorization', 'Bearer valid-token'))
        .status,
    ).toBe(404);
    expect(
      (
        await request(noSubApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hi' })
      ).status,
    ).toBe(404);

    // Suspended user on /account and /account/preferences
    const suspendedAccountApp = createLoungeApp(
      buildFakeDeps({
        user: {
          uid: 'uid_test_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Suspended User',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'SUSPENDED',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          disclaimerConsent: createValidConsent(),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        },
      }).deps,
    );
    expect(
      (
        await request(suspendedAccountApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(suspendedAccountApp)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ language: 'en' })
      ).status,
    ).toBe(403);

    // Unified pagination & cursor parameter boundary cases
    expect(normalizePaginationLimit(1)).toBe(1);
    expect(normalizePaginationLimit(100)).toBe(100);
    expect(normalizePaginationLimit(101)).toBe(100);
    expect(() => normalizePaginationLimit(['1'])).toThrow(/positive integer/);
    expect(normalizePaginationPage(undefined)).toBe(1);
    expect(normalizePaginationPage('2')).toBe(2);
    expect(() => normalizePaginationPage(0)).toThrow(/positive integer/);
    expect(() => normalizePaginationPage(1.5)).toThrow(/positive integer/);
    expect(() => normalizePaginationPage(['1'])).toThrow(/positive integer/);
    expect(parsePaginationCursor('  cursor_1  ')).toBe('cursor_1');
    expect(parsePaginationCursor('   ')).toBeUndefined();
    expect(() => parsePaginationCursor(['bad'])).toThrow(/single string/);
    expect(normalizePaginationQuery({ page: '2', limit: '50', cursor: ' msg_20 ' })).toEqual({
      page: 2,
      limit: 50,
      cursor: 'msg_20',
    });
    expect(normalizePaginationQuery(undefined, 12)).toEqual({
      page: 1,
      limit: 12,
    });

    // Production runtime config, Stripe live-key guard, Geo-IP phase gating, and architectural invariants
    expect(resolveLoungeAppVersion({ APP_VERSION: '2.0.0' })).toBe('v2.0.0');
    expect(resolveDisclaimerVersion({})).toBe(1);
    expect(resolveDisclaimerVersion({ LOUNGE_DISCLAIMER_VERSION: '3' })).toBe(3);
    expect(() => resolveDisclaimerVersion({ DISCLAIMER_VERSION: 'invalid' })).toThrow(
      /Invalid disclaimer version/,
    );
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: 'sk_live_forbidden',
      }),
    ).toThrow(/Refusing live Stripe key/);
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'test',
        STRIPE_PUBLISHABLE_KEY: 'pk_live_forbidden',
      }),
    ).toThrow(/Refusing live Stripe key/);
    expect(() =>
      assertSafeStripeKeyConfiguration({
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: 'sk_live_allowed_only_in_prod',
      }),
    ).not.toThrow();

    expect(resolveClientGeo({ 'x-client-country': 'jp' })).toMatchObject({
      countryCode: 'JP',
      currency: 'JPY',
      isEeaResident: false,
      hasTrustedGeoHeader: true,
    });
    expect(resolveClientGeo({ 'x-client-country': 'DE' })).toMatchObject({
      countryCode: 'DE',
      isEeaResident: true,
      hasTrustedGeoHeader: true,
    });
    expect(
      resolveClientGeo(
        { 'x-client-country': 'US' },
        { existingPreferredCurrency: 'JPY' },
      ).currency,
    ).toBe('JPY');

    // Static architecture invariants: config isolation, zero direct process.env leakage, and zero heuristic AI regexes
    const srcRoot = path.resolve(__dirname, '../../src');
    const collectTsFiles = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? collectTsFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
      });
    const srcFiles = collectTsFiles(srcRoot);
    const configImporters = srcFiles
      .filter((filePath) => fs.readFileSync(filePath, 'utf8').includes('config/loungeConfig'))
      .map((filePath) => path.relative(srcRoot, filePath).replace(/\\/g, '/'))
      .sort();
    expect(configImporters).toEqual(['index.ts', 'loungeDependencies.helpers.ts']);

    const processEnvUsers = srcFiles
      .filter((filePath) => /\bprocess\.env\b/.test(fs.readFileSync(filePath, 'utf8')))
      .map((filePath) => path.relative(srcRoot, filePath).replace(/\\/g, '/'))
      .sort();
    expect(processEnvUsers).toEqual(['index.ts']);

    const sessionAiSource = srcFiles
      .filter((filePath) => filePath.includes(`${path.sep}features${path.sep}sessions${path.sep}`))
      .map((filePath) => fs.readFileSync(filePath, 'utf8'))
      .join('\n');
    expect(sessionAiSource).not.toMatch(/classifyEmotionByHeuristics/);
    expect(sessionAiSource).not.toContain('search|news|調べ|検索|天気');

    const fullProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      GCP_PROJECT_ID: 'demo-rebecca-lounge-prod',
      CORS_ALLOWED_ORIGINS: 'https://a.example.com, https://b.example.com',
      LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
      FIREBASE_WEB_API_KEY: 'web-api-key',
      FIREBASE_WEB_APP_ID: '1:12345:web:abcdef',
      LOUNGE_FIREBASE_TENANT_ID: 'lounge-tenant',
      LOUNGE_TRIAL_HMAC_SECRET_V1: 'prod-test-secret-v1',
      LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
      LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
      STRIPE_SECRET_KEY: 'sk_live_prod_secret',
      STRIPE_WEBHOOK_SECRET: 'whsec_prod_secret',
      STRIPE_PRICE_TRIAL_JPY: 'price_prod_trial_jpy',
      STRIPE_PRICE_CHARGE_JPY: 'price_prod_charge_jpy',
      STRIPE_PRICE_STANDARD_JPY: 'price_prod_standard_jpy',
      STRIPE_PRICE_TRIAL_USD: 'price_prod_trial_usd',
      STRIPE_PRICE_CHARGE_USD: 'price_prod_charge_usd',
      STRIPE_PRICE_STANDARD_USD: 'price_prod_standard_usd',
      GEMINI_API_KEY: 'prod-gemini-key',
      LOUNGE_X_OAUTH2_CLIENT_ID: 'prod-x-oauth2-cid',
      LOUNGE_X_OAUTH2_CLIENT_SECRET: 'prod-x-oauth2-csecret',
      LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
      IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
    };
    const prodConfig = loadLoungeRuntimeConfig(fullProdEnv);
    const prodDeps = createProductionLoungeDependencies({}, { config: prodConfig });
    expect(prodDeps.allowedOrigins).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(prodDeps.disclaimerVersion).toBe(1);
    expect(prodDeps.personaBranding.brandName).toBe('Rebecca Private Lounge');
    expect(prodDeps.legalUrls?.tosUrl).toBe('https://rebecca-ai.net/tos');
    expect(() =>
      createProductionLoungeDependencies({}, { config: { ...prodConfig, geminiApiKey: undefined } }),
    ).toThrow(/GEMINI_API_KEY is required/);
    expect(() =>
      createProductionLoungeDependencies({}, { config: { ...prodConfig, stripeSecretKey: undefined } }),
    ).toThrow(/STRIPE_SECRET_KEY is required/);
    expect(() =>
      createProductionLoungeDependencies(
        {},
        { config: { ...prodConfig, xOAuth2ClientId: undefined, xOAuth2ClientSecret: undefined } },
      ),
    ).toThrow(/LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/);

    const firestore = new Firestore({ projectId: 'demo-rebecca-lounge' });
    const collections = getCollections(firestore);
    const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
    const authRepo = new LoungeAuthRepository(firestore, collections, keyring, {
      revokeRefreshTokens: jest.fn(),
      deleteUser: jest.fn(),
    });
    const accountRepo = new LoungeAccountRepository(firestore, collections);
    const sessionRepo = new LoungeSessionRepository(firestore, collections);
    const galleryRepo = new LoungeGalleryRepository(firestore, collections);

    await expect(authRepo.findUserByUid('')).rejects.toThrow(/must not be empty/);
    await expect(authRepo.findUserByXUserId('  ')).rejects.toThrow(/must not be empty/);
    expect(normalizePaginationLimit(50)).toBe(50);

    // Send-message boundary validation
    expect(() => parseAndValidateSendMessageRequest([])).toThrow(/JSON object/);
    expect(() => parseAndValidateSendMessageRequest({ content: 123 })).toThrow(/must be a string/);
    expect(() => parseAndValidateSendMessageRequest({ content: '   ' })).toThrow(/must not be empty/);
    void accountRepo;
    void sessionRepo;
    void galleryRepo;

    expect(() => requireLoungeIdentity({} as LoungeAuthenticatedRequest)).toThrow(
      /Authenticated user identity is required/,
    );

    const authController = new LoungeAuthController(
      quotaDeps.deps.authUseCase,
      'JP',
      'x-client-country',
    );
    const mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;
    await authController.logout({ headers: {} } as unknown as LoungeAuthenticatedRequest, mockRes);

    // Upstream AI unavailability maps to HTTP 503 with WARNING severity (never 500 ERROR fatigue)
    const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
    warnSpy.mockClear();
    errorSpy.mockClear();
    const upstreamRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;
    handleLoungeControllerError(
      upstreamRes,
      new LoungeUpstreamUnavailableError('AI temporarily overloaded', 503),
      'POST /session/messages',
    );
    expect(upstreamRes.status).toHaveBeenCalledWith(503);
    expect(upstreamRes.json).toHaveBeenCalledWith({
      error: 'AI temporarily overloaded',
      code: 'AI_TEMPORARILY_UNAVAILABLE',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
    expect(toSingleLineLog('hello\r\nforged')).toBe('hello forged');

    // Phase 1 Geo-IP blocking (GEO_BLOCKED) & strict header requirement (GEO_UNAVAILABLE) + Non-EEA clause
    const phase1GeoApp = createLoungeApp(
      buildFakeDeps({ user: null, phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
    );
    const geoUnavailableSignup = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent(1) });
    expect(geoUnavailableSignup.status).toBe(403);
    expect(geoUnavailableSignup.body.code).toBe('GEO_UNAVAILABLE');

    const eeaBlockedSignup = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .set('x-client-country', 'DE')
      .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent(1) });
    expect(eeaBlockedSignup.status).toBe(403);
    expect(eeaBlockedSignup.body.code).toBe('GEO_BLOCKED');

    const missingNonEeaConsent = await request(phase1GeoApp)
      .post('/api/v1/lounge/auth/signup')
      .set('x-client-country', 'JP')
      .send({
        idToken: 'valid-token',
        disclaimerConsent: { ...createValidConsent(1), agreedToNonEeaEligibility: false },
      });
    expect(missingNonEeaConsent.status).toBe(400);

    const strictChatApp = createLoungeApp(
      buildFakeDeps({ phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
    );
    const geoBlockedChat = await request(strictChatApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .set('x-client-country', 'FR')
      .send({ content: 'hello' });
    expect(geoBlockedChat.status).toBe(403);
    expect(geoBlockedChat.body.code).toBe('GEO_BLOCKED');

    // GET /session & GET /session/messages also enforce Phase 1 geo restriction consistently
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);

    // Account summary, preferences, re-consent, and Gallery enforce Phase 1 geo restriction; withdrawal/logout stay accessible
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({ language: 'en' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .post('/api/v1/lounge/account/consent')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({ disclaimerConsent: createValidConsent(1) })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .get('/api/v1/lounge/gallery')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(strictChatApp)
          .post('/api/v1/lounge/auth/logout')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(204);
    expect(
      (
        await request(strictChatApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'DE')
          .send({
            confirmedIrreversibleDeletion: true,
            confirmedNoRefundForRemainingTurns: true,
          })
      ).status,
    ).toBe(204);

    // Strict 1:1 uid <-> xUserId invariant rejects mismatched token claims on login and session routes (403)
    const mismatchApp = createLoungeApp(buildFakeDeps({ tokenXUserId: '999999' }).deps);
    expect(
      (
        await request(mismatchApp)
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(mismatchApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(mismatchApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'hello' })
      ).status,
    ).toBe(403);

    // Post-commit unlockGalleryItem & incrementDailySearchCount failures are fault-isolated (no turn compensation)
    const postCommitFake = buildFakeDeps({
      matchedImage: {
        assetId: 'bot_img_fail_unlock',
        imageUrl: 'assets/bot_fail.webp',
        caption: 'Portal portrait',
      },
      failUnlockGallery: true,
      failIncrementSearch: true,
      usedWebSearch: true,
    });
    const postCommitRes = await request(createLoungeApp(postCommitFake.deps))
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'search weather please' });
    expect(postCommitRes.status).toBe(201);
    expect(postCommitRes.body.remainingChatTurns).toBe(23);
    expect(postCommitFake.getDownstreamCallCounts().compensateCallCount).toBe(0);

    // Failed signUp / failed sendMessage release reserved global daily circuit-breaker counters
    const capRollbackFake = buildFakeDeps({
      user: null,
      globalDailySignupCap: 1,
    });
    const capApp = createLoungeApp(capRollbackFake.deps);
    expect(
      (
        await request(capApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'bad-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(401);
    expect(
      (
        await request(capApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(201);
    const secondCapFake = buildFakeDeps({
      user: null,
      tokenUid: 'uid_test_002',
      tokenXUserId: '100002',
      globalDailySignupCap: 1,
    });
    const secondCapApp = createLoungeApp(secondCapFake.deps);
    expect(
      (
        await request(secondCapApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(201);
    await expect(
      secondCapFake.deps.authUseCase.signUpWithX({
        idToken: 'valid-token',
        disclaimerConsent: createValidConsent(),
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    // Separate zero-cap instance rejects new registration immediately with 429
    const zeroCapApp = createLoungeApp(
      buildFakeDeps({
        user: null,
        tokenUid: 'uid_test_003',
        tokenXUserId: '100003',
        globalDailySignupCap: 0,
      }).deps,
    );
    expect(
      (
        await request(zeroCapApp)
          .post('/api/v1/lounge/auth/signup')
          .send({ idToken: 'valid-token', disclaimerConsent: createValidConsent() })
      ).status,
    ).toBe(429);

    const turnCapRollbackFake = buildFakeDeps({
      failAppendMessage: true,
      globalDailyTurnCap: 1,
    });
    await expect(
      turnCapRollbackFake.deps.sessionUseCase.sendMessage('uid_test_001', '100001', { content: 'fail once' }),
    ).rejects.toThrow(/aborted/);
    expect(turnCapRollbackFake.getDownstreamCallCounts().compensateCallCount).toBe(1);

    // Error boundary checks on 502 masking
    const errRes = await request(
      createLoungeApp({
        ...quotaDeps.deps,
        galleryUseCase: {
          async listGallery() {
            throw new LoungeHttpError(502, 'Internal upstream failure detail');
          },
          async getGalleryImage() {
            throw new LoungeHttpError(502, 'Internal upstream failure detail');
          },
        },
      }),
    )
      .get('/api/v1/lounge/gallery')
      .set('Authorization', 'Bearer valid-token')
      .set('x-cloud-trace-context', 'trace123/span1;o=1');
    expect(errRes.status).toBe(502);
    expect(errRes.body).toEqual({ error: 'Internal server error' });
    expect(
      extractTraceHeader({
        headers: { 'x-cloud-trace-context': 'trace123/span1;o=1\r\ninjected' },
      } as unknown as Parameters<typeof extractTraceHeader>[0]),
    ).toBe('trace123/span1;o=1 injected');
  });

  describe('loungeAccessPolicy & locale timezone normalization', () => {
    function buildActiveUserDoc(overrides: Partial<LoungeUserDoc> = {}): LoungeUserDoc {
      return {
        uid: 'uid_policy_001',
        xUserId: 'x_policy_001',
        xHandle: 'policy_user',
        displayName: 'Policy User',
        avatarUrl: 'https://example.com/avatar.png',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        isEeaResident: false,
        disclaimerConsent: createValidConsent(),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastLoginAt: '2026-01-01T00:00:00.000Z',
        coreProfile: { preferences: ['coffee'] },
        ...overrides,
      };
    }

    it('normalizeIanaTimezoneOrDefault validates IANA timezones and falls back cleanly', () => {
      expect(normalizeIanaTimezoneOrDefault('  America/New_York  ', 'Asia/Tokyo')).toBe(
        'America/New_York',
      );
      expect(normalizeIanaTimezoneOrDefault('   ', 'Asia/Tokyo')).toBe('Asia/Tokyo');
      expect(normalizeIanaTimezoneOrDefault('Invalid/Zone', 'UTC')).toBe('UTC');
    });

    it('enforces 401 missing, 403 suspended, 403 geo blocks, and active pass-through', async () => {
      const activeUser = buildActiveUserDoc();
      const suspendedUser = buildActiveUserDoc({ status: 'SUSPENDED' });
      const eeaUser = buildActiveUserDoc({ isEeaResident: true });

      expect(() => assertActiveLoungeUserStatus(null)).toThrow(LoungeAuthError);
      expect(() =>
        assertActiveLoungeUserStatus(suspendedUser, { inactiveMessage: 'Custom inactive' }),
      ).toThrow('Custom inactive');
      expect(assertActiveLoungeUserStatus(activeUser)).toEqual(activeUser);

      const readerFor = (
        user: LoungeUserDoc | null,
      ): Pick<ILoungeAuthRepository, 'findUserByUid'> => ({
        async findUserByUid() {
          return user;
        },
      });

      await expect(requireActiveLoungeUser(readerFor(null), 'uid_1')).rejects.toMatchObject({
        statusCode: 401,
      });
      await expect(
        requireActiveGeoEligibleUser(
          readerFor(eeaUser),
          'uid_1',
          {
            countryCode: 'JP',
            isEeaResident: false,
            currency: 'JPY',
            hasTrustedGeoHeader: true,
          },
          { phase2EeaEnabled: false, allowDefaultGeoFallback: false },
        ),
      ).rejects.toThrow(LoungeForbiddenError);

      const verified = await requireActiveGeoEligibleUser(
        readerFor(activeUser),
        'uid_1',
        {
          countryCode: 'JP',
          isEeaResident: false,
          currency: 'JPY',
          hasTrustedGeoHeader: true,
        },
        { phase2EeaEnabled: false, allowDefaultGeoFallback: false },
      );
      expect(verified.uid).toBe('uid_policy_001');
    });

    it('separates Auth Emulator exposure from Firestore-only hybrid emulator mode', () => {
      const firestoreOnlyConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_WEB_API_KEY: 'web-api-key',
        FIREBASE_WEB_APP_ID: '1:12345:web:abcdef',
        STRIPE_SECRET_KEY: 'sk_test_dummy',
        GEMINI_API_KEY: 'gemini-test-key',
      });
      const hybridDeps = createProductionLoungeDependencies({}, { config: firestoreOnlyConfig });
      expect(hybridDeps.useEmulators).toBe(false);

      const dualEmulatorConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      });
      const authEmuDeps = createProductionLoungeDependencies({}, { config: dualEmulatorConfig });
      expect(authEmuDeps.useEmulators).toBe(true);
    });
  });
});
