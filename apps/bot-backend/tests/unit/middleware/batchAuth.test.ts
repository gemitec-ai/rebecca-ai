import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import { OAuth2Client } from 'google-auth-library';
import {
  createBatchAuthMiddleware,
  type ServerAuthMiddlewareConfig,
} from '../../../src/middleware/batchAuth';
import { createWorkerAuthMiddleware } from '../../../src/middleware/workerAuth';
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

    await createBatchAuthMiddleware({ workerUrl: 'https://test-worker.url' })(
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

    await createBatchAuthMiddleware({ batchSecret: 'test_secret' })(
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
});
