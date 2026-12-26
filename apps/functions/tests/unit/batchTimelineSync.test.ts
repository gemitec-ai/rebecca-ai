let requestHandler: any;

jest.mock('firebase-functions/v2/https', () => ({
  onRequest: jest.fn((opts, handler) => {
    requestHandler = handler;
    return handler;
  }),
}));

const mockVerifyIdToken = jest.fn();
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: (...args: any[]) => mockVerifyIdToken(...args),
  })),
}));

const mockExecute = jest.fn();
jest.mock('../../src/usecases/syncTimelineUseCase', () => ({
  SyncTimelineUseCase: jest.fn().mockImplementation(() => ({
    execute: mockExecute,
  })),
}));

jest.mock('../../src/services/xApi', () => {
  const actual = jest.requireActual('../../src/services/xApi');
  return {
    ...actual,
    XApiService: jest.fn(),
  };
});

import { batchTimelineSync, validateAuth, verifyOidcToken } from '../../src/triggers/batchTimelineSync';
import { getConfig, isDeployedCloudRuntime } from '../../src/config';

describe('validateAuth helper', () => {
  it('should return false if no configured secret is present (fail-closed security)', () => {
    expect(validateAuth(undefined, undefined)).toBe(false);
    expect(validateAuth('secret', undefined)).toBe(false);
    expect(validateAuth('secret', '')).toBe(false);
  });

  it('should return false if configured secret is set but request secret is missing', () => {
    expect(validateAuth(undefined, 'my-secret')).toBe(false);
    expect(validateAuth('', 'my-secret')).toBe(false);
  });

  it('should return true if secret matches exactly', () => {
    expect(validateAuth('my-secret', 'my-secret')).toBe(true);
  });

  it('should return true if bearer token matches configured secret', () => {
    expect(validateAuth('Bearer my-secret', 'my-secret')).toBe(true);
  });

  it('should handle array header format properly', () => {
    expect(validateAuth(['Bearer my-secret', 'other'], 'my-secret')).toBe(true);
    expect(validateAuth(['wrong'], 'my-secret')).toBe(false);
  });

  it('should return false if secret does not match', () => {
    expect(validateAuth('wrong-secret', 'my-secret')).toBe(false);
    expect(validateAuth('Bearer wrong-secret', 'my-secret')).toBe(false);
  });
});

describe('verifyOidcToken helper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should return false when expectedAudience, expectedServiceAccountEmail, or authHeader is missing', async () => {
    expect(await verifyOidcToken(undefined, 'https://example.com', 'sa@project.iam.gserviceaccount.com')).toBe(false);
    expect(await verifyOidcToken('Bearer token', undefined, 'sa@project.iam.gserviceaccount.com')).toBe(false);
    expect(await verifyOidcToken('Bearer token', 'https://example.com', undefined)).toBe(false);
    expect(await verifyOidcToken('Bearer   ', 'https://example.com', 'sa@project.iam.gserviceaccount.com')).toBe(false);
  });

  it('should return true for valid Google OIDC token and matching serviceAccountEmail', async () => {
    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@project.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });

    const result = await verifyOidcToken(
      'Bearer valid_oidc_jwt',
      'https://asia-northeast1-project.cloudfunctions.net/batchTimelineSync',
      'sa@project.iam.gserviceaccount.com'
    );
    expect(result).toBe(true);
  });

  it('should return false when serviceAccountEmail does not match or email_verified is false', async () => {
    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'wrong@project.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });

    const result = await verifyOidcToken(
      ['Bearer valid_oidc_jwt'],
      'https://asia-northeast1-project.cloudfunctions.net/batchTimelineSync',
      'sa@project.iam.gserviceaccount.com'
    );
    expect(result).toBe(false);

    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@project.iam.gserviceaccount.com',
        email_verified: false,
      }),
    });

    const unverifiedResult = await verifyOidcToken(
      'Bearer valid_oidc_jwt',
      'https://asia-northeast1-project.cloudfunctions.net/batchTimelineSync',
      'sa@project.iam.gserviceaccount.com'
    );
    expect(unverifiedResult).toBe(false);

    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@project.iam.gserviceaccount.com',
      }),
    });

    const missingVerifiedClaimResult = await verifyOidcToken(
      'Bearer valid_oidc_jwt',
      'https://asia-northeast1-project.cloudfunctions.net/batchTimelineSync',
      'sa@project.iam.gserviceaccount.com'
    );
    expect(missingVerifiedClaimResult).toBe(false);
  });

  it('should return false when verifyIdToken throws or issuer is invalid', async () => {
    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({ iss: 'https://evil.example.com' }),
    });
    expect(
      await verifyOidcToken('Bearer token', 'https://example.com', 'sa@project.iam.gserviceaccount.com')
    ).toBe(false);

    mockVerifyIdToken.mockRejectedValueOnce(new Error('Token expired'));
    expect(
      await verifyOidcToken('Bearer token', 'https://example.com', 'sa@project.iam.gserviceaccount.com')
    ).toBe(false);
  });
});

