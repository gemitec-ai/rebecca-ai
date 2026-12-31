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

import {
  createLoungeApp,
  type LoungeAppDependencies,
} from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import { LoungeAccountUseCase } from '../../src/features/account/usecases/loungeAccount.usecase';
import { XOAuth2HttpAdapter } from '../../src/features/auth/adapters/xOAuth2Http.adapter';
import type { IFirebaseIdentityClient } from '../../src/features/auth/ports/firebaseIdentity.port';
import type { ILoungeAuthVerifierPort } from '../../src/features/auth/ports/loungeAuthVerifier.port';
import type { ILoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import {
  parseAndValidatePkceAuthorizeRequest,
  parseAndValidatePkceExchangeRequest,
} from '../../src/features/auth/validators/loungeAuth.validator';
import { LoungeGalleryUseCase } from '../../src/features/gallery/usecases/loungeGallery.usecase';
import { LoungeSessionUseCase } from '../../src/features/sessions/usecases/loungeSession.usecase';
import {
  generateS256ChallengeBundle,
  isConstantTimeStringEqual,
  openCookieEnvelope,
  readCookieFromHeader,
  sealCookieEnvelope,
} from '../../src/utils/sealedSessionCookie';

const VALID_VERIFIER = 'verifier_1234567890123456789012345678901234567890';
const TEST_PKCE_KEYRING = {
  activeVersion: 1,
  keys: new Map<number, string>([[1, 'pkce-cookie-test-secret-v1']]),
};
const ALLOWED_ORIGINS = ['https://lounge.example.com', 'http://localhost:4300'];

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

function buildExchangeApp() {
  const authVerifierStub: ILoungeAuthVerifierPort = { verifyBearerToken: jest.fn() };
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
  const authRepoStub = {
    findUserByUid: jest.fn(async () => null),
    getEffectiveDailySignupStatus: jest.fn(async () => ({
      effectiveCap: 2000,
      todaySignupCount: 0,
      signupsPaused: false,
      dailySignupCapReached: false,
    })),
  } as unknown as ILoungeAuthRepository;
  const deps: LoungeAppDependencies = {
    authVerifier: authVerifierStub,
    authUseCase: new LoungeAuthUseCase(
      authRepoStub,
      authVerifierStub,
      'v1.45.2',
      1,
      2000,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      xOAuth2PortStub,
      identityClientStub,
    ),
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
    pkceCookieKeyring: TEST_PKCE_KEYRING,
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
  return { app: createLoungeApp(deps), xOAuth2PortStub, identityClientStub };
}

describe('X OAuth 2.0 PKCE + Firebase Custom Token Exchange', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('PKCE validators and AES-256-GCM sealed cookies', () => {
    it('trims valid authorize payloads and ignores emuXUser outside emulator mode', () => {
      expect(
        parseAndValidatePkceAuthorizeRequest(
          { redirectUri: '  https://lounge.example.com/auth/x/callback  ', emuXUser: '  emu_user_1  ' },
          ALLOWED_ORIGINS,
          true,
        ),
      ).toEqual({ redirectUri: 'https://lounge.example.com/auth/x/callback', emuXUser: 'emu_user_1' });

      expect(
        parseAndValidatePkceAuthorizeRequest(
          { redirectUri: 'https://lounge.example.com/auth/x/callback', emuXUser: 'ignored_in_prod' },
          ALLOWED_ORIGINS,
          false,
        ),
      ).toEqual({ redirectUri: 'https://lounge.example.com/auth/x/callback' });
    });

    it.each([
      'https://lounge.example.com/auth/x/callback?extra=rejected',
      'https://lounge.example.com/auth/x/callback#frag',
      'https://embedded_user@lounge.example.com/auth/x/callback',
      'https://evil.example.net/auth/x/callback',
      'https://lounge.example.com/wrong-path',
      'not-a-url',
    ])('rejects disallowed redirectUri %s', (badRedirect) => {
      expect(() =>
        parseAndValidatePkceAuthorizeRequest({ redirectUri: badRedirect }, ALLOWED_ORIGINS, false),
      ).toThrow(/Field "redirectUri"/);
    });

    it('rejects malformed authorize and exchange payloads fail-fast', () => {
      expect(() => parseAndValidatePkceAuthorizeRequest(null, ALLOWED_ORIGINS, false)).toThrow(
        /Invalid X OAuth 2\.0 authorize payload/,
      );
      expect(() =>
        parseAndValidatePkceAuthorizeRequest(
          { redirectUri: 'https://lounge.example.com/auth/x/callback', emuXUser: 123 },
          ALLOWED_ORIGINS,
          true,
        ),
      ).toThrow(/Field "emuXUser" must be a string/);
      expect(() =>
        parseAndValidatePkceAuthorizeRequest(
          { redirectUri: 'https://lounge.example.com/auth/x/callback', emuXUser: '../bad!' },
          ALLOWED_ORIGINS,
          true,
        ),
      ).toThrow(/Field "emuXUser" contains unsupported characters/);
      expect(
        parseAndValidatePkceExchangeRequest({ code: '  x_auth_code_123  ', state: '  csrf_1  ' }),
      ).toEqual({ code: 'x_auth_code_123', state: 'csrf_1' });
      expect(() => parseAndValidatePkceExchangeRequest(null)).toThrow(
        /Invalid X OAuth 2\.0 exchange payload/,
      );
      expect(() => parseAndValidatePkceExchangeRequest({ code: ' ', state: 's' })).toThrow(
        /Field "code"/,
      );
      expect(() => parseAndValidatePkceExchangeRequest({ code: 'abc', state: '' })).toThrow(
        /Field "state"/,
      );
    });

    it('seals, opens, and rejects expired, tampered, or unknown-version PKCE cookies', () => {
      const pkce = generateS256ChallengeBundle();
      expect(pkce.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier);
      expect(isConstantTimeStringEqual(pkce.state, pkce.state)).toBe(true);
      expect(isConstantTimeStringEqual(pkce.state, `${pkce.state}x`)).toBe(false);

      const sealed = sealCookieEnvelope(
        {
          state: pkce.state,
          codeVerifier: pkce.codeVerifier,
          redirectUri: 'https://lounge.example.com/auth/x/callback',
          expMs: 2_000_000,
        },
        TEST_PKCE_KEYRING,
      );
      expect(readCookieFromHeader(`other=1; __session=${sealed}`, '__session')).toBe(sealed);
      expect(readCookieFromHeader(undefined, '__session')).toBeNull();
      expect(openCookieEnvelope(`__session=${sealed}`, TEST_PKCE_KEYRING, 1_500_000)).toEqual({
        state: pkce.state,
        codeVerifier: pkce.codeVerifier,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
        expMs: 2_000_000,
      });
      expect(openCookieEnvelope(`__session=${sealed}`, TEST_PKCE_KEYRING, 2_000_001)).toBeNull();
      const [versionPart, ivPart, authTagPart, ciphertextPart] = sealed.split('.');
      const flipFirstBase64Char = (segment: string): string =>
        `${segment[0] === 'A' ? 'B' : 'A'}${segment.slice(1)}`;
      const tamperedCiphertext = [
        versionPart,
        ivPart,
        authTagPart,
        flipFirstBase64Char(ciphertextPart),
      ].join('.');
      const tamperedAuthTag = [
        versionPart,
        ivPart,
        flipFirstBase64Char(authTagPart),
        ciphertextPart,
      ].join('.');
      expect(
        openCookieEnvelope(`__session=${tamperedCiphertext}`, TEST_PKCE_KEYRING, 1_500_000),
      ).toBeNull();
      expect(
        openCookieEnvelope(`__session=${tamperedAuthTag}`, TEST_PKCE_KEYRING, 1_500_000),
      ).toBeNull();
      expect(
        openCookieEnvelope(
          `__session=v99.${sealed.split('.').slice(1).join('.')}`,
          TEST_PKCE_KEYRING,
          1_500_000,
        ),
      ).toBeNull();
      expect(openCookieEnvelope('__session=malformed', TEST_PKCE_KEYRING, 1_500_000)).toBeNull();
      expect(() =>
        sealCookieEnvelope(
          {
            state: 's',
            codeVerifier: VALID_VERIFIER,
            redirectUri: 'https://lounge.example.com/auth/x/callback',
            expMs: 2_000_000,
          },
          { activeVersion: 99, keys: TEST_PKCE_KEYRING.keys },
        ),
      ).toThrow(/Missing HMAC secret for active key version 99/);
    });

    it('requires paired LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET at startup', () => {
      expect(() =>
        loadLoungeRuntimeConfig({
          NODE_ENV: 'development',
          GCP_PROJECT_ID: 'demo-rebecca-local',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
          FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
          LOUNGE_X_OAUTH2_CLIENT_ID: 'only_client_id',
        }),
      ).toThrow(/must both be set together/);

      expect(
        loadLoungeRuntimeConfig({
          NODE_ENV: 'development',
          GCP_PROJECT_ID: 'demo-rebecca-local',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
          FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
          LOUNGE_X_OAUTH2_CLIENT_ID: 'oauth2_cid',
          LOUNGE_X_OAUTH2_CLIENT_SECRET: 'oauth2_csecret',
          FIREBASE_SERVICE_ACCOUNT_ID: 'sa@example.iam.gserviceaccount.com',
        }),
      ).toMatchObject({
        xOAuth2ClientId: 'oauth2_cid',
        xOAuth2ClientSecret: 'oauth2_csecret',
        firebaseServiceAccountId: 'sa@example.iam.gserviceaccount.com',
      });

      expect(() =>
        loadLoungeRuntimeConfig({
          NODE_ENV: 'production',
          GCP_PROJECT_ID: 'demo-rebecca-prod',
          CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
          LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
          FIREBASE_WEB_API_KEY: 'web-key',
          FIREBASE_WEB_APP_ID: 'web-app',
          LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
          LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec-v1',
          LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
          LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
          GEMINI_API_KEY: 'gem-key',
        }),
      ).toThrow(/LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/);
    });
  });

  describe('XOAuth2HttpAdapter', () => {
    it('fails fast on blank credentials and exchanges valid PKCE codes for normalized profiles', async () => {
      expect(() => new XOAuth2HttpAdapter('', 'secret')).toThrow(/non-empty clientId and clientSecret/);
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
              id: '1000000001',
              username: 'example_user',
              name: 'Example User',
              profile_image_url: 'https://pbs.twimg.com/profile_images/test.jpg',
            },
          }),
        } as unknown as Response);
      global.fetch = fetchMock as unknown as typeof fetch;

      const profile = await new XOAuth2HttpAdapter('cid_test', 'csec_test').exchangeCodeForProfile({
        code: 'auth_code_1',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      });

      expect(profile).toEqual({
        xUserId: '1000000001',
        username: 'example_user',
        name: 'Example User',
        avatarUrl: 'https://pbs.twimg.com/profile_images/test.jpg',
      });
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        'https://api.x.com/2/oauth2/token',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: `Basic ${Buffer.from('cid_test:csec_test').toString('base64')}`,
          }),
        }),
      );
    });

    it('falls back to default crest avatar on non-HTTPS profile_image_url and username on blank name', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'tok' }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              id: '1000000001',
              username: 'example_user',
              profile_image_url: 'http://insecure.example.com/pic.jpg',
            },
          }),
        } as unknown as Response) as unknown as typeof fetch;

      const profile = await new XOAuth2HttpAdapter('cid', 'sec').exchangeCodeForProfile({
        code: 'c',
        codeVerifier: VALID_VERIFIER,
        redirectUri: 'https://lounge.example.com/auth/x/callback',
      });
      expect(profile).toEqual({
        xUserId: '1000000001',
        username: 'example_user',
        name: 'example_user',
        avatarUrl: 'assets/gemitec_icon.svg',
      });
    });

    it.each([
      { label: 'token HTTP 400 -> 401', responses: [{ ok: false, status: 400 }], statusCode: 401 },
      { label: 'token HTTP 503 -> 502', responses: [{ ok: false, status: 503 }], statusCode: 502 },
      {
        label: 'token malformed JSON -> 502',
        responses: [{ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }],
        statusCode: 502,
      },
      {
        label: 'token omitted access_token -> 502',
        responses: [{ ok: true, status: 200, json: async () => ({}) }],
        statusCode: 502,
      },
      {
        label: 'profile HTTP 401 -> 401',
        responses: [
          { ok: true, status: 200, json: async () => ({ access_token: 'tok' }) },
          { ok: false, status: 401 },
        ],
        statusCode: 401,
      },
      {
        label: 'profile non-numeric X user ID -> 502',
        responses: [
          { ok: true, status: 200, json: async () => ({ access_token: 'tok' }) },
          { ok: true, status: 200, json: async () => ({ data: { id: 'not-numeric-id!', username: 'ok' } }) },
        ],
        statusCode: 502,
      },
    ])('maps $label', async ({ responses, statusCode }) => {
      const fetchMock = jest.fn();
      for (const r of responses) {
        fetchMock.mockResolvedValueOnce(r as unknown as Response);
      }
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        new XOAuth2HttpAdapter('cid', 'sec').exchangeCodeForProfile({
          code: 'c',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode });
    });

    it('maps token fetch network failures to 502', async () => {
      global.fetch = jest.fn().mockRejectedValueOnce(new Error('ETIMEDOUT')) as unknown as typeof fetch;
      await expect(
        new XOAuth2HttpAdapter('cid', 'sec').exchangeCodeForProfile({
          code: 'net_err',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
    });
  });

  describe('HTTP /auth/x/authorize & /auth/x/exchange', () => {
    it('returns 503 when OAuth2 adapter is unconfigured in LoungeAuthUseCase', async () => {
      const unconfigured = new LoungeAuthUseCase(
        {} as ILoungeAuthRepository,
        { verifyBearerToken: jest.fn() },
        'v1.45.2',
        1,
        2000,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

      await expect(
        unconfigured.exchangeXOAuth2Code({
          code: 'code_1',
          codeVerifier: VALID_VERIFIER,
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        }),
      ).rejects.toMatchObject({ statusCode: 503 });
    });

    it('exposes xOAuth2ClientId on config and returns S256 X authorize URL while rejecting untrusted redirectUri', async () => {
      const { app } = buildExchangeApp();

      expect((await request(app).get('/api/v1/lounge/config')).body.xOAuth2ClientId).toBe(
        'cid_public_route',
      );
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/auth/x/authorize')
            .send({ redirectUri: 'https://evil.example.net/auth/x/callback' })
        ).status,
      ).toBe(400);

      const authz = await request(app)
        .post('/api/v1/lounge/auth/x/authorize')
        .send({ redirectUri: 'https://lounge.example.com/auth/x/callback' });
      const authorizeUrl = new URL(authz.body.authorizeUrl);
      expect(authz.status).toBe(200);
      expect(authorizeUrl.origin).toBe('https://x.com');
      expect(authorizeUrl.pathname).toBe('/i/oauth2/authorize');
      expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    });

    it('rejects exchange with missing cookie (401), tampered CSRF state (401), or EEA geo header (403)', async () => {
      const { app, xOAuth2PortStub, identityClientStub } = buildExchangeApp();
      const authz = await request(app)
        .post('/api/v1/lounge/auth/x/authorize')
        .send({ redirectUri: 'https://lounge.example.com/auth/x/callback' });
      const csrfState = new URL(authz.body.authorizeUrl).searchParams.get('state')!;
      const pkceCookie = extractSessionCookiePair(authz.headers['set-cookie']);

      expect(
        (await request(app).post('/api/v1/lounge/auth/x/exchange').send({ code: 'c', state: csrfState }))
          .status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/auth/x/exchange')
            .set('Cookie', pkceCookie)
            .send({ code: 'c', state: 'tampered_csrf_state' })
        ).status,
      ).toBe(401);
      const geoBlockedRes = await request(app)
        .post('/api/v1/lounge/auth/x/exchange')
        .set('x-client-country', 'DE')
        .set('Cookie', pkceCookie)
        .send({ code: 'code_eea', state: csrfState });
      expect(geoBlockedRes.status).toBe(403);
      expect(geoBlockedRes.body.code).toBe('GEO_BLOCKED');
      expect(xOAuth2PortStub.exchangeCodeForProfile).not.toHaveBeenCalled();
      expect(identityClientStub.createCustomToken).not.toHaveBeenCalled();
    });

    it('exchanges valid PKCE cookie + state for Firebase custom token and clears __session cookie', async () => {
      const { app, identityClientStub } = buildExchangeApp();
      const authz = await request(app)
        .post('/api/v1/lounge/auth/x/authorize')
        .send({ redirectUri: 'https://lounge.example.com/auth/x/callback' });
      const csrfState = new URL(authz.body.authorizeUrl).searchParams.get('state')!;
      const pkceCookie = extractSessionCookiePair(authz.headers['set-cookie']);

      const okRes = await request(app)
        .post('/api/v1/lounge/auth/x/exchange')
        .set('Cookie', pkceCookie)
        .send({ code: 'code_1', state: csrfState });

      expect(okRes.status).toBe(200);
      expect(okRes.body).toEqual({ customToken: 'firebase_custom_token_jwt' });
      expect(String(okRes.headers['set-cookie'])).toContain('Max-Age=0');
      expect(identityClientStub.createCustomToken).toHaveBeenCalledWith('x_99887766', {
        xUserId: '99887766',
        xHandle: '@member_99',
        name: 'Member NinetyNine',
        picture: 'https://pbs.twimg.com/profile_images/avatar.png',
      });
    });
  });
});
