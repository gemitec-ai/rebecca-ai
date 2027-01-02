import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import request from 'supertest';
import type { LoungeUserDoc } from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import {
  assertSafeStripeKeyConfiguration,
  loadLoungeRuntimeConfig,
  resolveDisclaimerVersion,
  resolveLoungeAppVersion,
} from '../../src/config/loungeConfig';
import {
  assertActiveLoungeUserStatus,
  requireActiveGeoEligibleUser,
  requireActiveLoungeUser,
} from '../../src/domain/loungeAccessPolicy';
import { LoungeAuthController } from '../../src/features/auth/controllers/loungeAuth.controller';
import type { ILoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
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

const FULL_PROD_ENV: NodeJS.ProcessEnv = {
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

function buildUserDoc(overrides: Partial<LoungeUserDoc> = {}): LoungeUserDoc {
  return {
    uid: 'uid_test_001',
    xUserId: '100001',
    xHandle: '@user_001',
    displayName: 'Test User',
    avatarUrl: 'assets/gemitec_icon.svg',
    status: 'ACTIVE',
    language: 'ja',
    timezone: 'Asia/Tokyo',
    onboardingCompleted: true,
    isEeaResident: false,
    disclaimerConsent: createValidLoungeConsent(),
    createdAt: '2026-11-22T12:00:05.000Z',
    updatedAt: '2026-11-22T12:00:05.000Z',
    lastLoginAt: '2026-11-22T12:00:05.000Z',
    ...overrides,
  };
}

describe('Private Lounge Quota Guards, Boundary Helpers & Access Policies', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('quota, payload, subscription, and preference guards', () => {
    it('rejects oversized body (413) and exhausted turn quota (429)', async () => {
      const app = createLoungeApp(
        buildFakeLoungeAppDeps({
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
        }).deps,
      );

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
    });

    it.each([
      { method: 'patch' as const, path: '/api/v1/lounge/account/preferences', body: {} },
      { method: 'patch' as const, path: '/api/v1/lounge/account/preferences', body: { timezone: '   ' } },
      { method: 'patch' as const, path: '/api/v1/lounge/account/preferences', body: [] },
      { method: 'delete' as const, path: '/api/v1/lounge/account', body: [] },
    ])('rejects malformed $method $path body with 400', async ({ method, path: routePath, body }) => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);
      const res = await request(app)[method](routePath).set('Authorization', 'Bearer valid-token').send(body);
      expect(res.status).toBe(400);
    });

    it('allows CANCELED FREE tier users to spend remaining turns and returns 404 when subscription is missing', async () => {
      const canceledApp = createLoungeApp(
        buildFakeLoungeAppDeps({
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
          await request(canceledApp)
            .post('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer valid-token')
            .send({ content: 'hi' })
        ).status,
      ).toBe(201);

      const noSubApp = createLoungeApp(buildFakeLoungeAppDeps({ subscription: null }).deps);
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
    });

    it('allows SUSPENDED accounts on account summary and language updates while blocking DELETING (403)', async () => {
      const suspendedApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: buildUserDoc({ status: 'SUSPENDED' }) }).deps,
      );
      const deletingApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: buildUserDoc({ status: 'DELETING' }) }).deps,
      );

      expect(
        (await request(suspendedApp).get('/api/v1/lounge/account').set('Authorization', 'Bearer valid-token'))
          .status,
      ).toBe(200);
      expect(
        (
          await request(suspendedApp)
            .patch('/api/v1/lounge/account/preferences')
            .set('Authorization', 'Bearer valid-token')
            .send({ language: 'en' })
        ).status,
      ).toBe(200);
      expect(
        (await request(deletingApp).get('/api/v1/lounge/account').set('Authorization', 'Bearer valid-token'))
          .status,
      ).toBe(403);
    });
  });

  describe('pagination, validators, config helpers, and error masking', () => {
    it('normalizes pagination limits, pages, and cursors to valid defaults and bounds', () => {
      expect(normalizePaginationLimit(1)).toBe(1);
      expect(normalizePaginationLimit(100)).toBe(100);
      expect(normalizePaginationLimit(101)).toBe(100);
      expect(normalizePaginationPage(undefined)).toBe(1);
      expect(normalizePaginationPage('2')).toBe(2);
      expect(parsePaginationCursor('  cursor_1  ')).toBe('cursor_1');
      expect(parsePaginationCursor('   ')).toBeUndefined();
      expect(normalizePaginationQuery({ page: '2', limit: '50', cursor: ' msg_20 ' })).toEqual({
        page: 2,
        limit: 50,
        cursor: 'msg_20',
      });
      expect(normalizePaginationQuery(undefined, 12)).toEqual({ page: 1, limit: 12 });
    });

    it('rejects malformed pagination limits, pages, and cursors fail-fast', () => {
      expect(() => normalizePaginationLimit(['1'])).toThrow(/positive integer/);
      expect(() => normalizePaginationPage(0)).toThrow(/positive integer/);
      expect(() => normalizePaginationPage(1.5)).toThrow(/positive integer/);
      expect(() => normalizePaginationPage(['1'])).toThrow(/positive integer/);
      expect(() => parsePaginationCursor(['bad'])).toThrow(/single string/);
    });

    it('resolves app/disclaimer versions, Stripe guards, and geo helper defaults', () => {
      expect(resolveLoungeAppVersion({ APP_VERSION: '2.0.0' })).toBe('v2.0.0');
      expect(resolveDisclaimerVersion({})).toBe(1);
      expect(resolveDisclaimerVersion({ LOUNGE_DISCLAIMER_VERSION: '3' })).toBe(3);
      expect(() => resolveDisclaimerVersion({ DISCLAIMER_VERSION: 'invalid' })).toThrow(
        /Invalid disclaimer version/,
      );
      expect(() =>
        assertSafeStripeKeyConfiguration({ NODE_ENV: 'development', STRIPE_SECRET_KEY: 'sk_live_forbidden' }),
      ).toThrow(/Refusing live Stripe key/);
      expect(() =>
        assertSafeStripeKeyConfiguration({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_live_prod' }),
      ).not.toThrow();
      expect(resolveClientGeo({ 'x-client-country': 'US' }, { existingPreferredCurrency: 'JPY' }).currency).toBe(
        'JPY',
      );
    });

    it('validates sendMessage payloads and requires authenticated identity in middleware', () => {
      expect(() => parseAndValidateSendMessageRequest([])).toThrow(/JSON object/);
      expect(() => parseAndValidateSendMessageRequest({ content: 123 })).toThrow(/must be a string/);
      expect(() => parseAndValidateSendMessageRequest({ content: '   ' })).toThrow(/must not be empty/);
      expect(() => requireLoungeIdentity({} as LoungeAuthenticatedRequest)).toThrow(
        /Authenticated user identity is required/,
      );
    });

    it('maps upstream AI 503 errors to WARNING logs with Retry-After: 3 and exposes header via CORS', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        setHeader: jest.fn(),
      } as unknown as Response;

      handleLoungeControllerError(
        res,
        new LoungeUpstreamUnavailableError('AI temporarily overloaded', 503),
        'POST /session/messages',
      );

      expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '3');
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'AI temporarily overloaded',
        code: 'AI_TEMPORARILY_UNAVAILABLE',
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();

      const non503Res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        setHeader: jest.fn(),
      } as unknown as Response;
      handleLoungeControllerError(non503Res, new Error('Unexpected'), 'GET /session');
      expect(non503Res.setHeader).not.toHaveBeenCalled();

      const fake = buildFakeLoungeAppDeps();
      const allowedOrigin = fake.deps.allowedOrigins[0] ?? 'http://localhost:4300';
      const corsRes = await request(createLoungeApp(fake.deps))
        .get('/api/v1/lounge/health')
        .set('Origin', allowedOrigin);
      expect(corsRes.headers['access-control-expose-headers']).toContain('Retry-After');
    });

    it('returns 401 when logout controller lacks identity, sanitizes CRLF logs, and masks 502 details', async () => {
      const fake = buildFakeLoungeAppDeps();
      const ctrl = new LoungeAuthController(fake.deps.authUseCase, 'JP', 'x-client-country');
      const mockRes = { status: jest.fn().mockReturnThis(), json: jest.fn(), send: jest.fn() } as unknown as Response;
      await ctrl.logout({ headers: {} } as unknown as LoungeAuthenticatedRequest, mockRes);
      expect(mockRes.status).toHaveBeenCalledWith(401);

      expect(toSingleLineLog('hello\r\nforged')).toBe('hello forged');
      expect(
        extractTraceHeader({
          headers: { 'x-cloud-trace-context': 'trace123/span1;o=1\r\ninjected' },
        } as unknown as Parameters<typeof extractTraceHeader>[0]),
      ).toBe('trace123/span1;o=1 injected');

      const errRes = await request(
        createLoungeApp({
          ...fake.deps,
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
    });
  });

  describe('Phase 1 geo gating, 1:1 uid/xUserId invariant, and architectural invariants', () => {
    it('enforces config isolation, process.env centralization, and zero heuristic AI regexes in src', () => {
      const srcRoot = path.resolve(__dirname, '../../src');
      const collectTsFiles = (dir: string): string[] =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = path.join(dir, entry.name);
          return entry.isDirectory() ? collectTsFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
        });
      const srcFiles = collectTsFiles(srcRoot);

      expect(
        srcFiles
          .filter((f) => fs.readFileSync(f, 'utf8').includes('config/loungeConfig'))
          .map((f) => path.relative(srcRoot, f).replace(/\\/g, '/'))
          .sort(),
      ).toEqual(['index.ts', 'loungeDependencies.helpers.ts']);

      expect(
        srcFiles
          .filter((f) => /\bprocess\.env\b/.test(fs.readFileSync(f, 'utf8')))
          .map((f) => path.relative(srcRoot, f).replace(/\\/g, '/'))
          .sort(),
      ).toEqual(['index.ts']);

      const sessionAiSource = srcFiles
        .filter((f) => f.includes(`${path.sep}features${path.sep}sessions${path.sep}`))
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join('\n');
      expect(sessionAiSource).not.toMatch(/classifyEmotionByHeuristics/);
      expect(sessionAiSource).not.toContain('search|news|調べ|検索|天気');
    });

    it('wires production dependencies and fails fast when Gemini, Stripe, or OAuth2 secrets are missing', () => {
      const prodConfig = loadLoungeRuntimeConfig(FULL_PROD_ENV);
      const prodDeps = createProductionLoungeDependencies({}, { config: prodConfig });

      expect(prodDeps.allowedOrigins).toEqual(['https://a.example.com', 'https://b.example.com']);
      expect(prodDeps.personaBranding.brandName).toBe('Rebecca Private Lounge');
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
    });

    it('blocks missing/EEA geo headers on signup and rejects unchecked Non-EEA consent', async () => {
      const app = createLoungeApp(
        buildFakeLoungeAppDeps({ user: null, phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
      );

      const noGeo = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .send({ idToken: 'valid-token', disclaimerConsent: createValidLoungeConsent(1) });
      expect(noGeo.status).toBe(403);
      expect(noGeo.body.code).toBe('GEO_UNAVAILABLE');

      const eea = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({ idToken: 'valid-token', disclaimerConsent: createValidLoungeConsent(1) });
      expect(eea.status).toBe(403);
      expect(eea.body.code).toBe('GEO_BLOCKED');

      const missingClause = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'valid-token',
          disclaimerConsent: { ...createValidLoungeConsent(1), agreedToNonEeaEligibility: false },
        });
      expect(missingClause.status).toBe(400);
    });

    it.each([
      { method: 'get' as const, path: '/api/v1/lounge/session', expected: 403 },
      { method: 'get' as const, path: '/api/v1/lounge/session/messages', expected: 403 },
      { method: 'post' as const, path: '/api/v1/lounge/session/messages', body: { content: 'hi' }, expected: 403 },
      { method: 'get' as const, path: '/api/v1/lounge/account', expected: 403 },
      { method: 'patch' as const, path: '/api/v1/lounge/account/preferences', body: { language: 'en' }, expected: 403 },
      { method: 'post' as const, path: '/api/v1/lounge/account/consent', body: { disclaimerConsent: createValidLoungeConsent(1) }, expected: 403 },
      { method: 'get' as const, path: '/api/v1/lounge/gallery', expected: 403 },
      { method: 'post' as const, path: '/api/v1/lounge/auth/logout', expected: 204 },
      {
        method: 'delete' as const,
        path: '/api/v1/lounge/account',
        body: { confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true },
        expected: 204,
      },
    ])('applies Phase 1 EEA geo policy on $method $path -> $expected', async (route) => {
      const app = createLoungeApp(
        buildFakeLoungeAppDeps({ phase2EeaEnabled: false, allowDefaultGeoFallback: false }).deps,
      );
      const req = request(app)[route.method](route.path)
        .set('Authorization', 'Bearer valid-token')
        .set('x-client-country', 'DE');
      if (route.body) {
        req.send(route.body);
      }
      const res = await req;
      expect(res.status).toBe(route.expected);
      if (route.expected === 403) {
        expect(res.body.code).toBe('GEO_BLOCKED');
      }
    });

    it('rejects mismatched uid <-> xUserId token claims with 403 across login and session routes', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ tokenXUserId: '999999' }).deps);

      expect(
        (await request(app).post('/api/v1/lounge/auth/login').send({ idToken: 'valid-token' })).status,
      ).toBe(403);
      expect(
        (await request(app).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token')).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer valid-token')
            .send({ content: 'hello' })
        ).status,
      ).toBe(403);
    });

    it('fault-isolates post-commit unlockGalleryItem and incrementDailySearchCount failures without refunding turn', async () => {
      const fake = buildFakeLoungeAppDeps({
        matchedImage: {
          assetId: 'bot_img_fail_unlock',
          imageUrl: 'assets/bot_fail.webp',
          caption: 'Portal portrait',
        },
        failUnlockGallery: true,
        failIncrementSearch: true,
        usedWebSearch: true,
      });
      const res = await request(createLoungeApp(fake.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'search weather please' });

      expect(res.status).toBe(201);
      expect(res.body.remainingChatTurns).toBe(23);
      expect(fake.getDownstreamCallCounts().compensateCallCount).toBe(0);
    });

    it('fault-isolates post-commit countUnlockedGalleryItems failure while still returning unlockedGalleryItem without count', async () => {
      const warnSpy = jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
      try {
        const fake = buildFakeLoungeAppDeps({
          matchedImage: {
            assetId: 'bot_img_count_fail',
            imageUrl: 'assets/bot_count_fail.webp',
            caption: 'Count fail portrait',
          },
          failCountUnlockedGallery: true,
        });
        const res = await request(createLoungeApp(fake.deps))
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'show portrait' });

        expect(res.status).toBe(201);
        expect(res.body.unlockedGalleryItem?.assetId).toBe('bot_img_count_fail');
        expect(res.body.galleryUnlockedCount).toBeUndefined();
        expect(fake.getDownstreamCallCounts().compensateCallCount).toBe(0);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('count'),
          expect.objectContaining({ uid: 'uid_test_001' }),
          undefined,
        );
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('enforces daily signup cap rollbacks on failed auth and compensates failed sendMessage turns', async () => {
      const capApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: null, globalDailySignupCap: 1 }).deps,
      );
      expect(
        (
          await request(capApp)
            .post('/api/v1/lounge/auth/signup')
            .send({ idToken: 'bad-token', disclaimerConsent: createValidLoungeConsent() })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(capApp)
            .post('/api/v1/lounge/auth/signup')
            .send({ idToken: 'valid-token', disclaimerConsent: createValidLoungeConsent() })
        ).status,
      ).toBe(201);

      const zeroCapApp = createLoungeApp(
        buildFakeLoungeAppDeps({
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
            .send({ idToken: 'valid-token', disclaimerConsent: createValidLoungeConsent() })
        ).status,
      ).toBe(429);

      const turnFailFake = buildFakeLoungeAppDeps({ failAppendMessage: true, globalDailyTurnCap: 1 });
      await expect(
        turnFailFake.deps.sessionUseCase.sendMessage('uid_test_001', '100001', { content: 'fail once' }),
      ).rejects.toThrow(/aborted/);
      expect(turnFailFake.getDownstreamCallCounts().compensateCallCount).toBe(1);
    });
  });

  describe('loungeAccessPolicy & locale timezone normalization', () => {
    it('normalizes valid IANA timezones and falls back on blank or invalid inputs', () => {
      expect(normalizeIanaTimezoneOrDefault('  America/New_York  ', 'Asia/Tokyo')).toBe(
        'America/New_York',
      );
      expect(normalizeIanaTimezoneOrDefault('   ', 'Asia/Tokyo')).toBe('Asia/Tokyo');
      expect(normalizeIanaTimezoneOrDefault('Invalid/Zone', 'UTC')).toBe('UTC');
    });

    it('enforces 401 missing, 403 suspended, 403 geo blocks, and active pass-through', async () => {
      const activeUser = buildUserDoc();
      const suspendedUser = buildUserDoc({ status: 'SUSPENDED' });
      const eeaUser = buildUserDoc({ isEeaResident: true });
      const readerFor = (user: LoungeUserDoc | null): Pick<ILoungeAuthRepository, 'findUserByUid'> => ({
        async findUserByUid() {
          return user;
        },
      });
      const jpGeo = {
        countryCode: 'JP',
        isEeaResident: false,
        currency: 'JPY' as const,
        hasTrustedGeoHeader: true,
      };
      const policy = { phase2EeaEnabled: false, allowDefaultGeoFallback: false };

      expect(() => assertActiveLoungeUserStatus(null)).toThrow(LoungeAuthError);
      expect(() =>
        assertActiveLoungeUserStatus(suspendedUser, { inactiveMessage: 'Custom inactive' }),
      ).toThrow('Custom inactive');
      expect(assertActiveLoungeUserStatus(activeUser)).toEqual(activeUser);
      await expect(requireActiveLoungeUser(readerFor(null), 'uid_1')).rejects.toMatchObject({
        statusCode: 401,
      });
      await expect(
        requireActiveGeoEligibleUser(readerFor(eeaUser), 'uid_1', jpGeo, policy),
      ).rejects.toThrow(LoungeForbiddenError);
      expect(
        (await requireActiveGeoEligibleUser(readerFor(activeUser), 'uid_1', jpGeo, policy)).uid,
      ).toBe('uid_test_001');
    });

    it('separates Auth Emulator exposure from Firestore-only hybrid emulator mode', () => {
      const firestoreOnly = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_WEB_API_KEY: 'web-api-key',
        FIREBASE_WEB_APP_ID: '1:12345:web:abcdef',
        STRIPE_SECRET_KEY: 'sk_test_dummy',
        GEMINI_API_KEY: 'gemini-test-key',
      });
      expect(createProductionLoungeDependencies({}, { config: firestoreOnly }).useEmulators).toBe(
        false,
      );

      const dualEmulator = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      });
      expect(createProductionLoungeDependencies({}, { config: dualEmulator }).useEmulators).toBe(
        true,
      );
    });
  });
});
