import express, { type Express } from 'express';
import request from 'supertest';
import { createLoungeApp } from '../../src/app';
import {
  createLoungeBatchRouter,
  type LoungeDreamingBatchService,
} from '../../src/features/dreaming/loungeDreaming.service';
import { createLoungeBatchAuthMiddleware } from '../../src/middleware/loungeBatchAuth';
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

interface ExpressLayer {
  readonly name: string;
  readonly handle: {
    readonly length?: number;
    readonly stack?: ExpressLayer[];
    readonly resetKey?: unknown;
  };
  readonly route?: {
    readonly path: string | string[];
    readonly methods: Record<string, boolean>;
    readonly stack: ExpressLayer[];
  };
}

interface DiscoveredRoute {
  readonly method: string;
  readonly path: string;
  readonly authMiddlewares: readonly string[];
}

const RECOGNIZED_AUTH_MIDDLEWARES = new Set([
  'loungeAuthMiddleware',
  'loungeBatchAuthMiddleware',
]);

/**
 * Exhaustive allowlist of intentionally unauthenticated routes in `lounge-backend`.
 * Every newly added route MUST sit inside an authenticated Security Zone (or carry
 * `loungeAuthMiddleware` / `loungeBatchAuthMiddleware`) or be explicitly approved here.
 */
const PUBLIC_ROUTE_ALLOWLIST = new Set([
  'POST /api/v1/lounge/webhooks/stripe',
  'GET /api/v1/lounge/health',
  'GET /api/v1/lounge/config',
  'POST /api/v1/lounge/auth/x/authorize',
  'POST /api/v1/lounge/auth/x/exchange',
  'POST /api/v1/lounge/auth/signup',
  'POST /api/v1/lounge/auth/login',
]);

function normalizePath(prefix: string, suffix: string): string {
  const joined = `${prefix}/${suffix}`.replace(/\/+/g, '/');
  if (joined.length > 1 && joined.endsWith('/')) {
    return joined.slice(0, -1);
  }
  return joined || '/';
}

function buildAppWithMountMap(build: () => Express): {
  app: Express;
  layerPrefixes: WeakMap<ExpressLayer, string>;
} {
  const layerPrefixes = new WeakMap<ExpressLayer, string>();
  const sampleRouter = express.Router() as unknown as {
    use: (...args: unknown[]) => unknown;
    stack: ExpressLayer[];
  };
  const routerProto = Object.getPrototypeOf(sampleRouter) as {
    use: (...args: unknown[]) => unknown;
  };
  const origRouterUse = routerProto.use;
  const origAppUse = express.application.use as (...args: unknown[]) => unknown;
  routerProto.use = function captureRouterUse(
    this: { stack: ExpressLayer[] },
    ...args: unknown[]
  ) {
    const before = this.stack.length;
    const prefix = typeof args[0] === 'string' ? args[0] : '/';
    const result = origRouterUse.apply(this, args);
    for (let i = before; i < this.stack.length; i += 1) {
      if (!layerPrefixes.has(this.stack[i])) {
        layerPrefixes.set(this.stack[i], prefix);
      }
    }
    return result;
  };
  express.application.use = function captureAppUse(
    this: Express,
    ...args: unknown[]
  ) {
    const appRouter = this.router as unknown as { stack: ExpressLayer[] };
    const before = appRouter ? appRouter.stack.length : 0;
    const prefix = typeof args[0] === 'string' ? args[0] : '/';
    const result = origAppUse.apply(this, args);
    const afterRouter = this.router as unknown as { stack: ExpressLayer[] };
    if (afterRouter) {
      for (let i = before; i < afterRouter.stack.length; i += 1) {
        layerPrefixes.set(afterRouter.stack[i], prefix);
      }
    }
    return result;
  } as typeof express.application.use;

  try {
    const app = build();
    return { app, layerPrefixes };
  } finally {
    routerProto.use = origRouterUse;
    express.application.use = origAppUse as typeof express.application.use;
  }
}

