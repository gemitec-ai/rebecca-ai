import express from 'express';
import rateLimit from 'express-rate-limit';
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

describe('Private Lounge Auth Verifier & Cloud Scheduler Batch Auth', () => {
  describe('FirebaseLoungeAuthVerifier & Cloud Scheduler Batch Auth', () => {
    it('resolves tenant-aware Firebase Identity clients and verifies X identities & emulator tokens', async () => {
      (getApps as jest.Mock).mockReturnValueOnce([]);
      createFirebaseIdentityClient('proj-1', 'tenant-lounge');
      expect(initializeApp).toHaveBeenCalledWith({ projectId: 'proj-1' }, 'lounge-bff-auth');

      (getApps as jest.Mock).mockReturnValueOnce([{ name: 'lounge-bff-auth' }]);
      createFirebaseIdentityClient('proj-1');
      expect(getAuth).toHaveBeenCalled();

      (getApps as jest.Mock).mockReturnValue([{ name: '[DEFAULT]' }]);
      createFirebaseIdentityClient('');
      expect(getApp).toHaveBeenCalled();
      (getApps as jest.Mock).mockReset().mockReturnValue([]);

      const mockAuth = {
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
        createCustomToken: jest.fn(),
      };
      const verifier = new FirebaseLoungeAuthVerifier(mockAuth, false);
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'u_fb_1',
        name: 'X User',
        picture: 'https://example.com/ava.png',
        xHandle: '@x_user',
        firebase: { identities: { 'twitter.com': ['998877'] } },
      });
      const verified = await verifier.verifyBearerToken('tok-1');
      expect(mockAuth.verifyIdToken).toHaveBeenCalledWith('tok-1', true);
      expect(verified).toEqual({
        uid: 'u_fb_1',
        xUserId: '998877',
        xHandle: '@x_user',
        displayName: 'X User',
        avatarUrl: 'https://example.com/ava.png',
      });

      // Missing X provider identity throws 403 in non-emulator mode
      mockAuth.verifyIdToken.mockResolvedValueOnce({ uid: 'u_no_x', firebase: { identities: {} } });
      await expect(verifier.verifyBearerToken('tok-2')).rejects.toMatchObject({ statusCode: 403 });

      // Valid custom-token X OAuth 2.0 identity enforces uid === "x_" + xUserId and sanitizes non-HTTPS picture
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'x_2068292355',
        xUserId: '2068292355',
        xHandle: '@example_user',
        name: 'Example User',
        picture: 'http://insecure.example.com/avatar.jpg',
        firebase: { sign_in_provider: 'custom' },
      });
      const verifiedCustom = await verifier.verifyBearerToken('tok-custom-ok');
      expect(verifiedCustom).toEqual({
        uid: 'x_2068292355',
        xUserId: '2068292355',
        xHandle: '@example_user',
        displayName: 'Example User',
        avatarUrl: 'assets/gemitec_icon.svg',
      });

      // Rejects custom claims when uid does not match "x_" + xUserId or sign_in_provider !== 'custom'
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'x_different_uid',
        xUserId: '2068292355',
        firebase: { sign_in_provider: 'custom' },
      });
      await expect(verifier.verifyBearerToken('tok-custom-mismatch')).rejects.toMatchObject({
        statusCode: 403,
      });
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'x_2068292355',
        xUserId: '2068292355',
        firebase: { sign_in_provider: 'google.com' },
      });
      await expect(verifier.verifyBearerToken('tok-wrong-provider')).rejects.toMatchObject({
        statusCode: 403,
      });

      // Client token rejections map to 401 while IAM/infra failures propagate as 503
      mockAuth.verifyIdToken.mockRejectedValueOnce(
        Object.assign(new Error('expired'), { code: 'auth/id-token-expired' }),
      );
      await expect(verifier.verifyBearerToken('tok-bad')).rejects.toMatchObject({ statusCode: 401 });

      mockAuth.verifyIdToken.mockRejectedValueOnce(
        Object.assign(new Error('IAM denied'), { code: 'auth/insufficient-permission' }),
      );
      await expect(verifier.verifyBearerToken('tok-iam-err')).rejects.toMatchObject({
        statusCode: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
      });

      // Non-emulator verifier enforces strictly numeric X user IDs
      mockAuth.verifyIdToken.mockResolvedValueOnce({
        uid: 'u_bad_x_id',
        firebase: { identities: { 'twitter.com': ['non_numeric_handle'] } },
      });
      await expect(verifier.verifyBearerToken('tok-non-numeric')).rejects.toMatchObject({
        statusCode: 403,
      });

      // Emulator mode disables revocation check and synthesizes xUserId fallback
      const emuVerifier = new FirebaseLoungeAuthVerifier(mockAuth, true);
      mockAuth.verifyIdToken.mockResolvedValueOnce({ uid: 'u_emu_9', x_user_id: 'emu_x_9' });
      const emuIdentity = await emuVerifier.verifyBearerToken('emu-tok');
      expect(mockAuth.verifyIdToken).toHaveBeenCalledWith('emu-tok', false);
      expect(emuIdentity.xUserId).toBe('emu_x_9');
      expect(emuIdentity.xHandle).toMatch(/^@member_/);
    });

    it('authenticates non-prod timing-safe x-batch-secret and production/Cloud Run Google OIDC tokens', async () => {
      const verifyIdToken = jest.fn();
      const nonProdApp = express();
      nonProdApp.use(rateLimit({ windowMs: 60_000, max: 100 }));
      nonProdApp.post(
        '/run',
        createLoungeBatchAuthMiddleware({
          nodeEnv: 'test',
          batchSecretKey: 'super-secret-batch',
          expectedAudience: 'https://lounge.example.com',
          oidcClient: { verifyIdToken } as unknown as NonNullable<
            Parameters<typeof createLoungeBatchAuthMiddleware>[0]['oidcClient']
          >,
        }),
        (_req, res) => res.status(200).json({ ok: true }),
      );

      expect((await request(nonProdApp).post('/run').set('x-batch-secret', 'short')).status).toBe(401);
      expect((await request(nonProdApp).post('/run').set('x-batch-secret', 'wrong-secret-batch!')).status).toBe(
        401,
      );
      expect(
        (await request(nonProdApp).post('/run').set('x-batch-secret', 'super-secret-batch')).status,
      ).toBe(200);

      // Production & Cloud Run ignore x-batch-secret and enforce Bearer OIDC verification
      const prodApp = express();
      prodApp.use(rateLimit({ windowMs: 60_000, max: 100 }));
      prodApp.post(
        '/run',
        createLoungeBatchAuthMiddleware({
          nodeEnv: 'production',
          isCloudRun: true,
          batchSecretKey: 'super-secret-batch',
          expectedAudience: 'https://lounge.example.com',
          expectedServiceAccountEmail: 'scheduler@example.iam.gserviceaccount.com',
          oidcClient: { verifyIdToken } as unknown as NonNullable<
            Parameters<typeof createLoungeBatchAuthMiddleware>[0]['oidcClient']
          >,
        }),
        (_req, res) => res.status(200).json({ ok: true }),
      );

      expect(
        (await request(prodApp).post('/run').set('x-batch-secret', 'super-secret-batch')).status,
      ).toBe(401);
      expect(
        (await request(prodApp).post('/run').set('Authorization', 'Bearer   ')).status,
      ).toBe(401);

      verifyIdToken.mockRejectedValueOnce(new Error('invalid audience'));
      expect(
        (await request(prodApp).post('/run').set('Authorization', 'Bearer oidc-bad')).status,
      ).toBe(401);

      verifyIdToken.mockResolvedValueOnce({
        getPayload: () => ({
          iss: 'https://evil.example.com',
          email: 'scheduler@example.iam.gserviceaccount.com',
          email_verified: true,
        }),
      });
      expect(
        (await request(prodApp).post('/run').set('Authorization', 'Bearer oidc-bad-iss')).status,
      ).toBe(401);

      verifyIdToken.mockResolvedValueOnce({
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          email: 'other@example.iam.gserviceaccount.com',
          email_verified: true,
        }),
      });
      expect(
        (await request(prodApp).post('/run').set('Authorization', 'Bearer oidc-wrong-sa')).status,
      ).toBe(403);

      verifyIdToken.mockResolvedValueOnce({
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          email: 'SCHEDULER@example.iam.gserviceaccount.com',
          email_verified: true,
        }),
      });
      expect(
        (await request(prodApp).post('/run').set('Authorization', 'Bearer oidc-good')).status,
      ).toBe(200);

      // Fail-closed when OIDC audience or service account email is missing in production
      const unconfiguredBatchApp = express();
      unconfiguredBatchApp.use(rateLimit({ windowMs: 60_000, max: 100 }));
      unconfiguredBatchApp.post(
        '/run',
        createLoungeBatchAuthMiddleware({
          nodeEnv: 'production',
          isCloudRun: true,
          expectedAudience: 'https://lounge.example.com',
        }),
        (_req, res) => res.status(200).json({ ok: true }),
      );
      expect(
        (await request(unconfiguredBatchApp).post('/run').set('Authorization', 'Bearer oidc-good')).status,
      ).toBe(401);
    });
  });
});
