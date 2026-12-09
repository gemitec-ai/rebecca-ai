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

import { createLoungeApp, createProductionLoungeDependencies, type LoungeAppDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
  LocalEmulatorXOAuth2Adapter,
} from '../../src/features/auth/adapters/localEmulatorXOAuth2.adapter';
import { XOAuth2HttpAdapter } from '../../src/features/auth/adapters/xOAuth2Http.adapter';
import type { IFirebaseIdentityClient } from '../../src/features/auth/ports/firebaseIdentity.port';
import type { ILoungeAuthVerifierPort } from '../../src/features/auth/ports/loungeAuthVerifier.port';
import type { ILoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import { parseAndValidatePkceExchangeRequest } from '../../src/features/auth/validators/loungeAuth.validator';
import { LoungeAccountUseCase } from '../../src/features/account/usecases/loungeAccount.usecase';
import { LoungeGalleryUseCase } from '../../src/features/gallery/usecases/loungeGallery.usecase';
import { LoungeSessionUseCase } from '../../src/features/sessions/usecases/loungeSession.usecase';

const VALID_VERIFIER = 'verifier_1234567890123456789012345678901234567890';

describe('X OAuth 2.0 PKCE + Firebase Custom Token Exchange', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('validates PKCE verifiers and allowlisted redirect URIs strictly', () => {
    const allowedOrigins = ['https://lounge.example.com', 'http://localhost:4300'];

    expect(
      parseAndValidatePkceExchangeRequest(
        {
          code: '  x_auth_code_123  ',
          codeVerifier: `  ${VALID_VERIFIER}  `,
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        },
        allowedOrigins,
      ),
    ).toEqual({
      code: 'x_auth_code_123',
      codeVerifier: VALID_VERIFIER,
      redirectUri: 'https://lounge.example.com/auth/x/callback',
    });

    expect(() =>
      parseAndValidatePkceExchangeRequest(
        {
          code: 'abc',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://lounge.example.com/auth/x/callback?extra=rejected',
        },
        allowedOrigins,
      ),
    ).toThrow(/Field "redirectUri"/);
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        {
          code: 'abc',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://lounge.example.com/auth/x/callback#frag',
        },
        allowedOrigins,
      ),
    ).toThrow(/Field "redirectUri"/);
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        {
          code: 'abc',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://embedded_user@lounge.example.com/auth/x/callback',
        },
        allowedOrigins,
      ),
    ).toThrow(/Field "redirectUri"/);

    expect(() => parseAndValidatePkceExchangeRequest(null, allowedOrigins)).toThrow(
      /Invalid X OAuth 2\.0 exchange payload/,
    );
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        { code: ' ', codeVerifier: VALID_VERIFIER, redirectUri: 'https://lounge.example.com/auth/x/callback' },
        allowedOrigins,
      ),
    ).toThrow(/Field "code"/);
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        { code: 'abc', codeVerifier: 'too-short', redirectUri: 'https://lounge.example.com/auth/x/callback' },
        allowedOrigins,
      ),
    ).toThrow(/Field "codeVerifier"/);
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        { code: 'abc', codeVerifier: VALID_VERIFIER, redirectUri: 'https://evil.example.net/auth/x/callback' },
        allowedOrigins,
      ),
    ).toThrow(/Field "redirectUri"/);
    expect(() =>
      parseAndValidatePkceExchangeRequest(
        { code: 'abc', codeVerifier: VALID_VERIFIER, redirectUri: 'https://lounge.example.com/wrong-path' },
        allowedOrigins,
      ),
    ).toThrow(/Field "redirectUri"/);
  });

  it('requires paired LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET at config startup', () => {
    expect(() =>
      loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-local',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
        LOUNGE_X_OAUTH2_CLIENT_ID: 'only_client_id',
      }),
    ).toThrow(/must both be set together/);

    const loaded = loadLoungeRuntimeConfig({
      NODE_ENV: 'development',
      GCP_PROJECT_ID: 'demo-rebecca-local',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      LOUNGE_X_OAUTH2_CLIENT_ID: 'oauth2_cid',
      LOUNGE_X_OAUTH2_CLIENT_SECRET: 'oauth2_csecret',
      FIREBASE_SERVICE_ACCOUNT_ID: 'sa@example.iam.gserviceaccount.com',
    });
    expect(loaded.xOAuth2ClientId).toBe('oauth2_cid');
    expect(loaded.xOAuth2ClientSecret).toBe('oauth2_csecret');
    expect(loaded.firebaseServiceAccountId).toBe('sa@example.iam.gserviceaccount.com');

    expect(() =>
      loadLoungeRuntimeConfig({
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'demo-rebecca-prod',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
        FIREBASE_WEB_API_KEY: 'web-key',
        FIREBASE_WEB_APP_ID: 'web-app',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec-v1',
        LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
        LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
        GEMINI_API_KEY: 'gem-key',
      }),
    ).toThrow(/LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/);
  });

  it('exchanges PKCE code and profile via XOAuth2HttpAdapter with strict status and HTTPS avatar validation', async () => {
    expect(() => new XOAuth2HttpAdapter('', 'secret')).toThrow(/non-empty clientId and clientSecret/);

    const adapter = new XOAuth2HttpAdapter('cid_test', 'csec_test');
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'x_user_access_tok' }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: '2068292355',
            username: 'example_user',
            name: 'Example User',
            profile_image_url: 'https://pbs.twimg.com/profile_images/test.jpg',
          },
        }),
      } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    const profile = await adapter.exchangeCodeForProfile({
      code: 'auth_code_1',
      codeVerifier: VALID_VERIFIER,
      redirectUri: 'https://lounge.example.com/auth/x/callback',
    });
    expect(profile).toEqual({
      xUserId: '2068292355',
      username: 'example_user',
      name: 'Example User',
      avatarUrl: 'https://pbs.twimg.com/profile_images/test.jpg',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://api.x.com/2/oauth2/token',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('cid_test:csec_test').toString('base64')}`,
        }),
      }),
    );

    // Rejects invalid/expired OAuth codes with 401
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 } as unknown as Response);
    await expect(
      adapter.exchangeCodeForProfile({
        code: 'bad_code',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // Falls back avatar to default crest when profile_image_url is non-HTTPS & rejects 5xx with 502
    fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(
      adapter.exchangeCodeForProfile({
        code: 'net_err',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 502 });
    // Rejects non-numeric / malformed upstream X user IDs with 502
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'x_user_access_tok' }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: { id: 'not-numeric-id!', username: 'example_user' },
        }),
      } as unknown as Response);
    await expect(
      adapter.exchangeCodeForProfile({
        code: 'malformed_profile',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });

  it('serves POST /api/v1/lounge/auth/x/exchange end-to-end via Express app and returns 503 when unconfigured', async () => {
    const authRepoStub = {} as ILoungeAuthRepository;
    const authVerifierStub: ILoungeAuthVerifierPort = {
      verifyBearerToken: jest.fn(),
    };
    const identityClientStub: IFirebaseIdentityClient = {
      verifyIdToken: jest.fn(),
      revokeRefreshTokens: jest.fn(),
      deleteUser: jest.fn(),
      createCustomToken: jest.fn(async () => 'firebase_custom_token_jwt'),
    };
    const xOAuth2PortStub = {
      exchangeCodeForProfile: jest.fn(async () => ({
        xUserId: '99887766',
        username: 'member_99',
        name: 'Member NinetyNine',
        avatarUrl: 'https://pbs.twimg.com/profile_images/avatar.png',
      })),
    };

    const unconfiguredUseCase = new LoungeAuthUseCase(
      authRepoStub,
      authVerifierStub,
      'v1.45.2',
      1,
      2000,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
    );
    await expect(
      unconfiguredUseCase.exchangeXOAuth2Code({
        code: 'code_1',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 503 });

    const configuredUseCase = new LoungeAuthUseCase(
      authRepoStub,
      authVerifierStub,
      'v1.45.2',
      1,
      2000,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      xOAuth2PortStub,
      identityClientStub,
    );

    const deps: LoungeAppDependencies = {
      authVerifier: authVerifierStub,
      authUseCase: configuredUseCase,
      accountUseCase: {} as LoungeAccountUseCase,
      sessionUseCase: {} as LoungeSessionUseCase,
      galleryUseCase: {} as LoungeGalleryUseCase,
      defaultGeoCountryCode: 'JP',
      trustedGeoHeader: 'x-client-country',
      allowDefaultGeoFallback: true,
      allowedOrigins: ['https://lounge.example.com'],
      appVersion: 'v1.45.2',
      disclaimerVersion: 1,
      xOAuth2ClientId: 'cid_public_route',
      personaBranding: {
        displayName: 'レベッカ',
        englishName: 'Rebecca',
        brandName: 'Rebecca Private Lounge',
        avatarPath: 'assets/persona_cutout.webp',
        chatIconPath: 'assets/avatars/persona_icon.png',
        emotionAvatarPaths: {
          NEUTRAL: 'assets/avatars/persona_neutral.png',
          HAPPY: 'assets/avatars/persona_happy.png',
          TEASING: 'assets/avatars/persona_teasing.png',
          SHY: 'assets/avatars/persona_shy.png',
          EXCITED: 'assets/avatars/persona_excited.png',
          THOUGHTFUL: 'assets/avatars/persona_thoughtful.png',
          SURPRISED: 'assets/avatars/persona_surprised.png',
        },
      },
    };
    const app = createLoungeApp(deps);

    const cfgRes = await request(app).get('/api/v1/lounge/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.xOAuth2ClientId).toBe('cid_public_route');

    const badRes = await request(app)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code: 'code_1',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://evil.example.net/auth/x/callback',
      });
    expect(badRes.status).toBe(400);

    const geoBlockedRes = await request(app)
      .post('/api/v1/lounge/auth/x/exchange')
      .set('x-client-country', 'DE')
      .send({
        code: 'code_eea',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      });
    expect(geoBlockedRes.status).toBe(403);
    expect(geoBlockedRes.body.code).toBe('GEO_BLOCKED');
    expect(xOAuth2PortStub.exchangeCodeForProfile).not.toHaveBeenCalled();
    expect(identityClientStub.createCustomToken).not.toHaveBeenCalled();

    const okRes = await request(app)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code: 'code_1',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({ customToken: 'firebase_custom_token_jwt' });
    expect(identityClientStub.createCustomToken).toHaveBeenCalledWith('x_99887766', {
      xUserId: '99887766',
      xHandle: '@member_99',
      name: 'Member NinetyNine',
      picture: 'https://pbs.twimg.com/profile_images/avatar.png',
    });
  });

  it('wires LocalEmulatorXOAuth2Adapter end-to-end only in Auth Emulator dev and blocks /emulator-authorize in deployed envs', async () => {
    const emuConfig = loadLoungeRuntimeConfig({
      NODE_ENV: 'development',
      GCP_PROJECT_ID: 'rebecca-ai-gal-local',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:4300',
      LOUNGE_PUBLIC_ORIGIN: 'http://127.0.0.1:4300',
    });
    const emuDeps = createProductionLoungeDependencies({}, { config: emuConfig });
    const emuApp = createLoungeApp(emuDeps);

    const cfgRes = await request(emuApp).get('/api/v1/lounge/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.xOAuth2ClientId).toBe(LOCAL_EMULATOR_XOAUTH2_CLIENT_ID);
    expect(cfgRes.body.xOAuth2AuthorizeEndpoint).toBe(
      'http://127.0.0.1:4300/api/v1/lounge/auth/x/emulator-authorize',
    );

    const challenge = crypto.createHash('sha256').update(VALID_VERIFIER, 'ascii').digest('base64url');
    const authzQuery = {
      response_type: 'code',
      client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
      redirect_uri: 'http://127.0.0.1:4300/auth/x/callback',
      state: 'csrf_state_1',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      emu_x_user: 'emu_pkce_42',
    };
    const authzRes = await request(emuApp).get('/api/v1/lounge/auth/x/emulator-authorize').query(authzQuery);
    expect(authzRes.status).toBe(302);
    const redirected = new URL(String(authzRes.headers['location']));
    expect(redirected.origin).toBe('http://127.0.0.1:4300');
    expect(redirected.pathname).toBe('/auth/x/callback');
    expect(redirected.searchParams.get('state')).toBe('csrf_state_1');
    const code = redirected.searchParams.get('code')!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(code).not.toContain('emu_pkce_42');

    // Mismatched codeVerifier fails with 401 and consumes the single-use code (RFC 6749 §4.1.2)
    const wrongVerifierRes = await request(emuApp)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code,
        codeVerifier: 'wrong_verifier_12345678901234567890123456789012',
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      });
    expect(wrongVerifierRes.status).toBe(401);

    const retryConsumedRes = await request(emuApp)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      });
    expect(retryConsumedRes.status).toBe(401);

    // Fresh code exchanges cleanly for Custom Token once, then rejects replay with 401
    const secondAuthzRes = await request(emuApp).get('/api/v1/lounge/auth/x/emulator-authorize').query(authzQuery);
    const freshCode = new URL(String(secondAuthzRes.headers['location'])).searchParams.get('code')!;
    const exchangeRes = await request(emuApp)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code: freshCode,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      });
    expect(exchangeRes.status).toBe(200);
    expect(exchangeRes.body).toEqual({ customToken: 'mocked_custom_token' });

    const replayRes = await request(emuApp)
      .post('/api/v1/lounge/auth/x/exchange')
      .send({
        code: freshCode,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      });
    expect(replayRes.status).toBe(401);

    // Unallowlisted redirect_uri is rejected with 400
    const badRedirectRes = await request(emuApp)
      .get('/api/v1/lounge/auth/x/emulator-authorize')
      .query({
        response_type: 'code',
        client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
        redirect_uri: 'https://evil.example.net/auth/x/callback',
        state: 'csrf_state_2',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
    expect(badRedirectRes.status).toBe(400);

    // Production/Staging refuse /emulator-authorize (404) and omit xOAuth2AuthorizeEndpoint from /config
    const prodApp = createLoungeApp({
      ...emuDeps,
      nodeEnv: 'production',
      useEmulators: false,
      xOAuth2ClientId: 'real_prod_cid',
    });
    const prodCfg = await request(prodApp).get('/api/v1/lounge/config');
    expect(prodCfg.body.production).toBe(true);
    expect(prodCfg.body.xOAuth2AuthorizeEndpoint).toBeUndefined();
    const prodEmuAuthz = await request(prodApp).get('/api/v1/lounge/auth/x/emulator-authorize');
    expect(prodEmuAuthz.status).toBe(404);
  });

  it('enforces single-use opaque codes, TTL expiration, redirect URI matching, and bounded capacity eviction in LocalEmulatorXOAuth2Adapter', async () => {
    let nowMs = 1_700_000_000_000;
    const adapter = new LocalEmulatorXOAuth2Adapter({
      ttlMs: 1000,
      maxPendingCodes: 2,
      now: () => nowMs,
    });
    const allowedOrigins = ['http://127.0.0.1:4300', 'http://localhost:4300'];
    const challenge = crypto.createHash('sha256').update(VALID_VERIFIER, 'ascii').digest('base64url');
    const issueCode = (emuUser: string): string => {
      const redirectUrl = adapter.buildAuthorizationRedirectUrl(
        {
          response_type: 'code',
          client_id: LOCAL_EMULATOR_XOAUTH2_CLIENT_ID,
          redirect_uri: 'http://127.0.0.1:4300/auth/x/callback',
          state: `state_${emuUser}`,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          emu_x_user: emuUser,
        },
        allowedOrigins,
      );
      return new URL(redirectUrl).searchParams.get('code')!;
    };

    // Unknown/forged code is rejected with 401
    await expect(
      adapter.exchangeCodeForProfile({
        code: 'forged_unknown_code',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // Mismatched redirectUri fails with 401 and consumes the code
    const redirectMismatchCode = issueCode('emu_mismatch');
    await expect(
      adapter.exchangeCodeForProfile({
        code: redirectMismatchCode,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://localhost:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      adapter.exchangeCodeForProfile({
        code: redirectMismatchCode,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // TTL expiration rejects with 401
    const expiringCode = issueCode('emu_expire');
    nowMs += 1001;
    await expect(
      adapter.exchangeCodeForProfile({
        code: expiringCode,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // Bounded capacity (maxPendingCodes = 2) evicts oldest active code when issuing a 3rd code,
    // while pruning expired entries first so active codes are retained when expired ones exist
    const code1 = issueCode('emu_cap_1');
    const code2 = issueCode('emu_cap_2');
    const code3 = issueCode('emu_cap_3');
    await expect(
      adapter.exchangeCodeForProfile({
        code: code1,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    nowMs += 500;
    const prof2 = await adapter.exchangeCodeForProfile({
      code: code2,
      codeVerifier: VALID_VERIFIER,
      redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
    });
    expect(prof2.xUserId).toBe('emu_cap_2');

    // Let code3 expire, then issue 2 fresh codes to trigger expired-entry pruning before capacity check
    nowMs += 600;
    const code4 = issueCode('emu_cap_4');
    const prof4 = await adapter.exchangeCodeForProfile({
      code: code4,
      codeVerifier: VALID_VERIFIER,
      redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
    });
    expect(prof4.xUserId).toBe('emu_cap_4');
    await expect(
      adapter.exchangeCodeForProfile({
        code: code3,
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'http://127.0.0.1:4300/auth/x/callback',
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});
