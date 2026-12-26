import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import request from 'supertest';
import {
  createFirebaseIdentityClient,
  FirebaseLoungeAuthVerifier,
} from '../../src/features/auth/adapters/firebaseLoungeAuthVerifier.adapter';
import { createLoungeBatchAuthMiddleware } from '../../src/middleware/loungeBatchAuth';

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

function buildMockIdentityClient() {
  return {
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    createCustomToken: jest.fn(),
  };
}

function buildBatchApp(options: Parameters<typeof createLoungeBatchAuthMiddleware>[0]) {
  const app = express();
  app.use(rateLimit({ windowMs: 60_000, max: 100 }));
  app.post('/run', createLoungeBatchAuthMiddleware(options), (_req, res) =>
    res.status(200).json({ ok: true }),
  );
  return app;
}

describe('Private Lounge Auth Verifier & Cloud Scheduler Batch Auth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getApps as jest.Mock).mockReturnValue([]);
  });

  describe('createFirebaseIdentityClient', () => {
    it('initializes a named tenant-aware Firebase app when absent', () => {
      createFirebaseIdentityClient('proj-1', 'tenant-lounge');
      expect(initializeApp).toHaveBeenCalledWith({ projectId: 'proj-1' }, 'lounge-bff-auth');
    });

    it('reuses an existing named Firebase app without re-initializing', () => {
      (getApps as jest.Mock).mockReturnValueOnce([{ name: 'lounge-bff-auth' }]);
      createFirebaseIdentityClient('proj-1');
      expect(initializeApp).not.toHaveBeenCalled();
      expect(getAuth).toHaveBeenCalled();
    });

    it('falls back to the default Firebase app when projectId is empty', () => {
      (getApps as jest.Mock).mockReturnValue([{ name: '[DEFAULT]' }]);
      createFirebaseIdentityClient('');
      expect(getApp).toHaveBeenCalled();
    });
  });

  describe('FirebaseLoungeAuthVerifier', () => {
    it('verifies a twitter.com federated identity with revocation checking enabled', async () => {
      const mockAuth = buildMockIdentityClient();
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'u_fb_1',
        name: 'X User',
        picture: 'https://example.com/ava.png',
        xHandle: '@x_user',
        firebase: { identities: { 'twitter.com': ['998877'] } },
      });

      const verifier = new FirebaseLoungeAuthVerifier(mockAuth, false);
      const verified = await verifier.verifyBearerToken('tok-1');

      expect(mockAuth.verifyIdToken).toHaveBeenCalledWith('tok-1', true);
      expect(verified).toEqual({
        uid: 'u_fb_1',
        xUserId: '998877',
        xHandle: '@x_user',
        displayName: 'X User',
        avatarUrl: 'https://example.com/ava.png',
      });
    });

    it('verifies a custom-token X OAuth 2.0 identity and sanitizes non-HTTPS avatar URLs', async () => {
      const mockAuth = buildMockIdentityClient();
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'x_1000000001',
        xUserId: '1000000001',
        xHandle: '@example_user',
        name: 'Example User',
        picture: 'http://insecure.example.com/avatar.jpg',
        firebase: { sign_in_provider: 'custom' },
      });

      const verifier = new FirebaseLoungeAuthVerifier(mockAuth, false);
      expect(await verifier.verifyBearerToken('tok-custom-ok')).toEqual({
        uid: 'x_1000000001',
        xUserId: '1000000001',
        xHandle: '@example_user',
        displayName: 'Example User',
        avatarUrl: 'assets/gemitec_icon.svg',
      });
    });

    it.each([
      {
        label: 'missing X provider identity',
        claims: { uid: 'u_no_x', firebase: { identities: {} } },
      },
      {
        label: 'custom claim uid mismatch',
        claims: {
          uid: 'x_different_uid',
          xUserId: '1000000001',
          firebase: { sign_in_provider: 'custom' },
        },
      },
      {
        label: 'custom claim with non-custom sign_in_provider',
        claims: {
          uid: 'x_1000000001',
          xUserId: '1000000001',
          firebase: { sign_in_provider: 'google.com' },
        },
      },
      {
        label: 'non-numeric X user ID outside emulator mode',
        claims: {
          uid: 'u_bad_x_id',
          firebase: { identities: { 'twitter.com': ['non_numeric_handle'] } },
        },
      },
    ])('rejects token with 403 for $label', async ({ claims }) => {
      const mockAuth = buildMockIdentityClient();
      mockAuth.verifyIdToken.mockResolvedValueOnce(claims);
      const verifier = new FirebaseLoungeAuthVerifier(mockAuth, false);

      await expect(verifier.verifyBearerToken('tok-invalid')).rejects.toMatchObject({
        statusCode: 403,
      });
    });

    it('maps expired Firebase tokens to 401 and IAM permission failures to 503', async () => {
      const mockAuth = buildMockIdentityClient();
      const verifier = new FirebaseLoungeAuthVerifier(mockAuth, false);

      mockAuth.verifyIdToken.mockRejectedValueOnce(
        Object.assign(new Error('expired'), { code: 'auth/id-token-expired' }),
      );
      await expect(verifier.verifyBearerToken('tok-bad')).rejects.toMatchObject({
        statusCode: 401,
      });

      mockAuth.verifyIdToken.mockRejectedValueOnce(
        Object.assign(new Error('IAM denied'), { code: 'auth/insufficient-permission' }),
      );
      await expect(verifier.verifyBearerToken('tok-iam-err')).rejects.toMatchObject({
        statusCode: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
      });
    });

    it('disables revocation checks and derives fallback handle in emulator mode', async () => {
      const mockAuth = buildMockIdentityClient();
      mockAuth.verifyIdToken.mockResolvedValueOnce({ uid: 'u_emu_9', x_user_id: 'emu_x_9' });

      const emuVerifier = new FirebaseLoungeAuthVerifier(mockAuth, true);
      const identity = await emuVerifier.verifyBearerToken('emu-tok');

      expect(mockAuth.verifyIdToken).toHaveBeenCalledWith('emu-tok', false);
      expect(identity.xUserId).toBe('emu_x_9');
      expect(identity.xHandle).toMatch(/^@member_/);
    });
  });

  describe('createLoungeBatchAuthMiddleware', () => {
    it.each([
      { header: 'short', expectedStatus: 401 },
      { header: 'wrong-secret-batch!', expectedStatus: 401 },
      { header: 'super-secret-batch', expectedStatus: 200 },
    ])(
      'validates non-production x-batch-secret (%s -> $expectedStatus)',
      async ({ header, expectedStatus }) => {
        const app = buildBatchApp({
          nodeEnv: 'test',
          batchSecretKey: 'super-secret-batch',
          expectedAudience: 'https://lounge.example.com',
        });

        const res = await request(app).post('/run').set('x-batch-secret', header);
        expect(res.status).toBe(expectedStatus);
      },
    );

    it('ignores x-batch-secret and rejects blank Bearer tokens in production', async () => {
      const app = buildBatchApp({
        nodeEnv: 'production',
        isCloudRun: true,
        batchSecretKey: 'super-secret-batch',
        expectedAudience: 'https://lounge.example.com',
        expectedServiceAccountEmail: 'scheduler@example.iam.gserviceaccount.com',
        oidcClient: { verifyIdToken: jest.fn() } as unknown as NonNullable<
          Parameters<typeof createLoungeBatchAuthMiddleware>[0]['oidcClient']
        >,
      });

      expect((await request(app).post('/run').set('x-batch-secret', 'super-secret-batch')).status).toBe(
        401,
      );
      expect((await request(app).post('/run').set('Authorization', 'Bearer   ')).status).toBe(401);
    });

    it.each([
      {
        label: 'OIDC verification error',
        setup: (fn: jest.Mock) => fn.mockRejectedValueOnce(new Error('invalid audience')),
        expectedStatus: 401,
      },
      {
        label: 'untrusted issuer',
        setup: (fn: jest.Mock) =>
          fn.mockResolvedValueOnce({
            getPayload: () => ({
              iss: 'https://evil.example.com',
              email: 'scheduler@example.iam.gserviceaccount.com',
              email_verified: true,
            }),
          }),
        expectedStatus: 401,
      },
      {
        label: 'unexpected service account email',
        setup: (fn: jest.Mock) =>
          fn.mockResolvedValueOnce({
            getPayload: () => ({
              iss: 'https://accounts.google.com',
              email: 'other@example.iam.gserviceaccount.com',
              email_verified: true,
            }),
          }),
        expectedStatus: 403,
      },
      {
        label: 'valid Google OIDC token (case-insensitive email match)',
        setup: (fn: jest.Mock) =>
          fn.mockResolvedValueOnce({
            getPayload: () => ({
              iss: 'https://accounts.google.com',
              email: 'SCHEDULER@example.iam.gserviceaccount.com',
              email_verified: true,
            }),
          }),
        expectedStatus: 200,
      },
    ])('handles production Google OIDC $label', async ({ setup, expectedStatus }) => {
      const verifyIdToken = jest.fn();
      setup(verifyIdToken);
      const app = buildBatchApp({
        nodeEnv: 'production',
        isCloudRun: true,
        expectedAudience: 'https://lounge.example.com',
        expectedServiceAccountEmail: 'scheduler@example.iam.gserviceaccount.com',
        oidcClient: { verifyIdToken } as unknown as NonNullable<
          Parameters<typeof createLoungeBatchAuthMiddleware>[0]['oidcClient']
        >,
      });

      const res = await request(app).post('/run').set('Authorization', 'Bearer oidc-tok');
      expect(res.status).toBe(expectedStatus);
    });

    it('fails closed with 401 when expectedServiceAccountEmail is omitted in production', async () => {
      const app = buildBatchApp({
        nodeEnv: 'production',
        isCloudRun: true,
        expectedAudience: 'https://lounge.example.com',
      });

      const res = await request(app).post('/run').set('Authorization', 'Bearer oidc-good');
      expect(res.status).toBe(401);
    });
  });
});
