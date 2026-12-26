import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import { OAuth2Client } from 'google-auth-library';
import {
  createBatchAuthMiddleware,
  type ServerAuthMiddlewareConfig,
} from '../../../src/middleware/batchAuth';
import { createWorkerAuthMiddleware } from '../../../src/middleware/workerAuth';
import { verifyServerToServerAuth } from '../../../src/middleware/authUtils';
import { createPublicRateLimiter } from '../../../src/middleware/apiRateLimiter';

jest.mock('google-auth-library');

describe('Server-to-Server Auth & Rate Limiter Middlewares', () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let nextFunction: NextFunction;
  let authConfig: ServerAuthMiddlewareConfig;

  beforeEach(() => {
    mockReq = { headers: {} };
    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    nextFunction = jest.fn();
    jest.clearAllMocks();
    authConfig = {
      batchSecret: 'test_secret',
      workerUrl: 'https://test-worker.url',
      serviceAccountEmail: 'sa@example.iam.gserviceaccount.com',
      isDeployedCloudRuntime: false,
    };
  });

  it('should allow batch access if OIDC token is valid', async () => {
    mockReq.headers = { authorization: 'Bearer valid_token' };
    const mockVerifyIdToken = jest.fn().mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@example.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = mockVerifyIdToken;

    await createBatchAuthMiddleware(authConfig)(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(mockVerifyIdToken).toHaveBeenCalledWith({
      idToken: 'valid_token',
      audience: 'https://test-worker.url',
    });
    expect(nextFunction).toHaveBeenCalled();
    expect(mockRes.status).not.toHaveBeenCalled();
  });

  it('should reject OIDC access when serviceAccountEmail is not configured (fail-closed)', async () => {
    mockReq.headers = { authorization: 'Bearer valid_token' };
    const mockVerifyIdToken = jest.fn().mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@example.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = mockVerifyIdToken;

    await createBatchAuthMiddleware({
      workerUrl: 'https://test-worker.url',
      isDeployedCloudRuntime: false,
    })(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(nextFunction).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
    expect(mockRes.json).toHaveBeenCalledWith({ error: 'Unauthorized' });
  });

  it('should reject access when both OIDC token and shared secret are invalid', async () => {
    mockReq.headers = {
      authorization: 'Bearer invalid_token',
      'x-batch-secret': 'wrong_secret',
    };
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = jest
      .fn()
      .mockRejectedValue(new Error('Invalid token'));

    await createBatchAuthMiddleware(authConfig)(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(nextFunction).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
  });

  it('should allow access via shared secret in local secret-only mode', async () => {
    mockReq.headers = { 'x-batch-secret': 'test_secret' };

    await createBatchAuthMiddleware({
      batchSecret: 'test_secret',
      isDeployedCloudRuntime: false,
    })(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(nextFunction).toHaveBeenCalled();
    expect(mockRes.status).not.toHaveBeenCalled();
  });

  it('should allow access when serviceAccountEmail is a comma-separated allowlist', async () => {
    mockReq.headers = { authorization: 'Bearer valid_token' };
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = jest.fn().mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'dashboard-sa@example.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });

    await createBatchAuthMiddleware({
      ...authConfig,
      serviceAccountEmail:
        'scheduler-sa@example.iam.gserviceaccount.com, dashboard-sa@example.iam.gserviceaccount.com',
    })(mockReq as Request, mockRes as Response, nextFunction);

    expect(nextFunction).toHaveBeenCalled();
  });

  it('should reject access if OIDC token email does not match', async () => {
    mockReq.headers = { authorization: 'Bearer valid_token' };
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = jest.fn().mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'attacker-sa@example.iam.gserviceaccount.com',
      }),
    });

    await createBatchAuthMiddleware(authConfig)(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(nextFunction).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
  });

  it('should reject access if OIDC token omits email_verified (fail-closed)', async () => {
    mockReq.headers = { authorization: 'Bearer valid_token' };
    (OAuth2Client.prototype.verifyIdToken as jest.Mock) = jest.fn().mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@example.iam.gserviceaccount.com',
      }),
    });

    await createBatchAuthMiddleware(authConfig)(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );

    expect(nextFunction).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
  });

  it('should handle internal errors gracefully in batchAuth and workerAuth', async () => {
    Object.defineProperty(mockReq, 'headers', {
      get: () => {
        throw new Error('Internal');
      },
    });

    const batchRes: Partial<Response> = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const batchNext = jest.fn();
    await createBatchAuthMiddleware(authConfig)(
      mockReq as Request,
      batchRes as Response,
      batchNext,
    );
    expect(batchRes.status).toHaveBeenCalledWith(500);
    expect(batchRes.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    expect(batchNext).not.toHaveBeenCalled();

    const workerRes: Partial<Response> = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const workerNext = jest.fn();
    await createWorkerAuthMiddleware(authConfig)(
      mockReq as Request,
      workerRes as Response,
      workerNext,
    );
    expect(workerRes.status).toHaveBeenCalledWith(500);
    expect(workerRes.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    expect(workerNext).not.toHaveBeenCalled();
  });

  it('should allow valid x-worker-secret and reject unauthorized worker requests', async () => {
    mockReq.headers = { 'x-worker-secret': 'test_secret' };
    await createWorkerAuthMiddleware(authConfig)(
      mockReq as Request,
      mockRes as Response,
      nextFunction,
    );
    expect(nextFunction).toHaveBeenCalled();

    const next2 = jest.fn();
    mockReq.headers = { 'x-worker-secret': 'bad' };
    await createWorkerAuthMiddleware(authConfig)(mockReq as Request, mockRes as Response, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(401);
  });

  it('should enforce injected maxRequests in createPublicRateLimiter and return 429 when exceeded', async () => {
    const app = express();
    app.use(createPublicRateLimiter(1));
    app.get('/ping', (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const first = await request(app).get('/ping');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ ok: true });

    const second = await request(app).get('/ping');
    expect(second.status).toBe(429);
    expect(second.body).toEqual({
      error: 'Too many requests from this IP, please try again later.',
    });
  });

  describe('cloud runtime fail-closed shared-secret downgrade protection', () => {
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      K_SERVICE: process.env.K_SERVICE,
      FUNCTION_TARGET: process.env.FUNCTION_TARGET,
      FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
      BATCH_SECRET_KEY: process.env.BATCH_SECRET_KEY,
    };

    const restoreEnvKey = (key: keyof typeof savedEnv, value: string | undefined): void => {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    };

    afterEach(() => {
      restoreEnvKey('NODE_ENV', savedEnv.NODE_ENV);
      restoreEnvKey('K_SERVICE', savedEnv.K_SERVICE);
      restoreEnvKey('FUNCTION_TARGET', savedEnv.FUNCTION_TARGET);
      restoreEnvKey('FUNCTIONS_EMULATOR', savedEnv.FUNCTIONS_EMULATOR);
      restoreEnvKey('BATCH_SECRET_KEY', savedEnv.BATCH_SECRET_KEY);
    });

    it('rejects shared secrets with 401 when isDeployedCloudRuntime is true while still accepting valid OIDC', async () => {
      const cloudConfig: ServerAuthMiddlewareConfig = {
        ...authConfig,
        isDeployedCloudRuntime: true,
      };

      mockReq.headers = { 'x-batch-secret': 'test_secret' };
      await createBatchAuthMiddleware(cloudConfig)(mockReq as Request, mockRes as Response, nextFunction);
      expect(nextFunction).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(401);

      const workerRes = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const workerNext = jest.fn();
      mockReq.headers = { 'x-worker-secret': 'test_secret' };
      await createWorkerAuthMiddleware(cloudConfig)(mockReq as Request, workerRes as unknown as Response, workerNext);
      expect(workerNext).not.toHaveBeenCalled();
      expect(workerRes.status).toHaveBeenCalledWith(401);

      const oidcRes = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const oidcNext = jest.fn();
      mockReq.headers = { authorization: 'Bearer valid_oidc_token' };
      (OAuth2Client.prototype.verifyIdToken as jest.Mock) = jest.fn().mockResolvedValue({
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          email: 'sa@example.iam.gserviceaccount.com',
          email_verified: true,
        }),
      });
      await createBatchAuthMiddleware(cloudConfig)(mockReq as Request, oidcRes as unknown as Response, oidcNext);
      expect(oidcNext).toHaveBeenCalled();
      expect(oidcRes.status).not.toHaveBeenCalled();
    });

    it('defaults verifyServerToServerAuth to fail-closed when isDeployedRuntime is omitted', async () => {
      mockReq.headers = { 'x-batch-secret': 'test_secret' };
      const allowed = await verifyServerToServerAuth(
        mockReq as Request,
        authConfig.workerUrl,
        authConfig.batchSecret,
        'x-batch-secret',
        authConfig.serviceAccountEmail,
      );
      expect(allowed).toBe(false);
    });

    it.each([
      {
        label: 'Cloud Run (K_SERVICE set, NODE_ENV unset)',
        env: { NODE_ENV: '', K_SERVICE: 'bot-svc' },
      },
      {
        label: 'staging NODE_ENV',
        env: { NODE_ENV: 'staging' },
      },
      {
        label: 'Cloud Functions without emulator flag',
        env: { NODE_ENV: 'development', FUNCTION_TARGET: 'syncFn', FUNCTIONS_EMULATOR: '' },
      },
    ])('disables batchSecret in config on $label', ({ env }) => {
      Reflect.deleteProperty(process.env, 'K_SERVICE');
      Reflect.deleteProperty(process.env, 'FUNCTION_TARGET');
      Reflect.deleteProperty(process.env, 'FUNCTIONS_EMULATOR');
      process.env.BATCH_SECRET_KEY = 'local_only_secret';
      Object.assign(process.env, env);

      jest.isolateModules(() => {
        const loaded = require('../../../src/config') as {
          default: { isDeployedCloudRuntime: boolean; batchSecret?: string };
        };
        expect(loaded.default.isDeployedCloudRuntime).toBe(true);
        expect(loaded.default.batchSecret).toBeUndefined();
      });
    });

    it('preserves batchSecret in config when FUNCTION_TARGET is set with FUNCTIONS_EMULATOR=true', () => {
      process.env.NODE_ENV = 'development';
      process.env.FUNCTION_TARGET = 'syncFn';
      process.env.FUNCTIONS_EMULATOR = 'true';
      process.env.BATCH_SECRET_KEY = 'local_only_secret';
      Reflect.deleteProperty(process.env, 'K_SERVICE');

      jest.isolateModules(() => {
        const loaded = require('../../../src/config') as {
          default: { isDeployedCloudRuntime: boolean; batchSecret?: string };
        };
        expect(loaded.default.isDeployedCloudRuntime).toBe(false);
        expect(loaded.default.batchSecret).toBe('local_only_secret');
      });
    });
  });
});
