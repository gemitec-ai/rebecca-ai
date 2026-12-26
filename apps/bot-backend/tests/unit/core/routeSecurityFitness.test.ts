import express, { type Express } from 'express';
import request from 'supertest';
import config, { type BotRuntimeConfig } from '../../../src/config';
import { createApp } from '../../../src/index';
import { createMockDeps } from './testUtils';
import type { AppDependencies } from '../../../src/types';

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
  'batchAuthMiddleware',
  'workerAuthMiddleware',
]);

/**
 * Exhaustive allowlist of intentionally unauthenticated routes in `bot-backend`.
 * Every newly added route MUST either traverse a recognized OIDC/worker auth middleware
 * or be explicitly approved here with justification.
 */
const PUBLIC_ROUTE_ALLOWLIST = new Set([
  'POST /api/v1/webhooks/stripe',
  'GET /api/v1/support/verify-session',
  'GET /api/v1/support/credits',
  'GET /api/v1/support/plans',
  'GET /api/v1/support/rewards/download',
]);

function normalizePath(prefix: string, suffix: string): string {
  const joined = `${prefix}/${suffix}`.replace(/\/+/g, '/');
  if (joined.length > 1 && joined.endsWith('/')) {
    return joined.slice(0, -1);
  }
  return joined || '/';
}

/**
 * Constructs an Express 5 app while capturing exact mount prefixes for each pushed router layer.
 */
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

describe('Bot Backend Route-Security Architecture Fitness Tests', () => {
  const testRuntimeConfig: BotRuntimeConfig = {
    ...config,
    batchSecret: 'test_secret',
    gcp: { ...config.gcp, workerUrl: undefined },
    xApi: { ...config.xApi, myUserId: 'test_user_id', targetListId: 'test_list_id' },
    limits: { ...config.limits, publicIpRateLimit: 10 },
    support: { ...config.support, stripeWebhookSecret: 'whsec_test_secret' },
  };

  function createFitnessApp() {
    const mockDeps = createMockDeps() as unknown as Partial<AppDependencies>;
    return buildAppWithMountMap(() => createApp(mockDeps, testRuntimeConfig));
  }

  it('enforces app-level trust proxy, helmet, rate limiters, and trailing 4-arg error boundary', () => {
    const { app } = createFitnessApp();
    const stack = (app.router as unknown as { stack: ExpressLayer[] }).stack;

    expect(app.get('trust proxy')).toBe(1);
    expect(stack.some((layer) => layer.name === 'helmetMiddleware')).toBe(true);

    const lastLayer = stack[stack.length - 1];
    expect(lastLayer.name).toBe('botGlobalErrorBoundary');
    expect(lastLayer.handle.length).toBe(4);

    // Every mounted zone router (/api/v1, /batch, /worker) carries a rate limiter middleware.
    const zoneRouters = stack.filter((layer) => Array.isArray(layer.handle?.stack));
    expect(zoneRouters.length).toBe(3);
    for (const zone of zoneRouters) {
      const hasRateLimiter = zone.handle.stack!.some(
        (sub) => typeof sub.handle?.resetKey === 'function',
      );
      expect(hasRateLimiter).toBe(true);
    }
  });

  it('guarantees every registered route either enforces OIDC/worker auth or is allowlisted as public', () => {
    const { app, layerPrefixes } = createFitnessApp();
    const stack = (app.router as unknown as { stack: ExpressLayer[] }).stack;
    const routes = collectRoutes(stack, layerPrefixes);

    expect(routes.length).toBeGreaterThanOrEqual(15);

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

  it('isolates Stripe webhooks from publicRateLimiter, sets helmet headers, and returns JSON 400 on malformed JSON', async () => {
    const { app } = createFitnessApp();

    const plansRes = await request(app).get('/api/v1/support/plans');
    expect(plansRes.status).toBe(200);
    expect(plansRes.headers['x-powered-by']).toBeUndefined();
    expect(plansRes.headers['x-content-type-options']).toBe('nosniff');
    expect(plansRes.headers['ratelimit-limit']).toBeDefined();

    // Stripe webhook bypasses publicRateLimiter (never emits RateLimit headers)
    const webhookRes = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send('{}');
    expect(webhookRes.status).toBe(400);
    expect(webhookRes.headers['ratelimit-limit']).toBeUndefined();

    // Malformed JSON handled by centralized JSON error boundary (no HTML stack trace)
    const badJsonRes = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.headers['content-type']).toContain('application/json');
    expect(badJsonRes.body).toEqual({ error: 'Malformed JSON request body' });

    // Oversized JSON payload returns 413 JSON
    const hugeRes = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send({ pad: 'a'.repeat(1_100_000) });
    expect(hugeRes.status).toBe(413);
    expect(hugeRes.body).toEqual({ error: 'Request payload too large' });
  });
});