function collectRoutes(
  stack: readonly ExpressLayer[],
  layerPrefixes: WeakMap<ExpressLayer, string>,
  basePrefix = '',
  inheritedAuth: readonly string[] = [],
): DiscoveredRoute[] {
  const routes: DiscoveredRoute[] = [];
  const activeAuth = [...inheritedAuth];

  for (const layer of stack) {
    if (RECOGNIZED_AUTH_MIDDLEWARES.has(layer.name)) {
      const mountPrefix = layerPrefixes.get(layer) ?? '/';
      if (mountPrefix === '/') {
        activeAuth.push(layer.name);
      }
      continue;
    }

    if (layer.route) {
      const routePaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const terminalHandlerIndex = layer.route.stack.length - 1;
      const routeAuth = [
        ...activeAuth,
        ...layer.route.stack
          .slice(0, Math.max(0, terminalHandlerIndex))
          .map((rl) => rl.name)
          .filter((name) => RECOGNIZED_AUTH_MIDDLEWARES.has(name)),
      ];
      for (const routePath of routePaths) {
        const fullPath = normalizePath(basePrefix, routePath);
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled) {
            routes.push({
              method: method.toUpperCase(),
              path: fullPath,
              authMiddlewares: routeAuth,
            });
          }
        }
      }
      continue;
    }

    if (Array.isArray(layer.handle?.stack)) {
      const mountPrefix = layerPrefixes.get(layer) ?? '/';
      const nextPrefix = normalizePath(basePrefix, mountPrefix);
      routes.push(...collectRoutes(layer.handle.stack, layerPrefixes, nextPrefix, activeAuth));
    }
  }

  return routes;
}

describe('Lounge Backend Route-Security Architecture Fitness Tests', () => {
  function createFitnessApp() {
    const harness = setupBillingAppHarness();
    const fakeDreamingService = {
      runNightlyConsolidation: jest.fn(),
    } as unknown as LoungeDreamingBatchService;
    const requireBatchAuth = createLoungeBatchAuthMiddleware({
      nodeEnv: 'test',
      isCloudRun: false,
      batchSecretKey: 'test-batch-secret',
    });
    return buildAppWithMountMap(() =>
      createLoungeApp({
        ...harness.deps,
        batchRouter: createLoungeBatchRouter(fakeDreamingService, requireBatchAuth),
      }),
    );
  }

  it('enforces app-level trust proxy, helmet, global rate limit, and trailing 4-arg error boundary', () => {
    const { app } = createFitnessApp();
    const stack = (app.router as unknown as { stack: ExpressLayer[] }).stack;

    expect(app.get('trust proxy')).toBe(1);
    expect(stack.some((layer) => layer.name === 'helmetMiddleware')).toBe(true);
    expect(stack.some((layer) => layer.name === 'loungeNoStoreMiddleware')).toBe(true);
    expect(stack.some((layer) => typeof layer.handle?.resetKey === 'function')).toBe(true);

    const lastLayer = stack[stack.length - 1];
    expect(lastLayer.name).toBe('loungeGlobalErrorBoundary');
    expect(lastLayer.handle.length).toBe(4);
  });

  it('guarantees every registered route enforces Lounge or Batch auth unless explicitly allowlisted', () => {
    const { app, layerPrefixes } = createFitnessApp();
    const stack = (app.router as unknown as { stack: ExpressLayer[] }).stack;
    const routes = collectRoutes(stack, layerPrefixes);

    expect(routes.length).toBeGreaterThanOrEqual(20);

    const discoveredPublicKeys = new Set<string>();
    const unprotectedUnexpected: string[] = [];

    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      if (route.authMiddlewares.length === 0) {
        discoveredPublicKeys.add(key);
        if (!PUBLIC_ROUTE_ALLOWLIST.has(key)) {
          unprotectedUnexpected.push(key);
        }
      }
    }

    expect(unprotectedUnexpected).toEqual([]);
    for (const allowlisted of PUBLIC_ROUTE_ALLOWLIST) {
      expect(discoveredPublicKeys.has(allowlisted)).toBe(true);
    }
  });

  it('sets Cache-Control: no-store, helmet headers, and handles malformed JSON cleanly', async () => {
    const { app } = createFitnessApp();

    const healthRes = await request(app).get('/api/v1/lounge/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['cache-control']).toBe('no-store');
    expect(healthRes.headers['x-powered-by']).toBeUndefined();
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');

    const badJsonRes = await request(app)
      .post('/api/v1/lounge/auth/login')
      .set('Content-Type', 'application/json')
      .send('{broken');
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.headers['cache-control']).toBe('no-store');
    expect(badJsonRes.body).toEqual({ error: 'Malformed JSON request body' });

    // Disabled emulator endpoint returns 404 (not shadowed by zone-level auth 401)
    const emuRes = await request(app).get('/api/v1/lounge/auth/x/emulator-authorize');
    expect(emuRes.status).toBe(404);
  });
});
