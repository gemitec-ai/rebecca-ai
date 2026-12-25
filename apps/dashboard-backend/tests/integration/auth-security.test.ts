import request from 'supertest';
import { createApp } from '../../src/app';
import { createMockFirestore } from '../unit/testUtils';

const mockVerifyIdToken = jest.fn();
const mockGet = jest.fn();
const mockLimit = jest.fn().mockReturnValue({ get: mockGet });
const mockWhere2 = jest.fn().mockReturnValue({ limit: mockLimit, get: mockGet });
const mockWhere1 = jest.fn().mockReturnValue({ where: mockWhere2, limit: mockLimit, get: mockGet });
const mockCollection = jest.fn().mockReturnValue({ where: mockWhere1 });

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn(),
  getApps: jest.fn().mockReturnValue([{ name: '[DEFAULT]' }]),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    verifyIdToken: mockVerifyIdToken,
  }),
}));

jest.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: mockCollection,
  }),
}));

// Mock bot service client to prevent network calls in integration tests
jest.mock('../../src/core/botServiceClient', () => ({
  deleteTweetViaBotService: jest.fn().mockResolvedValue({ success: true, message: 'Deleted' }),
}));

// Mock Google Cloud Tasks to prevent network calls
jest.mock('@google-cloud/tasks', () => {
  return {
    CloudTasksClient: jest.fn().mockImplementation(() => ({
      createTask: jest.fn().mockResolvedValue([{ name: 'mock-task-name' }]),
      queuePath: jest.fn().mockReturnValue('mock-queue-path'),
    })),
  };
});