describe('batchTimelineSync HTTP trigger', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      X_API_KEY: 'test_k',
      X_API_SECRET: 'test_s',
      X_ACCESS_TOKEN: 'test_t',
      X_ACCESS_SECRET: 'test_sec',
      X_BEARER_TOKEN: 'test_b',
      X_MY_USER_ID: 'user_123',
      BATCH_SECRET_KEY: 'valid_batch_secret',
      FUNCTIONS_URL: 'https://asia-northeast1-test.cloudfunctions.net/batchTimelineSync',
      SERVICE_ACCOUNT_EMAIL: 'sa@project.iam.gserviceaccount.com',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  const createMockReqRes = (options: {
    method?: string;
    headers?: Record<string, string | string[]>;
    query?: Record<string, string>;
  }) => {
    const req: any = {
      method: options.method || 'GET',
      headers: options.headers || {},
      query: options.query || {},
    };

    const res: any = {
      statusCode: 200,
      jsonData: null,
      status: jest.fn().mockImplementation(function (code) {
        res.statusCode = code;
        return res;
      }),
      json: jest.fn().mockImplementation(function (data) {
        res.jsonData = data;
        return res;
      }),
    };

    return { req, res };
  };

  it('should export the function handler', () => {
    expect(batchTimelineSync).toBeDefined();
    expect(requestHandler).toBeDefined();
  });

  it('should return 405 Method Not Allowed for unsupported methods', async () => {
    const { req, res } = createMockReqRes({ method: 'DELETE' });
    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(405);
    expect(res.jsonData.success).toBe(false);
    expect(res.jsonData.error).toBe('Method Not Allowed');
  });

  it('should return 401 Unauthorized if OIDC and secret are missing or invalid', async () => {
    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { 'x-batch-secret': 'invalid_secret' },
    });

    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.jsonData.success).toBe(false);
    expect(res.jsonData.error).toBe('Unauthorized');
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('should execute useCase and return 200 for valid OIDC token even when BATCH_SECRET_KEY is unset', async () => {
    delete process.env.BATCH_SECRET_KEY;
    mockVerifyIdToken.mockResolvedValueOnce({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        email: 'sa@project.iam.gserviceaccount.com',
        email_verified: true,
      }),
    });
    mockExecute.mockResolvedValueOnce({
      processed: 8,
      updated: 4,
      created: 1,
      errors: 0,
    });

    const { req, res } = createMockReqRes({
      method: 'GET',
      headers: { authorization: 'Bearer valid_oidc_jwt' },
    });

    await requestHandler(req, res);

    expect(mockExecute).toHaveBeenCalledWith('user_123', undefined);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.jsonData.success).toBe(true);
  });

  it('should execute useCase and return 200 for valid GET request with x-batch-secret', async () => {
    mockExecute.mockResolvedValueOnce({
      processed: 10,
      updated: 3,
      created: 1,
      errors: 0,
    });

    const { req, res } = createMockReqRes({
      method: 'GET',
      headers: { 'x-batch-secret': 'valid_batch_secret' },
      query: { limit: '50' },
    });

    await requestHandler(req, res);

    expect(mockExecute).toHaveBeenCalledWith('user_123', 50);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.jsonData.success).toBe(true);
    expect(res.jsonData.data).toEqual({
      processed: 10,
      updated: 3,
      created: 1,
      errors: 0,
    });
  });

  it('should execute useCase and return 200 for valid POST request with Bearer auth fallback', async () => {
    mockVerifyIdToken.mockRejectedValueOnce(new Error('Not a JWT'));
    mockExecute.mockResolvedValueOnce({
      processed: 5,
      updated: 2,
      created: 0,
      errors: 0,
    });

    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { authorization: 'Bearer valid_batch_secret' },
      query: { limit: 'invalid_num' },
    });

    await requestHandler(req, res);

    expect(mockExecute).toHaveBeenCalledWith('user_123', undefined);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.jsonData.success).toBe(true);
  });

  it('should return 500 if useCase throws an error', async () => {
    mockExecute.mockRejectedValueOnce(new Error('X API rate limit exceeded'));

    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { 'x-batch-secret': 'valid_batch_secret' },
    });

    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.jsonData.success).toBe(false);
    expect(res.jsonData.error).toBe('Internal Server Error');
    expect(res.jsonData.message).toBe('X API rate limit exceeded');
  });

  it('should return 403 with Forbidden detail when X API rejects with spend cap reached', async () => {
    const forbiddenErr = Object.assign(new Error('HTTP 403: Forbidden'), {
      status: 403,
      data: { detail: 'Your monthly spend cap has been reached.' },
    });
    mockExecute.mockRejectedValueOnce(forbiddenErr);

    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { 'x-batch-secret': 'valid_batch_secret' },
    });

    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.jsonData).toEqual({
      success: false,
      error: 'Forbidden',
      message: 'Your monthly spend cap has been reached.',
    });
  });

  it('should preserve non-403 4xx statusCode with Client Error label', async () => {
    const rateLimitErr = Object.assign(new Error('Too Many Requests'), {
      statusCode: 429,
    });
    mockExecute.mockRejectedValueOnce(rateLimitErr);

    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { 'x-batch-secret': 'valid_batch_secret' },
    });

    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.jsonData).toEqual({
      success: false,
      error: 'Client Error',
      message: 'Too Many Requests',
    });
  });

  it('should handle non-Error objects thrown gracefully', async () => {
    mockExecute.mockRejectedValueOnce('Network disconnect');

    const { req, res } = createMockReqRes({
      method: 'POST',
      headers: { 'x-batch-secret': 'valid_batch_secret' },
    });

    await requestHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.jsonData.success).toBe(false);
    expect(res.jsonData.message).toBe('An unexpected error occurred during timeline synchronization.');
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

    it.each([
      { label: 'K_SERVICE set with non-prod NODE_ENV', env: { NODE_ENV: 'development', K_SERVICE: 'batch-timeline-sync' } },
      { label: 'staging NODE_ENV', env: { NODE_ENV: 'staging' } },
      { label: 'FUNCTION_TARGET set without FUNCTIONS_EMULATOR=true', env: { NODE_ENV: 'development', FUNCTION_TARGET: 'batchTimelineSync', FUNCTIONS_EMULATOR: '' } },
    ])('disables batchSecretKey and rejects x-batch-secret with 401 on $label', async ({ env }) => {
      delete process.env.K_SERVICE;
      delete process.env.FUNCTION_TARGET;
      delete process.env.FUNCTIONS_EMULATOR;
      process.env.BATCH_SECRET_KEY = 'valid_batch_secret';
      Object.assign(process.env, env);

      expect(isDeployedCloudRuntime(process.env)).toBe(true);
      expect(getConfig().batchSecretKey).toBeUndefined();

      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'x-batch-secret': 'valid_batch_secret' },
      });
      await requestHandler(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('still permits local emulator shared-secret auth when FUNCTIONS_EMULATOR=true', async () => {
      delete process.env.K_SERVICE;
      process.env.NODE_ENV = 'development';
      process.env.FUNCTION_TARGET = 'batchTimelineSync';
      process.env.FUNCTIONS_EMULATOR = 'true';
      process.env.BATCH_SECRET_KEY = 'valid_batch_secret';
      mockExecute.mockResolvedValueOnce({ postsSynced: 1, metricsUpdated: 0, errors: [] });

      expect(isDeployedCloudRuntime(process.env)).toBe(false);
      expect(getConfig().batchSecretKey).toBe('valid_batch_secret');

      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'x-batch-secret': 'valid_batch_secret' },
      });
      await requestHandler(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockExecute).toHaveBeenCalledTimes(1);
    });
  });
});
