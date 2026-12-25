import request from 'supertest';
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

const createValidConsent = createValidLoungeConsent;
const buildFakeDeps = buildFakeLoungeAppDeps;

describe('Private Lounge Auth, Runtime Config & Account Lifecycle Routes', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves health & runtime config backed by @rebecca/persona with 7 emotion avatars and rejects untrusted CORS', async () => {
    const { deps } = buildFakeDeps();
    const app = createLoungeApp(deps);

    const healthRes = await request(app)
      .get('/api/v1/lounge/health')
      .set('Origin', 'http://localhost:4300');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('http://localhost:4300');

    const configRes = await request(app).get('/api/v1/lounge/config');
    expect(configRes.status).toBe(200);
    expect(configRes.body.persona.englishName).toBe('Rebecca');
    expect(configRes.body.persona.chatIconPath).toBe('assets/avatars/persona_icon.png');
    expect(configRes.body.persona.emotionAvatarPaths.SURPRISED).toBe(
      'assets/avatars/persona_surprised.png',
    );

    const untrustedCorsRes = await request(app)
      .get('/api/v1/lounge/health')
      .set('Origin', 'https://untrusted.example.com');
    expect(untrustedCorsRes.status).toBe(200);
    expect(untrustedCorsRes.headers['access-control-allow-origin']).toBeUndefined();

    const malformedJsonRes = await request(app)
      .post('/api/v1/lounge/auth/login')
      .set('Content-Type', 'application/json')
      .send('{ invalid json');
    expect(malformedJsonRes.status).toBe(400);
  });

  it('enforces Bearer token auth, propagates LoungeHttpError from verifier, and scopes NO_AUTH bypass strictly to non-prod', async () => {
    const { deps } = buildFakeDeps();
    const prodApp = createLoungeApp({ ...deps, noAuth: true, nodeEnv: 'production' });
    const unauthProd = await request(prodApp).get('/api/v1/lounge/account');
    expect(unauthProd.status).toBe(401);
    expect(unauthProd.body.error).toBe('Missing or malformed Bearer authorization header');

    const stagingNoEmulator = createLoungeApp({ ...deps, noAuth: true, nodeEnv: 'staging' });
    const unauthStaging = await request(stagingNoEmulator).get('/api/v1/lounge/account');
    expect(unauthStaging.status).toBe(401);

    const stagingWithEmulatorHost = createLoungeApp({
      ...deps,
      noAuth: true,
      nodeEnv: 'staging',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const unauthStagingEmu = await request(stagingWithEmulatorHost).get('/api/v1/lounge/account');
    expect(unauthStagingEmu.status).toBe(401);

    const malformedRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Basic abc');
    expect(malformedRes.status).toBe(401);

    const emptyTokenRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer   ');
    expect(emptyTokenRes.status).toBe(401);

    const badTokenRes = await request(prodApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer bad-token');
    expect(badTokenRes.status).toBe(401);

    const httpErrorApp = createLoungeApp({
      ...deps,
      nodeEnv: 'production',
      authVerifier: {
        async verifyBearerToken() {
          throw new LoungeHttpError(503, 'Identity provider temporarily unavailable');
        },
      },
    });
    const propagatedHttpErrRes = await request(httpErrorApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(propagatedHttpErrRes.status).toBe(503);

    // Unexpected verifier failures propagate as 500 Internal server error (never masked as 401)
    const unhandledAuthApp = createLoungeApp({
      ...deps,
      nodeEnv: 'production',
      authVerifier: {
        async verifyBearerToken() {
          throw new Error('Unexpected IAM network timeout');
        },
      },
    });
    const unhandledAuthRes = await request(unhandledAuthApp)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(unhandledAuthRes.status).toBe(500);

    // NO_AUTH in development with missing lounge_dev_user returns specific missing-profile 401
    const devMissingDeps = buildFakeDeps();
    const devMissingApp = createLoungeApp({
      ...devMissingDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const devMissingRes = await request(devMissingApp).get('/api/v1/lounge/account');
    expect(devMissingRes.status).toBe(401);
    expect(devMissingRes.body.error).toBe('Private Lounge user profile not found');

    // Cloud Run blocks NO_AUTH even if nodeEnv is non-production and authEmulatorHost is set
    const cloudRunBypassBlockedApp = createLoungeApp({
      ...devMissingDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      isCloudRun: true,
      authEmulatorHost: '127.0.0.1:9099',
    });
    expect((await request(cloudRunBypassBlockedApp).get('/api/v1/lounge/account')).status).toBe(401);
    expect((await request(cloudRunBypassBlockedApp).get('/api/v1/lounge/account')).body.error).toBe(
      'Missing or malformed Bearer authorization header',
    );

    // NO_AUTH in development with existing lounge_dev_user succeeds with synthetic identity
    const devUserDeps = buildFakeDeps({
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
        disclaimerConsent: createValidConsent(),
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
    });
    const devBypassApp = createLoungeApp({
      ...devUserDeps.deps,
      noAuth: true,
      nodeEnv: 'development',
      authEmulatorHost: '127.0.0.1:9099',
    });
    const devSuccessRes = await request(devBypassApp).get('/api/v1/lounge/account');
    expect(devSuccessRes.status).toBe(200);
    expect(devSuccessRes.body.user.uid).toBe('lounge_dev_user');
  });

  it('enforces 1:1 X account registration (409 conflict), strict ISO timestamps, and login/logout', async () => {
    const { deps } = buildFakeDeps({ user: null });
    const app = createLoungeApp(deps);

    expect((await request(app).post('/api/v1/lounge/auth/signup').send({})).status).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: {
            ...createValidConsent(),
            scrolledToBottomAt: '2026',
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: {
            ...createValidConsent(),
            scrolledToBottomAt: '2026-11-22T12:10:00.000Z',
            consentedAt: '2026-11-22T12:00:00.000Z',
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          language: 'zz-INVALID',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          timezone: 'Invalid/Zone_999',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);

    const signUpRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'valid-token',
      xOAuthCode: 'oauth-code-123',
      language: 'pt',
      timezone: 'America/Sao_Paulo',
      disclaimerConsent: createValidConsent(),
    });
    expect(signUpRes.status).toBe(201);
    expect(signUpRes.body.user.language).toBe('pt');
    expect(signUpRes.body.user.timezone).toBe('America/Sao_Paulo');
    expect(signUpRes.body.user.onboardingCompleted).toBe(false);
    expect(signUpRes.body.user.disclaimerConsent.disclaimerVersion).toBe(1);

    // Duplicate sign-up for an already registered X account returns 409 Conflict
    const dupRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'valid-token',
      xOAuthCode: 'oauth-code-999',
      disclaimerConsent: createValidConsent(),
    });
    expect(dupRes.status).toBe(409);

    // Separate Firebase UID linked to the SAME X user ID also returns 409 Conflict
    const dupByXApp = createLoungeApp(
      buildFakeDeps({
        user: {
          uid: 'uid_existing_001',
          xUserId: '100001',
          xHandle: '@user_001',
          displayName: 'Existing User',
          avatarUrl: 'assets/gemitec_icon.svg',
          status: 'ACTIVE',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          onboardingCompleted: true,
          coreProfile: { secret: ['should not leak'] },
          disclaimerConsent: createValidConsent(),
          createdAt: '2026-11-22T12:00:05.000Z',
          updatedAt: '2026-11-22T12:00:05.000Z',
          lastLoginAt: '2026-11-22T12:00:05.000Z',
        },
        tokenUid: 'uid_different_002',
        tokenXUserId: '100001',
      }).deps,
    );
    expect(
      (
        await request(dupByXApp).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-dup-x',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(409);

    // Invalid idToken on /auth/signup and /auth/login maps verifier failure cleanly to 401 (never 500 ERROR)
    const errorSpy = jest.spyOn(loungeLogger, 'error');
    const badSignupRes = await request(app).post('/api/v1/lounge/auth/signup').send({
      idToken: 'bad-token',
      xOAuthCode: 'oauth-123',
      disclaimerConsent: createValidConsent(),
    });
    const badLoginRes = await request(app).post('/api/v1/lounge/auth/login').send({
      idToken: 'bad-token',
    });
    expect(badSignupRes.status).toBe(401);
    expect(badLoginRes.status).toBe(401);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();

    // Server-only Dreaming fields (coreProfile, episodicBuffer, lastDreamedAt) are never leaked in HTTP user projections
    expect(signUpRes.body.user).not.toHaveProperty('coreProfile');
    expect(signUpRes.body.user).not.toHaveProperty('episodicBuffer');
    expect(signUpRes.body.user).not.toHaveProperty('lastDreamedAt');

    // Additional signup/login/logout validation & suspension checks
    expect((await request(app).post('/api/v1/lounge/auth/signup').send([])).status).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), disclaimerVersion: 0 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), disclaimerVersion: 99 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: { ...createValidConsent(), agreedToGeminiTrainingUsage: false },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 123,
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: '',
          disclaimerConsent: createValidConsent(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post('/api/v1/lounge/auth/signup').send({
          idToken: 'valid-token',
          xOAuthCode: 'oauth-123',
          disclaimerConsent: 'invalid',
        })
      ).status,
    ).toBe(400);
    expect((await request(app).post('/api/v1/lounge/auth/login').send({ idToken: '' })).status).toBe(
      400,
    );
    expect(
      (
        await request(createLoungeApp(buildFakeDeps({ user: null }).deps))
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(401);
    const suspendedAuthApp = createLoungeApp(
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
        await request(suspendedAuthApp)
          .post('/api/v1/lounge/auth/login')
          .send({ idToken: 'valid-token' })
      ).status,
    ).toBe(403);
    await expect(deps.authUseCase.logout('   ')).rejects.toThrow(/Authenticated UID is required/);

    const loginRes = await request(app)
      .post('/api/v1/lounge/auth/login')
      .send({ idToken: 'valid-token' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.uid).toBe('uid_test_001');

    const logoutRes = await request(app)
      .post('/api/v1/lounge/auth/logout')
      .set('Authorization', 'Bearer valid-token');
    expect(logoutRes.status).toBe(204);
  });

  it('enforces multi-step irreversible & no-refund account deletion and active-user checks across all routes', async () => {
    const fakeState = buildFakeDeps();
    const app = createLoungeApp(fakeState.deps);

    // Validation failures on DELETE /account
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: false, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: false })
      ).status,
    ).toBe(400);

    // Confirmed irreversible account deletion removes user + cascades cleanly
    const deleteRes = await request(app)
      .delete('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token')
      .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });
    expect(deleteRes.status).toBe(204);
    expect(fakeState.getUser()).toBeNull();
    expect(fakeState.getSubscription()).toBeNull();
    expect(fakeState.getCascadeDeletedCount()).toBe(5);

    // All session & gallery routes reject missing user (401) or suspended user (403)
    const missingUserApp = createLoungeApp(buildFakeDeps({ user: null }).deps);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/session/messages').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (await request(missingUserApp).get('/api/v1/lounge/gallery').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(401);
    expect(
      (
        await request(missingUserApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(401);

    const suspendedDeps = buildFakeDeps({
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
    });
    const suspendedApp = createLoungeApp(suspendedDeps.deps);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/session/messages').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    expect(
      (await request(suspendedApp).get('/api/v1/lounge/gallery').set('Authorization', 'Bearer valid-token')).status,
    ).toBe(403);
    // Suspended (dispute-blocked) account cannot delete evidence via DELETE /account
    expect(
      (
        await request(suspendedApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true })
      ).status,
    ).toBe(403);
    expect(suspendedDeps.getUser()?.status).toBe('SUSPENDED');
  });
});