describe('Dashboard Backend Zero-Trust Auth & API Security Gate Integration Tests', () => {
  jest.setTimeout(15000);
  let app: any;
  const mockFirestoreGet = mockGet;

  const originalEnv = process.env.NODE_ENV;
  const originalNoAuth = process.env.NO_AUTH;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
    process.env.NO_AUTH = 'false';

    const mockFirestoreData = createMockFirestore();
    const mockFirestore = mockFirestoreData.firestore;

    app = createApp(mockFirestore);
  });

  afterAll(() => {
    process.env.NODE_ENV = originalEnv;
    process.env.NO_AUTH = originalNoAuth;
  });

  describe('Public Endpoints (Auth Not Required)', () => {
    it('GET /health should return 200 OK without Authorization header', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'OK', service: 'dashboard-bff' });
    });

    it('GET /api/v1/config should return 200 OK without Authorization header', async () => {
      const res = await request(app).get('/api/v1/config');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('firebase');
    });
  });

  describe('Protected Endpoints Security Gate (Unauthenticated Access Must Be Blocked)', () => {
    const protectedEndpoints = [
      // Auth
      { method: 'get', path: '/api/v1/auth/me' },

      // Timeline & Metrics
      { method: 'get', path: '/api/v1/metrics' },
      { method: 'get', path: '/api/v1/alerts' },
      { method: 'get', path: '/api/v1/posts' },
      { method: 'get', path: '/api/v1/posts/post_123' },
      { method: 'delete', path: '/api/v1/posts', body: { ids: ['post_123'] } },

      // Users
      { method: 'get', path: '/api/v1/users' },
      { method: 'get', path: '/api/v1/users/user_123' },
      { method: 'put', path: '/api/v1/users/status', body: { userIds: ['user_123'], status: 'ACTIVE' } },
      { method: 'put', path: '/api/v1/users/user_123/memory', body: { coreProfile: {} } },

      // Copilot
      { method: 'post', path: '/api/v1/copilot/chat', body: { message: 'Hello' } },

      // System Memory
      { method: 'get', path: '/api/v1/memory/layers' },
      { method: 'get', path: '/api/v1/memory/core' },
      { method: 'get', path: '/api/v1/memory/extended' },
      { method: 'put', path: '/api/v1/memory/extended', body: { prompt: 'new prompt' } },
      { method: 'get', path: '/api/v1/memory/global' },
      { method: 'put', path: '/api/v1/memory/global', body: { prompt: 'new prompt' } },
      { method: 'post', path: '/api/v1/memory/force-dreaming' },

      // Assets
      { method: 'get', path: '/api/v1/images' },
      { method: 'get', path: '/api/v1/images/img_123' },
      { method: 'get', path: '/api/v1/assets/img_123/image' },
      { method: 'get', path: '/api/v1/campaigns/c1/assets/pic.jpg' },
      { method: 'post', path: '/api/v1/images/regenerate-captions' },
      { method: 'put', path: '/api/v1/images/img_123', body: { caption: 'new caption' } },
      { method: 'delete', path: '/api/v1/images', body: { ids: ['img_123'] } },

      // Settings
      { method: 'get', path: '/api/v1/settings' },
      { method: 'patch', path: '/api/v1/settings', body: { language: 'en' } },

      // Supporters & Digital Rewards (Zero-Trust Security Gate)
      { method: 'get', path: '/api/v1/supporters' },
      { method: 'get', path: '/api/v1/supporters/plans' },
      { method: 'get', path: '/api/v1/supporters/rewards' },
      { method: 'get', path: '/api/v1/supporters/rewards/r_123/image' },
      { method: 'post', path: '/api/v1/supporters/manual-entry', body: { stripeSessionId: 'cs_123', rawName: 'test', amount: 1000 } },
    ];

    protectedEndpoints.forEach(({ method, path, body }) => {
      it(`should return 401 Unauthorized and ZERO data when calling ${method.toUpperCase()} ${path} without Authorization header`, async () => {
        let req = (request(app) as any)[method](path);
        if (body) {
          req = req.send(body);
        }

        const res = await req;
        expect(res.status).toBe(401);
        expect(res.body).toEqual({
          error: 'Unauthorized: Missing or invalid Authorization header',
        });
        // Verify no sensitive payload leaked
        expect(res.body.data).toBeUndefined();
        expect(res.body.users).toBeUndefined();
        expect(res.body.posts).toBeUndefined();
      });

      it(`should return 401 Unauthorized and ZERO data when calling ${method.toUpperCase()} ${path} with an invalid Bearer token`, async () => {
        mockVerifyIdToken.mockRejectedValueOnce(
          Object.assign(new Error('Firebase ID token has expired.'), { code: 'auth/id-token-expired' }),
        );

        let req = (request(app) as any)[method](path).set('Authorization', 'Bearer invalid_or_expired_token');
        if (body) {
          req = req.send(body);
        }

        const res = await req;
        expect(res.status).toBe(401);
        expect(res.body).toEqual({
          error: 'Unauthorized: Invalid token',
        });
        expect(res.body.data).toBeUndefined();
      });

      it(`should return 403 Forbidden and ZERO data when calling ${method.toUpperCase()} ${path} with a non-admin account`, async () => {
        // Valid token, but not an admin (no admin claims and not in admin_users)
        mockVerifyIdToken.mockResolvedValueOnce({
          uid: 'regular_user_123',
          email: 'regular_user@example.com',
          email_verified: true,
          role: 'USER', // regular user role
        });

        // Firestore query returns empty for admin_users
        mockFirestoreGet.mockResolvedValueOnce({ empty: true, docs: [] });

        let req = (request(app) as any)[method](path).set('Authorization', 'Bearer valid_user_token');
        if (body) {
          req = req.send(body);
        }

        const res = await req;
        expect(res.status).toBe(403);
        expect(res.body).toEqual({
          error: 'Forbidden: Access denied. You do not have administrative privileges.',
        });
        expect(res.body.data).toBeUndefined();
      });
    });
  });

  describe('Authorized Access (Valid Admin Token)', () => {
    it('should grant access to protected endpoints when token is valid and user is ACTIVE ADMIN in Firestore', async () => {
      mockVerifyIdToken.mockResolvedValue({
        uid: 'admin_123',
        email: 'admin@rebecca-ai.net',
        email_verified: true,
        role: 'ADMIN',
        admin: true,
      });
      mockFirestoreGet.mockResolvedValue({
        empty: false,
        docs: [{ data: () => ({ uid: 'admin_123', email: 'admin@rebecca-ai.net', role: 'ADMIN', status: 'ACTIVE' }) }],
      });

      const res = await request(app)
        .get('/api/v1/settings')
        .set('Authorization', 'Bearer valid_admin_token');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('NO_AUTH Local Bypass Cloud Runtime Guard', () => {
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      NO_AUTH: process.env.NO_AUTH,
      FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST,
      K_SERVICE: process.env.K_SERVICE,
      FUNCTION_TARGET: process.env.FUNCTION_TARGET,
      FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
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
      restoreEnvKey('NO_AUTH', savedEnv.NO_AUTH);
      restoreEnvKey('FIREBASE_AUTH_EMULATOR_HOST', savedEnv.FIREBASE_AUTH_EMULATOR_HOST);
      restoreEnvKey('K_SERVICE', savedEnv.K_SERVICE);
      restoreEnvKey('FUNCTION_TARGET', savedEnv.FUNCTION_TARGET);
      restoreEnvKey('FUNCTIONS_EMULATOR', savedEnv.FUNCTIONS_EMULATOR);
    });

    it.each([
      { label: 'Cloud Run (K_SERVICE set)', env: { NODE_ENV: 'development', K_SERVICE: 'rebecca-dashboard-bff' } },
      { label: 'staging NODE_ENV', env: { NODE_ENV: 'staging' } },
      { label: 'Cloud Functions without emulator flag', env: { NODE_ENV: 'development', FUNCTION_TARGET: 'api', FUNCTIONS_EMULATOR: '' } },
    ])('rejects NO_AUTH=true with 401 on $label even when emulator host is set', async ({ env }) => {
      delete process.env.K_SERVICE;
      delete process.env.FUNCTION_TARGET;
      delete process.env.FUNCTIONS_EMULATOR;
      process.env.NO_AUTH = 'true';
      process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
      Object.assign(process.env, env);

      const res = await request(app).get('/api/v1/settings');
      expect(res.status).toBe(401);
    });

    it('allows NO_AUTH=true only in non-cloud local emulator mode', async () => {
      delete process.env.K_SERVICE;
      delete process.env.FUNCTION_TARGET;
      delete process.env.FUNCTIONS_EMULATOR;
      process.env.NODE_ENV = 'test';
      process.env.NO_AUTH = 'true';
      process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';

      const res = await request(app).get('/api/v1/settings');
      expect(res.status).toBe(200);
    });
  });
});
