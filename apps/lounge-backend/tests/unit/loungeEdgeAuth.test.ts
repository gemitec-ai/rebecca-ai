import express from 'express';
import request from 'supertest';
import { LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED } from '@rebecca/types';
import { createLoungeApp } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  createLoungeEdgeSecretMiddleware,
  DEFAULT_LOUNGE_EDGE_SECRET_HEADER,
} from '../../src/middleware/loungeEdgeAuth';
import { loungeLogger } from '../../src/utils/logger';
import { setupBillingAppHarness } from '../helpers/loungeAppHarness.helpers';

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

const PRIMARY_SECRET = 'primary-edge-secret-value-0123456789abcdef';
const PREVIOUS_SECRET = 'previous-edge-secret-value-fedcba9876543210';

describe('loungeEdgeAuth & LOUNGE_TRUST_PROXY_HOPS', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('config parsing', () => {
    it('defaults edge auth to disabled and trustProxyHops to 1', () => {
      const cfg = loadLoungeRuntimeConfig({ NODE_ENV: 'test' });
      expect(cfg.edgeSharedSecret).toBeUndefined();
      expect(cfg.edgeSharedSecretPrevious).toBeUndefined();
      expect(cfg.edgeSecretHeaderName).toBe(DEFAULT_LOUNGE_EDGE_SECRET_HEADER);
      expect(cfg.trustProxyHops).toBe(1);
    });

    it('accepts valid secrets, ignores previousSecret when primary is unset, and normalizes headerName', () => {
      const ignoredPrev = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        LOUNGE_EDGE_SHARED_SECRET: '',
        LOUNGE_EDGE_SHARED_SECRET_PREVIOUS: 'short',
      });
      expect(ignoredPrev.edgeSharedSecret).toBeUndefined();
      expect(ignoredPrev.edgeSharedSecretPrevious).toBeUndefined();

      const valid = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        LOUNGE_EDGE_SHARED_SECRET: PRIMARY_SECRET,
        LOUNGE_EDGE_SHARED_SECRET_PREVIOUS: PREVIOUS_SECRET,
        LOUNGE_EDGE_SECRET_HEADER: ' X-Custom-Edge-Key ',
        LOUNGE_TRUST_PROXY_HOPS: '3',
      });
      expect(valid.edgeSharedSecret).toBe(PRIMARY_SECRET);
      expect(valid.edgeSharedSecretPrevious).toBe(PREVIOUS_SECRET);
      expect(valid.edgeSecretHeaderName).toBe('x-custom-edge-key');
      expect(valid.trustProxyHops).toBe(3);
    });

    it.each([
      {
        label: 'short primary secret',
        env: { LOUNGE_EDGE_SHARED_SECRET: 'too-short' },
        pattern: /at least 32 characters/,
      },
      {
        label: 'whitespace inside primary secret',
        env: { LOUNGE_EDGE_SHARED_SECRET: 'has space inside 0123456789abcdef0123456789' },
        pattern: /must not contain whitespace/,
      },
      {
        label: 'trailing newline in primary secret',
        env: { LOUNGE_EDGE_SHARED_SECRET: `${PRIMARY_SECRET}\n` },
        pattern: /must not contain whitespace/,
      },
      {
        label: 'whitespace-only primary secret',
        env: { LOUNGE_EDGE_SHARED_SECRET: '   ' },
        pattern: /must not contain whitespace/,
      },
      {
        label: 'invalid previous secret when primary is set',
        env: {
          LOUNGE_EDGE_SHARED_SECRET: PRIMARY_SECRET,
          LOUNGE_EDGE_SHARED_SECRET_PREVIOUS: 'short',
        },
        pattern: /at least 32 characters/,
      },
      {
        label: 'invalid header name',
        env: { LOUNGE_EDGE_SECRET_HEADER: 'bad_header!' },
        pattern: /LOUNGE_EDGE_SECRET_HEADER/,
      },
      {
        label: 'trustProxyHops = 0',
        env: { LOUNGE_TRUST_PROXY_HOPS: '0' },
        pattern: /LOUNGE_TRUST_PROXY_HOPS/,
      },
      {
        label: 'trustProxyHops = 6',
        env: { LOUNGE_TRUST_PROXY_HOPS: '6' },
        pattern: /LOUNGE_TRUST_PROXY_HOPS/,
      },
      {
        label: 'non-integer trustProxyHops',
        env: { LOUNGE_TRUST_PROXY_HOPS: '2.5' },
        pattern: /LOUNGE_TRUST_PROXY_HOPS/,
      },
    ])('fails fast on $label', ({ env, pattern }) => {
      expect(() => loadLoungeRuntimeConfig({ NODE_ENV: 'test', ...env })).toThrow(pattern);
    });
  });

  describe('middleware validation & Express app integration', () => {
    it('fails fast on invalid direct middleware options', () => {
      expect(() => createLoungeEdgeSecretMiddleware({ headerName: 'bad!' })).toThrow(
        /Invalid edge secret header name/,
      );
      expect(() => createLoungeEdgeSecretMiddleware({ secret: 'too-short' })).toThrow(
        /at least 32 characters/,
      );
      expect(() =>
        createLoungeEdgeSecretMiddleware({ secret: `${PRIMARY_SECRET} ` }),
      ).toThrow(/whitespace/);
      expect(() =>
        createLoungeEdgeSecretMiddleware({ secret: PRIMARY_SECRET, previousSecret: 'short' }),
      ).toThrow(/at least 32 characters/);
    });

    it('rejects duplicate array headers directly inside middleware without logging secret values', async () => {
      const miniApp = express();
      miniApp.use(createLoungeEdgeSecretMiddleware({ secret: PRIMARY_SECRET }));
      miniApp.get('/protected', (_req, res) => res.status(200).json({ ok: true }));

      const warnSpy = loungeLogger.warn as jest.Mock;
      const reqMock = {
        method: 'GET',
        path: '/protected',
        headers: {
          [DEFAULT_LOUNGE_EDGE_SECRET_HEADER]: [PRIMARY_SECRET, 'extra'],
        },
      } as unknown as express.Request;
      const status = jest.fn().mockReturnThis();
      const json = jest.fn();
      const resMock = { status, json } as unknown as express.Response;
      const next = jest.fn();

      createLoungeEdgeSecretMiddleware({ secret: PRIMARY_SECRET })(reqMock, resMock, next);
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({
        error: 'Direct origin access is forbidden',
        code: LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED,
      });
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(PRIMARY_SECRET);
    });

    it('is a no-op when edgeSharedSecret is unset', async () => {
      const { app } = setupBillingAppHarness();
      const res = await request(app).get('/api/v1/lounge/config');
      expect(res.status).toBe(200);
    });

    it('enforces edge secret on client routes with 403 + Cache-Control: no-store while bypassing health, webhooks, batch, and internal admin', async () => {
      const harness = setupBillingAppHarness();
      const batchRouter = express.Router();
      batchRouter.post('/ping', (_req, res) => res.status(200).json({ route: 'batch' }));
      const internalAdminRouter = express.Router();
      internalAdminRouter.post('/ping', (_req, res) => res.status(200).json({ route: 'internal' }));

      const app = createLoungeApp({
        ...harness.deps,
        edgeSharedSecret: PRIMARY_SECRET,
        edgeSharedSecretPrevious: PREVIOUS_SECRET,
        edgeSecretHeaderName: 'x-edge-verify',
        trustProxyHops: 2,
        batchRouter,
        internalAdminRouter,
      });
      expect(app.get('trust proxy')).toBe(2);

      // Bypassed routes
      expect((await request(app).get('/api/v1/lounge/health')).status).toBe(200);
      expect((await request(app).post('/api/v1/lounge/batch/ping')).status).toBe(200);
      expect((await request(app).post('/internal/lounge/ping')).status).toBe(200);
      const webhookRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .send('{}');
      // 400 (missing stripe-signature) proves webhook bypassed edge secret (not 403 EDGE_AUTH_REQUIRED)
      expect(webhookRes.status).toBe(400);

      // Blocked client-facing routes without header or wrong header
      const warnSpy = loungeLogger.warn as jest.Mock;
      const wrongCandidate = 'wrong-secret-value-never-logged-0123456789';
      for (const route of [
        { method: 'get' as const, path: '/api/v1/lounge/config' },
        { method: 'post' as const, path: '/api/v1/lounge/auth/login' },
        { method: 'get' as const, path: '/api/v1/lounge/session' },
      ]) {
        const res = await request(app)[route.method](route.path).set('x-edge-verify', wrongCandidate);
        expect(res.status).toBe(403);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({
          error: 'Direct origin access is forbidden',
          code: LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED,
        });
      }
      const loggedText = JSON.stringify(warnSpy.mock.calls);
      expect(loggedText).not.toContain(PRIMARY_SECRET);
      expect(loggedText).not.toContain(PREVIOUS_SECRET);
      expect(loggedText).not.toContain(wrongCandidate);

      // Allowed with primary or previous rotation secret
      expect(
        (await request(app).get('/api/v1/lounge/config').set('x-edge-verify', PRIMARY_SECRET))
          .status,
      ).toBe(200);
      expect(
        (await request(app).get('/api/v1/lounge/config').set('x-edge-verify', PREVIOUS_SECRET))
          .status,
      ).toBe(200);
    });
  });
});
