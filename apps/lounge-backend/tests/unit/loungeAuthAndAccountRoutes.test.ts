import request from 'supertest';
import type { LoungeUserDoc } from '@rebecca/types';
import { createLoungeApp } from '../../src/app';
import { LoungeHttpError } from '../../src/utils/errors';
import { loungeLogger } from '../../src/utils/logger';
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

function buildSuspendedUser(): LoungeUserDoc {
  return {
    uid: 'uid_test_001',
    xUserId: '100001',
    xHandle: '@user_001',
    displayName: 'Suspended User',
    avatarUrl: 'assets/gemitec_icon.svg',
    status: 'SUSPENDED',
    language: 'ja',
    timezone: 'Asia/Tokyo',
    onboardingCompleted: true,
    disclaimerConsent: createValidLoungeConsent(),
    createdAt: '2026-11-22T12:00:05.000Z',
    updatedAt: '2026-11-22T12:00:05.000Z',
    lastLoginAt: '2026-11-22T12:00:05.000Z',
  };
}

describe('Private Lounge Auth, Runtime Config & Account Lifecycle Routes', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('health, config, CORS, and JSON parsing', () => {
    it('allows configured CORS origin on health and omits header for untrusted origins', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const allowed = await request(app)
        .get('/api/v1/lounge/health')
        .set('Origin', 'http://localhost:4300');
      expect(allowed.status).toBe(200);
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:4300');

      const untrusted = await request(app)
        .get('/api/v1/lounge/health')
        .set('Origin', 'https://untrusted.example.com');
      expect(untrusted.status).toBe(200);
      expect(untrusted.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('exposes active persona branding and emotion avatar paths via runtime config', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app).get('/api/v1/lounge/config');
      expect(res.status).toBe(200);
      expect(res.body.persona.englishName).toBe('Rebecca');
      expect(res.body.persona.chatIconPath).toBe('assets/avatars/persona_icon.png');
      expect(res.body.persona.emotionAvatarPaths.SURPRISED).toBe(
        'assets/avatars/persona_surprised.png',
      );
    });

    it('rejects malformed JSON request bodies with 400', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app)
        .post('/api/v1/lounge/auth/login')
        .set('Content-Type', 'application/json')
        .send('{ invalid json');
      expect(res.status).toBe(400);
    });
  });

  describe('Bearer auth middleware and NO_AUTH containment', () => {
    it.each([
      { label: 'production with NO_AUTH=true', opts: { noAuth: true, nodeEnv: 'production' } },
      { label: 'staging without emulator', opts: { noAuth: true, nodeEnv: 'staging' } },
      {
        label: 'staging with emulator host',
        opts: { noAuth: true, nodeEnv: 'staging', authEmulatorHost: '127.0.0.1:9099' },
      },
      {
        label: 'Cloud Run dev with emulator host',
        opts: {
          noAuth: true,
          nodeEnv: 'development',
          isCloudRun: true,
          authEmulatorHost: '127.0.0.1:9099',
        },
      },
    ])('disables NO_AUTH bypass in $label', async ({ opts }) => {
      const app = createLoungeApp({ ...buildFakeLoungeAppDeps().deps, ...opts });

      const res = await request(app).get('/api/v1/lounge/account');
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Missing or malformed Bearer authorization header');
    });

    it.each([
      { label: 'Basic auth scheme', header: 'Basic abc' },
      { label: 'empty Bearer token', header: 'Bearer   ' },
      { label: 'invalid Bearer token', header: 'Bearer bad-token' },
    ])('rejects $label with 401', async ({ header }) => {
      const app = createLoungeApp({ ...buildFakeLoungeAppDeps().deps, nodeEnv: 'production' });

      const res = await request(app)
        .get('/api/v1/lounge/account')
        .set('Authorization', header);
      expect(res.status).toBe(401);
    });

    it('propagates LoungeHttpError status codes and masks unexpected verifier errors as 500', async () => {
      const baseDeps = buildFakeLoungeAppDeps().deps;
      const unavailableApp = createLoungeApp({
        ...baseDeps,
        nodeEnv: 'production',
        authVerifier: {
          async verifyBearerToken() {
            throw new LoungeHttpError(503, 'Identity provider temporarily unavailable');
          },
        },
      });
      expect(
        (
          await request(unavailableApp)
            .get('/api/v1/lounge/account')
            .set('Authorization', 'Bearer valid-token')
        ).status,
      ).toBe(503);

      const crashApp = createLoungeApp({
        ...baseDeps,
        nodeEnv: 'production',
        authVerifier: {
          async verifyBearerToken() {
            throw new Error('Unexpected IAM network timeout');
          },
        },
      });
      expect(
        (
          await request(crashApp)
            .get('/api/v1/lounge/account')
            .set('Authorization', 'Bearer valid-token')
        ).status,
      ).toBe(500);
    });

    it('allows NO_AUTH only in non-Cloud-Run development emulator mode when dev profile exists', async () => {
      const missingApp = createLoungeApp({
        ...buildFakeLoungeAppDeps().deps,
        noAuth: true,
        nodeEnv: 'development',
        authEmulatorHost: '127.0.0.1:9099',
      });
      const missingRes = await request(missingApp).get('/api/v1/lounge/account');
      expect(missingRes.status).toBe(401);
      expect(missingRes.body.error).toBe('Private Lounge user profile not found');

      const devDeps = buildFakeLoungeAppDeps({
        user: {
          uid: 'lounge_dev_user',
          xUserId: 'dev_x_001',
          xHandle: '@dev_lounge',
          displayName: 'Dev Lounge',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'ACTIVE',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          disclaimerConsent: createValidLoungeConsent(),
          createdAt: '2026-11-22T12:00:00.000Z',
          updatedAt: '2026-11-22T12:00:00.000Z',
          lastLoginAt: '2026-11-22T12:00:00.000Z',
        },
        subscription: {
          uid: 'lounge_dev_user',
          tier: 'FREE',
          status: 'ACTIVE',
          dailyTurnQuota: 10,
          dailyRemainingTurns: 10,
          purchasedRemainingTurns: 0,
          remainingChatTurns: 10,
          earliestLotExpiresAt: null,
          lastDailyResetAt: '2026-11-22T00:00:00.000Z',
          lastQuotaResetTimezone: 'Asia/Tokyo',
          nextDailyResetAt: '2026-11-23T00:00:00.000Z',
          currentPeriodEnd: '2026-12-22T00:00:00.000Z',
          trialTicketUsed: false,
          cancelAtPeriodEnd: false,
          updatedAt: '2026-11-22T12:00:00.000Z',
        },
      }).deps;
      const devApp = createLoungeApp({
        ...devDeps,
        noAuth: true,
        nodeEnv: 'development',
        authEmulatorHost: '127.0.0.1:9099',
      });
      const okRes = await request(devApp).get('/api/v1/lounge/account');
      expect(okRes.status).toBe(200);
      expect(okRes.body.user.uid).toBe('lounge_dev_user');
    });
  });

  describe('signup, login, and logout', () => {
    it.each([
      { label: 'empty body', body: {} },
      { label: 'non-object array body', body: [] },
      {
        label: 'truncated scrolledToBottomAt',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidLoungeConsent(), scrolledToBottomAt: '2026' },
        },
      },
      {
        label: 'consentedAt earlier than scrolledToBottomAt',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: {
            ...createValidLoungeConsent(),
            scrolledToBottomAt: '2026-11-22T12:10:00.000Z',
            consentedAt: '2026-11-22T12:00:00.000Z',
          },
        },
      },
      {
        label: 'unsupported language code',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          language: 'zz-INVALID',
          disclaimerConsent: createValidLoungeConsent(),
        },
      },
      {
        label: 'invalid IANA timezone',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          timezone: 'Invalid/Zone_999',
          disclaimerConsent: createValidLoungeConsent(),
        },
      },
      {
        label: 'disclaimerVersion 0',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidLoungeConsent(), disclaimerVersion: 0 },
        },
      },
      {
        label: 'mismatched disclaimerVersion 99',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidLoungeConsent(), disclaimerVersion: 99 },
        },
      },
      {
        label: 'unchecked Gemini training usage clause',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidLoungeConsent(), agreedToGeminiTrainingUsage: false },
        },
      },
      {
        label: 'non-string xOAuthCode',
        body: {
          idToken: 'valid-token',
          xOAuthCode: 123,
          disclaimerConsent: createValidLoungeConsent(),
        },
      },
      {
        label: 'empty idToken',
        body: { idToken: '', disclaimerConsent: createValidLoungeConsent() },
      },
      {
        label: 'non-object disclaimerConsent',
        body: { idToken: 'valid-token', xOAuthCode: 'oauth-123', disclaimerConsent: 'invalid' },
      },
    ])('rejects signup payload with $label (400)', async ({ body }) => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ user: null }).deps);

      const res = await request(app).post('/api/v1/lounge/auth/signup').send(body);
      expect(res.status).toBe(400);
    });

    it('registers a new user without leaking server-only dreaming fields', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ user: null }).deps);

      const res = await request(app).post('/api/v1/lounge/auth/signup').send({
        idToken: 'valid-token',
        xOAuthCode: 'oauth-code-123',
        language: 'pt',
        timezone: 'America/Sao_Paulo',
        disclaimerConsent: createValidLoungeConsent(),
      });

      expect(res.status).toBe(201);
      expect(res.body.user.language).toBe('pt');
      expect(res.body.user.timezone).toBe('America/Sao_Paulo');
      expect(res.body.user.onboardingCompleted).toBe(false);
      expect(res.body.user.disclaimerConsent.disclaimerVersion).toBe(1);
      expect(res.body.user).not.toHaveProperty('coreProfile');
      expect(res.body.user).not.toHaveProperty('episodicBuffer');
      expect(res.body.user).not.toHaveProperty('lastDreamedAt');
    });

    it('rejects duplicate signup by same UID or same X user ID with 409', async () => {
      const sameUidApp = createLoungeApp(buildFakeLoungeAppDeps().deps);
      expect(
        (
          await request(sameUidApp).post('/api/v1/lounge/auth/signup').send({
            idToken: 'valid-token',
            xOAuthCode: 'oauth-code-999',
            disclaimerConsent: createValidLoungeConsent(),
          })
        ).status,
      ).toBe(409);

      const sameXUserApp = createLoungeApp(
        buildFakeLoungeAppDeps({
          tokenUid: 'uid_different_002',
          tokenXUserId: '100001',
        }).deps,
      );
      expect(
        (
          await request(sameXUserApp).post('/api/v1/lounge/auth/signup').send({
            idToken: 'valid-token',
            xOAuthCode: 'oauth-dup-x',
            disclaimerConsent: createValidLoungeConsent(),
          })
        ).status,
      ).toBe(409);
    });

    it('maps invalid idToken on signup and login to 401 without emitting ERROR logs', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ user: null }).deps);
      const errorSpy = jest.spyOn(loungeLogger, 'error');

      const signupRes = await request(app).post('/api/v1/lounge/auth/signup').send({
        idToken: 'bad-token',
        xOAuthCode: 'oauth-123',
        disclaimerConsent: createValidLoungeConsent(),
      });
      const loginRes = await request(app).post('/api/v1/lounge/auth/login').send({
        idToken: 'bad-token',
      });

      expect(signupRes.status).toBe(401);
      expect(loginRes.status).toBe(401);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('handles login validation, missing account (401), suspended account read-only (200), deleting account (403), success (200), and logout (204)', async () => {
      const activeFake = buildFakeLoungeAppDeps();
      const activeApp = createLoungeApp(activeFake.deps);
      const missingApp = createLoungeApp(buildFakeLoungeAppDeps({ user: null }).deps);
      const suspendedApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: buildSuspendedUser() }).deps,
      );
      const deletingApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: { ...buildSuspendedUser(), status: 'DELETING' } }).deps,
      );

      expect(
        (await request(activeApp).post('/api/v1/lounge/auth/login').send({ idToken: '' })).status,
      ).toBe(400);
      expect(
        (
          await request(missingApp)
            .post('/api/v1/lounge/auth/login')
            .send({ idToken: 'valid-token' })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(suspendedApp)
            .post('/api/v1/lounge/auth/login')
            .send({ idToken: 'valid-token' })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(deletingApp)
            .post('/api/v1/lounge/auth/login')
            .send({ idToken: 'valid-token' })
        ).status,
      ).toBe(403);

      const loginRes = await request(activeApp)
        .post('/api/v1/lounge/auth/login')
        .send({ idToken: 'valid-token' });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user.uid).toBe('uid_test_001');

      const logoutRes = await request(activeApp)
        .post('/api/v1/lounge/auth/logout')
        .set('Authorization', 'Bearer valid-token');
      expect(logoutRes.status).toBe(204);
      await expect(activeFake.deps.authUseCase.logout('   ')).rejects.toThrow(
        /Authenticated UID is required/,
      );
    });
  });

  describe('account withdrawal and active-user route guards', () => {
    it.each([
      { confirmedIrreversibleDeletion: false, confirmedNoRefundForRemainingTurns: true },
      { confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: false },
    ])('rejects DELETE /account when confirmation flags are incomplete', async (body) => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer valid-token')
        .send(body);
      expect(res.status).toBe(400);
    });

    it('cascades confirmed irreversible account deletion across all stores', async () => {
      const fake = buildFakeLoungeAppDeps();
      const app = createLoungeApp(fake.deps);

      const res = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });

      expect(res.status).toBe(204);
      expect(fake.getUser()).toBeNull();
      expect(fake.getSubscription()).toBeNull();
      expect(fake.getCascadeDeletedCount()).toBe(5);
    });

    it.each([
      { method: 'get' as const, path: '/api/v1/lounge/session' },
      { method: 'get' as const, path: '/api/v1/lounge/session/messages' },
      { method: 'get' as const, path: '/api/v1/lounge/gallery' },
    ])('rejects missing user (401) and allows suspended read-only (200) on $method $path', async (route) => {
      const missingApp = createLoungeApp(buildFakeLoungeAppDeps({ user: null }).deps);
      const suspendedFake = buildFakeLoungeAppDeps({ user: buildSuspendedUser() });
      const suspendedApp = createLoungeApp(suspendedFake.deps);

      const missingRes = await request(missingApp)[route.method](route.path).set(
        'Authorization',
        'Bearer valid-token',
      );
      const suspendedRes = await request(suspendedApp)[route.method](route.path).set(
        'Authorization',
        'Bearer valid-token',
      );

      expect(missingRes.status).toBe(401);
      expect(suspendedRes.status).toBe(200);
      expect(suspendedFake.getUser()?.status).toBe('SUSPENDED');
    });

    it('blocks DISPUTE_HOLD withdrawal (403 ACCOUNT_DELETION_HELD) and allows TOS_VIOLATION withdrawal (204)', async () => {
      const disputeFake = buildFakeLoungeAppDeps({
        user: {
          ...buildSuspendedUser(),
          suspensionCategory: 'DISPUTE_HOLD',
          suspensionSource: 'STRIPE_DISPUTE',
        },
      });
      const disputeApp = createLoungeApp(disputeFake.deps);
      const heldRes = await request(disputeApp)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });
      expect(heldRes.status).toBe(403);
      expect(heldRes.body.code).toBe('ACCOUNT_DELETION_HELD');
      expect(disputeFake.getUser()?.status).toBe('SUSPENDED');

      const tosFake = buildFakeLoungeAppDeps({
        user: {
          ...buildSuspendedUser(),
          suspensionCategory: 'TOS_VIOLATION',
        },
      });
      const tosApp = createLoungeApp(tosFake.deps);
      const tosRes = await request(tosApp)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });
      expect(tosRes.status).toBe(204);
      expect(tosFake.getUser()).toBeNull();
    });

    it('allows SUSPENDED users to submit disclaimer re-consent (200) while blocking DELETING (403)', async () => {
      const suspendedApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: buildSuspendedUser() }).deps,
      );
      const okRes = await request(suspendedApp)
        .post('/api/v1/lounge/account/consent')
        .set('Authorization', 'Bearer valid-token')
        .send({ disclaimerConsent: createValidLoungeConsent(1) });
      expect(okRes.status).toBe(200);
      expect(okRes.body.status).toBe('SUSPENDED');

      const deletingApp = createLoungeApp(
        buildFakeLoungeAppDeps({ user: { ...buildSuspendedUser(), status: 'DELETING' } }).deps,
      );
      const blockedRes = await request(deletingApp)
        .post('/api/v1/lounge/account/consent')
        .set('Authorization', 'Bearer valid-token')
        .send({ disclaimerConsent: createValidLoungeConsent(1) });
      expect(blockedRes.status).toBe(403);
      expect(blockedRes.body.code).toBe('ACCOUNT_DELETING');
    });
  });
});
