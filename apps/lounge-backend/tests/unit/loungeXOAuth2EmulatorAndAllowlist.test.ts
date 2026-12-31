import crypto from 'node:crypto';
import request from 'supertest';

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
    createCustomToken: jest.fn(async () => 'mocked_custom_token'),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
        createCustomToken: jest.fn(async () => 'mocked_custom_token'),
      }),
    }),
  }),
}));

import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
  LocalEmulatorXOAuth2Adapter,
} from '../../src/features/auth/adapters/localEmulatorXOAuth2.adapter';
import type { ILoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import { createInMemoryFirestore } from '../helpers/inMemoryFirestore.helpers';

const VALID_VERIFIER = 'verifier_1234567890123456789012345678901234567890';
const ALLOWED_ORIGINS = ['http://127.0.0.1:4300', 'http://localhost:4300'];
const CHALLENGE = crypto.createHash('sha256').update(VALID_VERIFIER, 'ascii').digest('base64url');

function extractSessionCookiePair(setCookieHeader: string | string[] | undefined): string {
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const raw = headers.find((header) => header.startsWith('__session='));
  if (!raw) {
    throw new Error('Expected __session Set-Cookie header');
  }
  return raw.split(';')[0];
}

function createIssueCode(adapter: LocalEmulatorXOAuth2Adapter) {
  return (emuUser: string) =>
    new URL(
      adapter.buildAuthorizationRedirectUrl(
        {
          response_type: 'code',
          client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
          redirect_uri: 'http://127.0.0.1:4300/auth/x/callback',
          state: `state_${emuUser}`,
          code_challenge: CHALLENGE,
          code_challenge_method: 'S256',
          emu_x_user: emuUser,
        },
        ALLOWED_ORIGINS,
      ),
    ).searchParams.get('code')!;
}

function createRestrictedUseCase() {
  const createUserWithConsent = jest.fn();
  const findUserByUid = jest.fn().mockResolvedValue(null);
  const getEffectiveDailySignupStatus = jest.fn().mockResolvedValue({
    effectiveCap: 20,
    todaySignupCount: 0,
    signupsPaused: false,
    dailySignupCapReached: false,
  });
  const deleteOrphanedAuthUser = jest.fn().mockResolvedValue(undefined);
  const verifyBearerToken = jest.fn();
  const exchangeCodeForProfile = jest.fn();
  const createCustomToken = jest.fn(async () => 'minted_alpha_token');
  const useCase = new LoungeAuthUseCase(
    {
      findUserByUid,
      findUserByXUserId: jest.fn(),
      getEffectiveDailySignupStatus,
      createUserWithConsent,
      updateUserPreferences: jest.fn(),
      updateUserDisclaimerConsent: jest.fn(),
      recordLoginTimestamp: jest.fn(),
      recordSuspendedBlockedTrialGrant: jest.fn(),
      updateUserStatus: jest.fn(),
      revokeSession: jest.fn(),
      deleteUser: jest.fn(),
      deleteOrphanedAuthUser,
    } as ILoungeAuthRepository,
    { verifyBearerToken },
    'v1.45.2',
    1,
    20,
    { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
    { exchangeCodeForProfile },
    {
      createCustomToken,
      verifyIdToken: jest.fn(),
      revokeRefreshTokens: jest.fn(),
      deleteUser: jest.fn(),
    },
    new Set(['9000000001']),
  );
  const jpGeo = {
    countryCode: 'JP',
    isEeaResident: false,
    currency: 'JPY' as const,
    hasTrustedGeoHeader: true,
  };
  return {
    useCase,
    jpGeo,
    createUserWithConsent,
    findUserByUid,
    verifyBearerToken,
    exchangeCodeForProfile,
    createCustomToken,
  };
}

describe('Local Emulator X OAuth 2.0 Adapter & Alpha Allowlist', () => {
  describe('HTTP /auth/x/emulator-authorize containment', () => {
    const createEmulatorFixture = () => {
      const emuConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-local',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
        CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:4300',
        LOUNGE_PUBLIC_ORIGIN: 'http://127.0.0.1:4300',
      });
      const { firestore } = createInMemoryFirestore();
      const emuDeps = createProductionLoungeDependencies({}, { config: emuConfig, firestore });
      return { emuDeps, emuApp: createLoungeApp(emuDeps) };
    };

    it('exposes emulator authorize endpoint in /config and rejects unallowlisted redirect_uri (400)', async () => {
      const { emuApp } = createEmulatorFixture();
      const cfgRes = await request(emuApp).get('/api/v1/lounge/config');
      expect(cfgRes.body.xOAuth2ClientId).toBe(LOCAL_EMULATOR_XOAUTH2_CLIENT_ID);
      expect(cfgRes.body.xOAuth2AuthorizeEndpoint).toBe(
        'http://127.0.0.1:4300/api/v1/lounge/auth/x/emulator-authorize',
      );

      const badRedirect = await request(emuApp)
        .get('/api/v1/lounge/auth/x/emulator-authorize')
        .query({
          response_type: 'code',
          client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
          redirect_uri: 'https://evil.example.net/auth/x/callback',
          state: 'csrf_state_2',
          code_challenge: CHALLENGE,
          code_challenge_method: 'S256',
        });
      expect(badRedirect.status).toBe(400);
    });

    it('rejects tampered PKCE cookies, accepts one valid exchange, and rejects code replay (401)', async () => {
      const { emuApp } = createEmulatorFixture();
      const init = await request(emuApp).post('/api/v1/lounge/auth/x/authorize').send({
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        emuXUser: 'emu_pkce_42',
      });
      const emuCookie = extractSessionCookiePair(init.headers['set-cookie']);
      const authzUrl = new URL(init.body.authorizeUrl);
      const emuState = authzUrl.searchParams.get('state')!;
      const redirect = await request(emuApp)
        .get('/api/v1/lounge/auth/x/emulator-authorize')
        .query(Object.fromEntries(authzUrl.searchParams.entries()));
      const code = new URL(String(redirect.headers['location'])).searchParams.get('code')!;

      expect(
        (
          await request(emuApp)
            .post('/api/v1/lounge/auth/x/exchange')
            .set('Cookie', `${emuCookie}tamper`)
            .send({ code, state: emuState })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(emuApp)
            .post('/api/v1/lounge/auth/x/exchange')
            .set('Cookie', emuCookie)
            .send({ code, state: emuState })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(emuApp)
            .post('/api/v1/lounge/auth/x/exchange')
            .set('Cookie', emuCookie)
            .send({ code, state: emuState })
        ).status,
      ).toBe(401);
    });

    it('omits emulator authorize endpoint from /config and returns 404 in production', async () => {
      const { emuDeps } = createEmulatorFixture();
      const prodApp = createLoungeApp({
        ...emuDeps,
        nodeEnv: 'production',
        useEmulators: false,
        xOAuth2ClientId: 'real_prod_cid',
      });
      expect(
        (await request(prodApp).get('/api/v1/lounge/config')).body.xOAuth2AuthorizeEndpoint,
      ).toBeUndefined();
      expect((await request(prodApp).get('/api/v1/lounge/auth/x/emulator-authorize')).status).toBe(
        404,
      );
    });
  });

  describe('LocalEmulatorXOAuth2Adapter', () => {
    it.each([
      { field: 'response_type', patch: { response_type: 'token' }, pattern: /response_type/ },
      { field: 'client_id', patch: { client_id: 'wrong' }, pattern: /client_id/ },
      {
        field: 'code_challenge_method',
        patch: { code_challenge_method: 'plain' },
        pattern: /code_challenge_method/,
      },
      { field: 'code_challenge', patch: { code_challenge: 'short' }, pattern: /code_challenge/ },
      { field: 'state', patch: { state: '' }, pattern: /state/ },
      { field: 'emu_x_user', patch: { emu_x_user: '../bad!' }, pattern: /emu_x_user/ },
    ])('rejects invalid authorize parameter $field', ({ patch, pattern }) => {
      const adapter = new LocalEmulatorXOAuth2Adapter();
      expect(() =>
        adapter.buildAuthorizationRedirectUrl(
          {
            response_type: 'code',
            client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
            redirect_uri: 'http://127.0.0.1:4300/auth/x/callback',
            state: 'csrf_1',
            code_challenge: CHALLENGE,
            code_challenge_method: 'S256',
            ...patch,
          },
          ALLOWED_ORIGINS,
        ),
      ).toThrow(pattern);
    });

    it('rejects wrong PKCE verifier and burns mismatched redirectUri codes single-use', async () => {
      const adapter = new LocalEmulatorXOAuth2Adapter();
      const issueCode = createIssueCode(adapter);

      const badVerifierCode = issueCode('emu_bad_v');
      await expect(
        adapter.exchangeCodeForProfile({
          code: badVerifierCode,
          codeVerifier: 'wrong_verifier_123456789012345678901234567890123',
          redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });

      const mismatchCode = issueCode('emu_mismatch');
      await expect(
        adapter.exchangeCodeForProfile({
          code: mismatchCode,
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'http://localhost:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(
        adapter.exchangeCodeForProfile({
          code: mismatchCode,
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });
    });

    it('expires codes past TTL and evicts oldest active code above maxPendingCodes', async () => {
      let nowMs = 1_700_000_000_000;
      const adapter = new LocalEmulatorXOAuth2Adapter({
        ttlMs: 1000,
        maxPendingCodes: 2,
        now: () => nowMs,
      });
      const issueCode = createIssueCode(adapter);

      const expiring = issueCode('emu_expire');
      nowMs += 1001;
      await expect(
        adapter.exchangeCodeForProfile({
          code: expiring,
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });

      const c1 = issueCode('emu_cap_1');
      const c2 = issueCode('emu_cap_2');
      const c3 = issueCode('emu_cap_3');
      await expect(
        adapter.exchangeCodeForProfile({
          code: c1,
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });
      expect(
        (
          await adapter.exchangeCodeForProfile({
            code: c2,
            codeVerifier: VALID_VERIFIER,
            redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
          })
        ).xUserId,
      ).toBe('emu_cap_2');

      nowMs += 1001;
      const c4 = issueCode('emu_cap_4');
      expect(
        (
          await adapter.exchangeCodeForProfile({
            code: c4,
            codeVerifier: VALID_VERIFIER,
            redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
          })
        ).xUserId,
      ).toBe('emu_cap_4');
      await expect(
        adapter.exchangeCodeForProfile({
          code: c3,
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 401 });
    });
  });

  describe('LOUNGE_ALLOWED_X_USER_IDS alpha allowlist', () => {
    it('blocks non-allowlisted users and permits allowlisted users on custom token exchange', async () => {
      const { useCase, jpGeo, exchangeCodeForProfile, createCustomToken } =
        createRestrictedUseCase();

      exchangeCodeForProfile.mockResolvedValueOnce({
        xUserId: '9000000999',
        username: 'blocked_user',
        name: 'Blocked User',
      });
      await expect(
        useCase.exchangeXOAuth2Code(
          {
            code: 'valid',
            codeVerifier: VALID_VERIFIER,
            redirectUri: 'https://lounge.example.com/auth/x/callback',
          },
          jpGeo,
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'ALPHA_ACCESS_RESTRICTED' });
      expect(createCustomToken).not.toHaveBeenCalled();

      exchangeCodeForProfile.mockResolvedValueOnce({
        xUserId: '9000000001',
        username: 'alpha_tester',
        name: 'Alpha Tester',
      });
      expect(
        (
          await useCase.exchangeXOAuth2Code(
            {
              code: 'valid_2',
              codeVerifier: VALID_VERIFIER,
              redirectUri: 'https://lounge.example.com/auth/x/callback',
            },
            jpGeo,
          )
        ).customToken,
      ).toBe('minted_alpha_token');
    });

    it('blocks non-allowlisted X users on signUpWithX and loginWithX before repository writes/reads', async () => {
      const { useCase, jpGeo, verifyBearerToken, createUserWithConsent, findUserByUid } =
        createRestrictedUseCase();
      const nowIso = new Date().toISOString();
      verifyBearerToken.mockResolvedValue({
        uid: 'x_9000000999',
        xUserId: '9000000999',
        xHandle: '@blocked_user',
        displayName: 'Blocked User',
      });

      await expect(
        useCase.signUpWithX(
          {
            idToken: 'id_token_blocked',
            disclaimerConsent: {
              disclaimerVersion: 1,
              agreedToGeminiTrainingUsage: true,
              agreedToZeroPiiProhibition: true,
              agreedToOneWayMemoryIsolation: true,
              agreedToNonEeaEligibility: true,
              scrolledToBottomAt: nowIso,
              consentedAt: nowIso,
            },
            language: 'ja',
            timezone: 'Asia/Tokyo',
          },
          jpGeo,
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'ALPHA_ACCESS_RESTRICTED' });
      expect(createUserWithConsent).not.toHaveBeenCalled();

      await expect(useCase.loginWithX({ idToken: 'id_token_blocked' }, jpGeo)).rejects.toMatchObject({
        statusCode: 403,
        code: 'ALPHA_ACCESS_RESTRICTED',
      });
      expect(findUserByUid).not.toHaveBeenCalled();
    });
  });
});
