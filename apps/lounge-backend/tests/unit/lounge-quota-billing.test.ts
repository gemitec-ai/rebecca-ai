import crypto from 'node:crypto';
import { Timestamp, type Firestore } from '@google-cloud/firestore';
import request from 'supertest';
import Stripe from 'stripe';
import { getCollections } from '@rebecca/db';
import type {
  LoungeCreditLotDoc,
  LoungeSubscriptionDoc,
  LoungeTrialGrantDoc,
  LoungeUserDisclaimerConsent,
} from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import {
  assertSafeStripeKeyConfiguration,
  loadLoungeRuntimeConfig,
  loadTrialHmacKeyring,
} from '../../src/config/loungeConfig';
import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';
import {
  computeTrialGrantRetainUntilIso,
  LOUNGE_TRIAL_GRANT_RETENTION_YEARS,
} from '../../src/features/billing/domain/loungeCatalog.constants';
import { resolveClientGeo } from '../../src/utils/clientGeo';
import { LoungeConflictError } from '../../src/utils/errors';
import {
  computeActiveTrialGrantHash,
  computeAllTrialGrantHashes,
  computeTrialHmacDigest,
} from '../../src/utils/trialGrantHmac';
import {
  applySubscriptionTransition,
  buildQuotaBreakdownAndWarning,
  evaluateLazyQuotaState,
  nextLocalMidnightAfter,
  resolveNextDailyResetIso,
} from '../../src/features/billing/domain/loungeQuota.engine';
import { FirestoreLoungeQuotaRepository } from '../../src/features/billing/repositories/loungeQuota.repository';
import { DisabledLoungeStripeGatewayAdapter } from '../../src/features/billing/adapters/disabledLoungeStripeGateway.adapter';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { maskCheckoutSessionId } from '../../src/features/billing/usecases/loungeBilling.usecase';
import {
  parseAndValidateCreateCheckoutRequest,
  parseAndValidateEuWithdrawalRequest,
  parseAndValidatePortalRequest,
  parseAndValidateVerifyCheckoutRequest,
  parseOrdersQueryParams,
} from '../../src/features/billing/validators/loungeBilling.validator';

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

interface FakeConverter<T> {
  toFirestore(data: T): Record<string, unknown>;
  fromFirestore(snap: { id: string; data(): Record<string, unknown> }): T;
}

interface FakeFilter {
  readonly field: string;
  readonly op: string;
  readonly value: unknown;
}

interface FakeOrderBy {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
}

function cloneFirestoreValue<V>(val: V): V {
  if (val instanceof Timestamp) {
    return new Timestamp(val.seconds, val.nanoseconds) as unknown as V;
  }
  if (val instanceof Date) {
    return new Date(val.getTime()) as unknown as V;
  }
  if (Array.isArray(val)) {
    return val.map((item) => cloneFirestoreValue(item)) as unknown as V;
  }
  if (typeof val === 'object' && val !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = cloneFirestoreValue(v);
      }
    }
    return out as V;
  }
  return val;
}

function createInMemoryFirestore() {
  const store = new Map<string, Map<string, Record<string, unknown>>>();

  const ensureCollectionMap = (name: string): Map<string, Record<string, unknown>> => {
    let map = store.get(name);
    if (!map) {
      map = new Map<string, Record<string, unknown>>();
      store.set(name, map);
    }
    return map;
  };

  const readField = (raw: Record<string, unknown>, id: string, field: string): unknown => {
    if (field === '__name__') {
      return id;
    }
    return raw[field];
  };

  const compareValues = (a: unknown, b: unknown): number => {
    if (a === b) return 0;
    if (typeof a === 'boolean' && typeof b === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a ?? '').localeCompare(String(b ?? ''));
  };

  const makeDocRef = <T>(
    collectionName: string,
    id: string,
    converter?: FakeConverter<T>,
  ) => {
    const colMap = ensureCollectionMap(collectionName);
    const refObj = {
      id,
      path: `${collectionName}/${id}`,
      collectionName,
      get: async () => {
        const raw = colMap.get(id);
        if (!raw) {
          return { id, ref: refObj, exists: false, data: () => undefined };
        }
        const clone = cloneFirestoreValue(raw);
        const converted = converter
          ? converter.fromFirestore({ id, data: () => clone })
          : (clone as unknown as T);
        return {
          id,
          ref: refObj,
          exists: true,
          data: () => converted,
        };
      },
      set: async (data: T) => {
        const serialized = converter
          ? converter.toFirestore(data)
          : (cloneFirestoreValue(data) as unknown as Record<string, unknown>);
        colMap.set(id, cloneFirestoreValue(serialized));
      },
      delete: async () => {
        colMap.delete(id);
      },
    };
    return refObj;
  };

  const makeQuery = <T>(
    collectionName: string,
    converter: FakeConverter<T> | undefined,
    filters: FakeFilter[] = [],
    orders: FakeOrderBy[] = [],
    limitCount?: number,
    offsetCount?: number,
    afterId?: string,
  ) => {
    const evaluateRows = () => {
      const colMap = ensureCollectionMap(collectionName);
      let entries = Array.from(colMap.entries()).map(([id, raw]) => {
        const clone = cloneFirestoreValue(raw);
        const data = converter
          ? converter.fromFirestore({ id, data: () => clone })
          : (clone as unknown as T);
        return { id, raw: clone, data };
      });

      for (const f of filters) {
        entries = entries.filter(({ id, raw, data }) => {
          const obj = data as unknown as Record<string, unknown>;
          const candidate =
            obj[f.field] !== undefined ? obj[f.field] : readField(raw, id, f.field);
          if (f.op === '==') {
            return candidate === f.value;
          }
          if (f.op === 'in' && Array.isArray(f.value)) {
            return f.value.includes(candidate);
          }
          return false;
        });
      }

      if (orders.length > 0) {
        entries.sort((a, b) => {
          for (const o of orders) {
            const left = readField(a.data as unknown as Record<string, unknown>, a.id, o.field);
            const right = readField(b.data as unknown as Record<string, unknown>, b.id, o.field);
            const cmp = compareValues(left, right);
            if (cmp !== 0) {
              return o.direction === 'desc' ? -cmp : cmp;
            }
          }
          return 0;
        });
      }

      if (afterId) {
        const idx = entries.findIndex((e) => e.id === afterId);
        if (idx !== -1) {
          entries = entries.slice(idx + 1);
        }
      }
      if (offsetCount && offsetCount > 0) {
        entries = entries.slice(offsetCount);
      }
      if (limitCount !== undefined) {
        entries = entries.slice(0, limitCount);
      }
      return entries;
    };

    return {
      where(field: string, op: string, value: unknown) {
        return makeQuery(
          collectionName,
          converter,
          [...filters, { field, op, value }],
          orders,
          limitCount,
          offsetCount,
          afterId,
        );
      },
      orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
        return makeQuery(
          collectionName,
          converter,
          filters,
          [...orders, { field, direction }],
          limitCount,
          offsetCount,
          afterId,
        );
      },
      startAfter(cursorSnap: { id: string }) {
        return makeQuery(
          collectionName,
          converter,
          filters,
          orders,
          limitCount,
          offsetCount,
          cursorSnap.id,
        );
      },
      offset(n: number) {
        return makeQuery(collectionName, converter, filters, orders, limitCount, n, afterId);
      },
      limit(n: number) {
        return makeQuery(collectionName, converter, filters, orders, n, offsetCount, afterId);
      },
      count() {
        return {
          get: async () => ({
            data: () => ({ count: evaluateRows().length }),
          }),
        };
      },
      get: async () => {
        const rows = evaluateRows();
        const docs = rows.map((row) => ({
          id: row.id,
          exists: true,
          ref: makeDocRef(collectionName, row.id, converter),
          data: () => row.data,
        }));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  };

  const makeCollection = <T>(collectionName: string, converter?: FakeConverter<T>) => {
    const baseQuery = makeQuery<T>(collectionName, converter);
    return {
      ...baseQuery,
      withConverter<U>(nextConverter: FakeConverter<U>) {
        return makeCollection<U>(collectionName, nextConverter);
      },
      doc(id?: string) {
        return makeDocRef(collectionName, id ?? `auto_${crypto.randomUUID().slice(0, 8)}`, converter);
      },
    };
  };

  const firestoreInstance = {
    collection: (name: string) => makeCollection(name),
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(refs.map((r) => r.get())),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete: (ref: { delete: () => Promise<void> }) => {
          ops.push(() => ref.delete());
        },
        set: <T>(ref: { set: (data: T) => Promise<void> }, data: T) => {
          ops.push(() => ref.set(data));
        },
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    runTransaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> => {
      const stagedWrites: Array<() => Promise<void>> = [];
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: <T>(ref: { set: (data: T) => Promise<void> }, data: T) => {
          stagedWrites.push(() => ref.set(data));
        },
        delete: (ref: { delete: () => Promise<void> }) => {
          stagedWrites.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const write of stagedWrites) {
        await write();
      }
      return result;
    },
  };

  return {
    firestore: firestoreInstance as unknown as Firestore,
    store,
  };
}

function validConsent(version = 1): LoungeUserDisclaimerConsent {
  return {
    disclaimerVersion: version,
    agreedToGeminiTrainingUsage: true,
    agreedToZeroPiiProhibition: true,
    agreedToOneWayMemoryIsolation: true,
    agreedToNonEeaEligibility: true,
    scrolledToBottomAt: '2026-11-22T12:00:00.000Z',
    consentedAt: '2026-11-22T12:00:05.000Z',
  };
}

function createSignedWebhookArgs(payload: Record<string, unknown>, secret = 'whsec_test_secret') {
  const rawText = JSON.stringify(payload);
  const rawBody = Buffer.from(rawText, 'utf8');
  const timestamp = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawText}`, 'utf8')
    .digest('hex');
  return {
    rawBody,
    rawText,
    signature: `t=${timestamp},v1=${sig}`,
    secret,
  };
}

describe('Private Lounge Config, Hybrid Quota Engine & Stripe Billing Lifecycle', () => {
  describe('loungeConfig, Stripe Test-Key Guard & HMAC Keyring', () => {
    it('blocks all Stripe *_live_* keys outside production and allows them in production', () => {
      const keyNames = [
        'STRIPE_SECRET_KEY',
        'STRIPE_PUBLISHABLE_KEY',
        'LOUNGE_STRIPE_SECRET_KEY',
        'LOUNGE_STRIPE_PUBLISHABLE_KEY',
      ] as const;
      const livePrefixes = ['sk_live_abc', 'rk_live_abc', 'pk_live_abc'] as const;

      for (const keyName of keyNames) {
        for (const liveVal of livePrefixes) {
          expect(() =>
            assertSafeStripeKeyConfiguration({ NODE_ENV: 'development', [keyName]: liveVal }),
          ).toThrow(/Refusing live Stripe key/);
          expect(() =>
            assertSafeStripeKeyConfiguration({ [keyName]: liveVal }),
          ).toThrow(/Refusing live Stripe key/);
        }
      }

      expect(() =>
        assertSafeStripeKeyConfiguration({
          NODE_ENV: 'test',
          STRIPE_SECRET_KEY: 'sk_test_123',
          STRIPE_PUBLISHABLE_KEY: 'pk_test_123',
        }),
      ).not.toThrow();
      expect(() =>
        assertSafeStripeKeyConfiguration({
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_prod_only',
        }),
      ).not.toThrow();
      expect(() =>
        assertSafeStripeKeyConfiguration({
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_test_forbidden_in_prod',
        }),
      ).toThrow(/Refusing test Stripe key/);
      expect(() =>
        assertSafeStripeKeyConfiguration({
          NODE_ENV: 'production',
          STRIPE_PUBLISHABLE_KEY: 'pk_test_forbidden_in_prod',
        }),
      ).toThrow(/Refusing test Stripe key/);
    });

    it('resolves Geo-IP countries via single trusted header, EEA flags, currency locks, and rotated HMAC keyrings', () => {
      expect(resolveClientGeo({ 'x-client-country': 'jp' })).toEqual({
        countryCode: 'JP',
        isEeaResident: false,
        currency: 'JPY',
        hasTrustedGeoHeader: true,
      });
      expect(
        resolveClientGeo({ 'cf-ipcountry': 'de' }, { trustedGeoHeader: 'cf-ipcountry' }),
      ).toEqual({
        countryCode: 'DE',
        isEeaResident: true,
        currency: 'USD',
        hasTrustedGeoHeader: true,
      });
      expect(
        resolveClientGeo({ 'x-country-code': 'jp' }, { trustedGeoHeader: 'x-country-code' }),
      ).toEqual({
        countryCode: 'JP',
        isEeaResident: false,
        currency: 'JPY',
        hasTrustedGeoHeader: true,
      });
      expect(
        resolveClientGeo({ 'x-country-code': 'de' }, { trustedGeoHeader: 'x-country-code' }),
      ).toEqual({
        countryCode: 'DE',
        isEeaResident: true,
        currency: 'USD',
        hasTrustedGeoHeader: true,
      });
      // Unconfigured fallback headers are ignored even if present (anti-header-spoofing)
      expect(
        resolveClientGeo({ 'cf-ipcountry': 'DE', 'x-client-country': 'JP' }),
      ).toEqual({
        countryCode: 'JP',
        isEeaResident: false,
        currency: 'JPY',
        hasTrustedGeoHeader: true,
      });
      expect(
        resolveClientGeo({ 'cf-ipcountry': 'DE' }),
      ).toEqual({
        countryCode: 'JP',
        isEeaResident: false,
        currency: 'JPY',
        hasTrustedGeoHeader: false,
      });
      expect(resolveClientGeo({ 'x-client-country': 'invalid' }, { defaultCountryCode: 'GB' })).toEqual({
        countryCode: 'GB',
        isEeaResident: true,
        currency: 'USD',
        hasTrustedGeoHeader: false,
      });
      expect(
        resolveClientGeo({ 'x-client-country': 'US' }, { existingPreferredCurrency: 'JPY' }),
      ).toEqual({
        countryCode: 'US',
        isEeaResident: false,
        currency: 'JPY',
        hasTrustedGeoHeader: true,
      });

      expect(() =>
        loadTrialHmacKeyring({ NODE_ENV: 'test', LOUNGE_TRIAL_HMAC_KEYS: '{bad' }),
      ).toThrow(/Invalid JSON in LOUNGE_TRIAL_HMAC_KEYS/);
      expect(() =>
        loadTrialHmacKeyring({ NODE_ENV: 'test', LOUNGE_TRIAL_HMAC_KEYS: '["a"]' }),
      ).toThrow(/must be a JSON object/);
      expect(() =>
        loadTrialHmacKeyring({ NODE_ENV: 'test', LOUNGE_TRIAL_HMAC_KEYS: '{"0":"abc"}' }),
      ).toThrow(/Invalid HMAC key entry/);
      expect(() => loadTrialHmacKeyring({ NODE_ENV: 'production' })).toThrow(
        /required outside local emulator mode/,
      );

      const rotated = loadTrialHmacKeyring({
        NODE_ENV: 'production',
        LOUNGE_TRIAL_HMAC_KEYS: '{"1":"old-sec","3":"new-sec"}',
      });
      expect(rotated.activeVersion).toBe(3);
      const hashes = computeAllTrialGrantHashes('100001', rotated);
      expect(hashes.map((h) => h.keyVersion)).toEqual([3, 1]);
      expect(computeActiveTrialGrantHash('100001', rotated).keyVersion).toBe(3);
      expect(() => computeTrialHmacDigest('   ', 'sec')).toThrow(/must not be empty/);
      expect(() =>
        computeActiveTrialGrantHash('100001', { activeVersion: 99, keys: rotated.keys }),
      ).toThrow(/Missing HMAC secret/);
    });

    it('validates runtime env config fail-fast rules, production secrets, placeholders, and origin protocols', () => {
      const validProdEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'proj-1',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com/',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec',
        LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
        LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
        FIREBASE_WEB_API_KEY: 'api-key-1',
        FIREBASE_WEB_APP_ID: 'app-id-1',
        LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
        STRIPE_SECRET_KEY: 'sk_live_prod_secret',
        STRIPE_WEBHOOK_SECRET: 'whsec_prod_secret',
        STRIPE_PRICE_TRIAL_JPY: 'price_prod_trial_jpy',
        STRIPE_PRICE_CHARGE_JPY: 'price_prod_charge_jpy',
        STRIPE_PRICE_STANDARD_JPY: 'price_prod_standard_jpy',
        STRIPE_PRICE_TRIAL_USD: 'price_prod_trial_usd',
        STRIPE_PRICE_CHARGE_USD: 'price_prod_charge_usd',
        STRIPE_PRICE_STANDARD_USD: 'price_prod_standard_usd',
        GEMINI_API_KEY: 'gemini-prod-key',
        LOUNGE_X_OAUTH2_CLIENT_ID: 'prod-x-oauth2-cid',
        LOUNGE_X_OAUTH2_CLIENT_SECRET: 'prod-x-oauth2-csecret',
        LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
        IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
      };

      expect(() => loadLoungeRuntimeConfig({ K_SERVICE: 'lounge-bff' })).toThrow(
        /NODE_ENV is required when running on Cloud Run/,
      );
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, ALLOW_GEO_FALLBACK_COUNTRY: 'true' }),
      ).toThrow(/ALLOW_GEO_FALLBACK_COUNTRY=true is forbidden/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }),
      ).toThrow(/Refusing local emulator environment variable FIRESTORE_EMULATOR_HOST/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }),
      ).toThrow(/Refusing local emulator environment variable FIREBASE_AUTH_EMULATOR_HOST/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, USE_FIREBASE_EMULATORS: 'true' }),
      ).toThrow(/USE_FIREBASE_EMULATORS=true is forbidden/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_BATCH_OIDC_AUDIENCE: undefined }),
      ).toThrow(/LOUNGE_BATCH_OIDC_AUDIENCE and LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL are required/);
      expect(() =>
        loadLoungeRuntimeConfig({
          ...validProdEnv,
          LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: undefined,
        }),
      ).toThrow(/LOUNGE_BATCH_OIDC_AUDIENCE and LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL are required/);
      expect(() =>
        loadLoungeRuntimeConfig({
          ...validProdEnv,
          LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'not-an-email',
        }),
      ).toThrow(/must contain comma-separated valid service account emails/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_TRUSTED_GEO_HEADER: 'x-untrusted' }),
      ).toThrow(/Unsupported LOUNGE_TRUSTED_GEO_HEADER/);
      expect(
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_TRUSTED_GEO_HEADER: 'cf-ipcountry' })
          .trustedGeoHeader,
      ).toBe('cf-ipcountry');
      expect(
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_TRUSTED_GEO_HEADER: 'x-country-code' })
          .trustedGeoHeader,
      ).toBe('x-country-code');
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_FIREBASE_TENANT_ID: undefined }),
      ).toThrow(/LOUNGE_FIREBASE_TENANT_ID is required/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, CORS_ALLOWED_ORIGINS: 'http://lounge.example.com' }),
      ).toThrow(/CORS_ALLOWED_ORIGINS must use https:\/\/ in production/);

      // Staging must also block all local emulator, geo-fallback, http:// origin, OIDC, and OAuth2 bypasses
      const validStagingEnv: NodeJS.ProcessEnv = {
        ...validProdEnv,
        NODE_ENV: 'staging',
        STRIPE_SECRET_KEY: 'sk_test_staging_secret',
        STRIPE_WEBHOOK_SECRET: 'whsec_staging_secret',
        STRIPE_PRICE_TRIAL_JPY: 'price_staging_trial_jpy',
        STRIPE_PRICE_CHARGE_JPY: 'price_staging_charge_jpy',
        STRIPE_PRICE_STANDARD_JPY: 'price_staging_standard_jpy',
        STRIPE_PRICE_TRIAL_USD: 'price_staging_trial_usd',
        STRIPE_PRICE_CHARGE_USD: 'price_staging_charge_usd',
        STRIPE_PRICE_STANDARD_USD: 'price_staging_standard_usd',
      };
      expect(loadLoungeRuntimeConfig(validStagingEnv).isDeployedEnv).toBe(true);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validStagingEnv, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }),
      ).toThrow(/Refusing local emulator environment variable/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validStagingEnv, ALLOW_GEO_FALLBACK_COUNTRY: 'true' }),
      ).toThrow(/ALLOW_GEO_FALLBACK_COUNTRY=true is forbidden/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validStagingEnv, CORS_ALLOWED_ORIGINS: 'http://staging.example.com' }),
      ).toThrow(/must use https:\/\/ in production/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validStagingEnv, LOUNGE_X_OAUTH2_CLIENT_ID: undefined, LOUNGE_X_OAUTH2_CLIENT_SECRET: undefined }),
      ).toThrow(/LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/);

      // Free-only launch (all STRIPE_* omitted in production) boots cleanly with COMING_SOON catalog
      const freeOnlyProdEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'proj-free',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec',
        LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
        LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
        FIREBASE_WEB_API_KEY: 'api-key-1',
        FIREBASE_WEB_APP_ID: 'app-id-1',
        LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
        GEMINI_API_KEY: 'gemini-prod-key',
        LOUNGE_X_OAUTH2_CLIENT_ID: 'free-x-oauth2-cid',
        LOUNGE_X_OAUTH2_CLIENT_SECRET: 'free-x-oauth2-csecret',
        SUPPORT_CONTACT_EMAIL: 'support@example.com',
        LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
        IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
      };
      const freeOnlyCfg = loadLoungeRuntimeConfig(freeOnlyProdEnv);
      expect(freeOnlyCfg.billingEnabled).toBe(false);
      expect(freeOnlyCfg.contactEmail).toBe('support [at mark] example.com');
      expect(freeOnlyCfg.stripePriceIds.JPY.STANDARD_MONTHLY).toBeNull();

      // Partial Stripe config (e.g. Trial+Charge active while Standard Monthly is unset -> null/COMING_SOON)
      const partialProdCfg = loadLoungeRuntimeConfig({
        ...freeOnlyProdEnv,
        STRIPE_SECRET_KEY: 'sk_live_partial',
        STRIPE_WEBHOOK_SECRET: 'whsec_partial',
        STRIPE_PRICE_TRIAL_JPY: 'price_live_trial',
        STRIPE_PRICE_CHARGE_JPY: 'price_live_charge',
      });
      expect(partialProdCfg.billingEnabled).toBe(true);
      expect(partialProdCfg.stripePriceIds.JPY.TRIAL_TICKET_50).toBe('price_live_trial');
      expect(partialProdCfg.stripePriceIds.JPY.STANDARD_MONTHLY).toBeNull();
      expect(() =>
        loadLoungeRuntimeConfig({ NODE_ENV: 'production', LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec' }),
      ).toThrow(/GCP_PROJECT_ID/);
      expect(() =>
        loadLoungeRuntimeConfig({
          ...validProdEnv,
          LOUNGE_PUBLIC_ORIGIN: 'ftp://invalid.example.com',
        }),
      ).toThrow(/Invalid URL protocol/);
      expect(() =>
        loadLoungeRuntimeConfig({
          ...validProdEnv,
          CORS_ALLOWED_ORIGINS: 'https://lounge.example.com, *',
        }),
      ).toThrow(/wildcard/);
      expect(() =>
        loadLoungeRuntimeConfig({
          ...validProdEnv,
          STRIPE_PRICE_TRIAL_JPY: 'price_test_trial_jpy',
        }),
      ).toThrow(/Refusing placeholder Stripe Price ID/);
      expect(() => loadLoungeRuntimeConfig({ ...validProdEnv, PORT: 'invalid' })).toThrow(
        /Invalid positive integer/,
      );
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_IMAGE_SIMILARITY_THRESHOLD: 'NaN' }),
      ).toThrow(/Invalid number/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_PHASE2_EEA_ENABLED: 'maybe' }),
      ).toThrow(/Invalid boolean value/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_IMAGE_SIMILARITY_THRESHOLD: '1.5' }),
      ).toThrow(/Invalid number/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_GEMINI_THINKING_LEVEL: 'ULTRA' }),
      ).toThrow(/Invalid thinking level/);
      expect(() => loadLoungeRuntimeConfig({ ...validProdEnv, GEMINI_API_KEY: undefined })).toThrow(
        /GEMINI_API_KEY is required/,
      );

      const defaultCfg = loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_GEMINI_THINKING_LEVEL: '   ' });
      expect(defaultCfg.geminiThinkingLevel).toBe('MEDIUM');
      expect(defaultCfg.geminiMaxOutputTokens).toBe(2048);
      expect(defaultCfg.imageSimilarityThreshold).toBe(0.35);
      expect(
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_GEMINI_THINKING_LEVEL: 'MINIMAL' })
          .geminiThinkingLevel,
      ).toBe('MINIMAL');
      expect(
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_GEMINI_THINKING_LEVEL: 'HIGH' })
          .geminiThinkingLevel,
      ).toBe('HIGH');

      const cfg = loadLoungeRuntimeConfig({
        ...validProdEnv,
        LOUNGE_GEMINI_THINKING_LEVEL: 'low',
        LOUNGE_MAX_OUTPUT_TOKENS: '9999',
        NO_AUTH: 'true',
        BATCH_SECRET_KEY: 'ignored-in-prod',
        LOUNGE_DISCLAIMER_VERSION: '2',
        ALLOW_GEO_FALLBACK_COUNTRY: 'false',
        LOUNGE_IMAGE_SIMILARITY_THRESHOLD: '0.75',
      });
      expect(cfg.port).toBe(8083);
      expect(cfg.geminiChatModel).toBe('gemini-3.5-flash-lite');
      expect(cfg.geminiSearchModel).toBe('gemini-3.1-flash-lite');
      expect(cfg.geminiDreamingModel).toBe('gemini-3.1-flash-lite');
      expect(cfg.geminiEmbeddingModel).toBe('gemini-embedding-2');
      expect(cfg.geminiThinkingLevel).toBe('LOW');
      expect(cfg.geminiMaxOutputTokens).toBe(4096);
      expect(cfg.disclaimerVersion).toBe(2);
      expect(cfg.imageSimilarityThreshold).toBe(0.75);
      expect(cfg.noAuth).toBe(false);
      expect(cfg.batchSecretKey).toBeUndefined();
      expect(cfg.allowDefaultGeoFallback).toBe(false);
      expect(cfg.loungePublicOrigin).toBe('https://lounge.example.com');
      expect(cfg.legalUrls.tosUrl).toBe('https://rebecca-ai.net/tos');
      expect(cfg.firebaseWebConfig?.projectId).toBe('proj-1');
      expect(cfg.firebaseWebConfig?.tenantId).toBe('tenant-lounge');
      expect(cfg.allowedXUserIds).toBeUndefined();

      const alphaCfg = loadLoungeRuntimeConfig({
        ...validProdEnv,
        LOUNGE_ALLOWED_X_USER_IDS: ' 1000000001 , 1000000002 ',
        LOUNGE_GEMINI_SEARCH_MODEL: ' custom-search-model ',
        LOUNGE_GEMINI_DREAMING_MODEL: ' custom-dreaming-model ',
      });
      expect(Array.from(alphaCfg.allowedXUserIds ?? [])).toEqual(['1000000001', '1000000002']);
      expect(alphaCfg.geminiSearchModel).toBe('custom-search-model');
      expect(alphaCfg.geminiDreamingModel).toBe('custom-dreaming-model');

      const blankModelCfg = loadLoungeRuntimeConfig({
        ...validProdEnv,
        LOUNGE_GEMINI_SEARCH_MODEL: '   ',
        LOUNGE_GEMINI_DREAMING_MODEL: '   ',
      });
      expect(blankModelCfg.geminiSearchModel).toBe('gemini-3.1-flash-lite');
      expect(blankModelCfg.geminiDreamingModel).toBe('gemini-3.1-flash-lite');

      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_ALLOWED_X_USER_IDS: '@handle_not_allowed' }),
      ).toThrow(/Invalid X user ID/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...validProdEnv, LOUNGE_ALLOWED_X_USER_IDS: '1000000001,' }),
      ).toThrow(/Invalid X user ID/);
    });
  });

  describe('FirestoreLoungeQuotaRepository & pure quota domain (DST, TZ-Change Clamp, FIFO, Midday Transitions & Compensation)', () => {
    it('computes DST spring-forward local midnights and enforces 24h anti-TZ-hop clamps', () => {
      // America/Los_Angeles enters DST on 2026-03-08 (UTC-8 -> UTC-7); midnight is 08:00Z
      const beforeDstMidnight = new Date('2026-03-07T18:00:00.000Z');
      expect(nextLocalMidnightAfter(beforeDstMidnight, 'America/Los_Angeles')).toBe(
        '2026-03-08T08:00:00.000Z',
      );
      // Following day crosses DST boundary -> midnight is 07:00Z
      const dstDayAfternoon = new Date('2026-03-08T20:00:00.000Z');
      expect(nextLocalMidnightAfter(dstDayAfternoon, 'America/Los_Angeles')).toBe(
        '2026-03-09T07:00:00.000Z',
      );
      // Invalid timezone gracefully falls back to Asia/Tokyo
      expect(nextLocalMidnightAfter(new Date('2026-11-24T12:00:00.000Z'), 'Mars/Olympus')).toBe(
        '2026-11-24T15:00:00.000Z',
      );

      // TZ changed right after a midnight reset cannot jump reset earlier than +24h
      const lastResetIso = '2026-11-24T00:00:00.000Z';
      const nowIso = new Date('2026-11-24T01:00:00.000Z');
      const clampedReset = resolveNextDailyResetIso(nowIso, lastResetIso, 'UTC', 'Asia/Tokyo');
      expect(Date.parse(clampedReset)).toBeGreaterThanOrEqual(
        Date.parse(lastResetIso) + 24 * 60 * 60 * 1000,
      );
      expect(resolveNextDailyResetIso(nowIso, 'not-a-date', 'UTC', 'Asia/Tokyo')).toBe(
        nextLocalMidnightAfter(nowIso, 'Asia/Tokyo'),
      );
    });

    it('handles lazy rollover, CANCELING period-end downgrade, intraday expiry, and FIFO reserve/compensate', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const engine = new FirestoreLoungeQuotaRepository(firestore, cols);
      const uid = 'uid_quota_001';

      expect(await engine.syncLazyState(uid, 'Asia/Tokyo')).toBeNull();

      const now = new Date('2026-11-24T10:00:00.000Z');
      const baseSub: LoungeSubscriptionDoc = {
        uid,
        tier: 'STANDARD',
        status: 'CANCELING',
        billingCurrency: 'JPY',
        dailyTurnQuota: 50,
        dailyRemainingTurns: 1,
        purchasedRemainingTurns: 5,
        remainingChatTurns: 6,
        earliestLotExpiresAt: '2026-11-24T09:00:00.000Z',
        lastDailyResetAt: '2026-11-23T15:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-25T15:00:00.000Z',
        currentPeriodEnd: '2026-11-24T09:30:00.000Z',
        trialTicketUsed: true,
        cancelAtPeriodEnd: true,
        todaysConsumedDailyTurns: 49,
        todaysSearchCount: 1,
        updatedAt: '2026-11-24T08:00:00.000Z',
      };

      const expiredLot: LoungeCreditLotDoc = {
        id: 'lot_expired',
        uid,
        productId: 'WELCOME_BONUS_20',
        isPaid: false,
        initialTurns: 20,
        remainingTurns: 3,
        currency: 'NONE',
        unitAmount: 0,
        status: 'ACTIVE',
        purchasedAt: '2026-05-01T00:00:00.000Z',
        expiresAt: '2026-11-24T09:00:00.000Z',
      };
      const soonLot: LoungeCreditLotDoc = {
        id: 'lot_soon',
        uid,
        productId: 'TRIAL_TICKET_50',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 1,
        currency: 'JPY',
        unitAmount: 200,
        status: 'ACTIVE',
        purchasedAt: '2026-06-01T00:00:00.000Z',
        expiresAt: '2026-11-30T10:00:00.000Z',
      };
      const laterLot: LoungeCreditLotDoc = {
        id: 'lot_later',
        uid,
        productId: 'CHARGE_TICKET_100',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 1,
        currency: 'JPY',
        unitAmount: 500,
        status: 'ACTIVE',
        purchasedAt: '2026-08-01T00:00:00.000Z',
        expiresAt: '2027-02-01T10:00:00.000Z',
      };

      await cols.loungeSubscriptions.doc(uid).set(baseSub);
      await cols.loungeCreditLots.doc(expiredLot.id).set(expiredLot);
      await cols.loungeCreditLots.doc(soonLot.id).set(soonLot);
      await cols.loungeCreditLots.doc(laterLot.id).set(laterLot);

      // First lazy sync expires CANCELING subscription & expiredLot while keeping soonLot + laterLot
      const synced = await engine.syncLazyState(uid, 'Asia/Tokyo', now);
      expect(synced?.subscription.tier).toBe('FREE');
      expect(synced?.subscription.status).toBe('CANCELED');
      expect(synced?.subscription.dailyTurnQuota).toBe(3);
      expect(synced?.subscription.dailyRemainingTurns).toBe(0);
      expect(synced?.subscription.purchasedRemainingTurns).toBe(2);
      expect(synced?.subscription.earliestLotExpiresAt).toBe(soonLot.expiresAt);

      // Breakdown includes 14-day warning + Phase 2 EEA flag
      const breakdown = buildQuotaBreakdownAndWarning(
        synced!.subscription,
        synced!.activeLots,
        true,
        now,
      );
      expect(breakdown.quotaBreakdown.phase2EuWithdrawalEligible).toBe(true);
      expect(breakdown.expiringSoonWarning?.expiringTurns).toBe(1);

      // Reserve consumes soonLot (LOT_FIFO) and exhausts it
      const r1 = await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_1', now);
      expect(r1.source).toBe('LOT');
      expect(r1.lotId).toBe('lot_soon');
      expect(r1.subscription.purchasedRemainingTurns).toBe(1);
      expect((await cols.loungeCreditLots.doc('lot_soon').get()).data()?.status).toBe('EXHAUSTED');

      // Compensate restores soonLot back to ACTIVE
      await engine.compensateTurn(r1, now);
      expect((await cols.loungeCreditLots.doc('lot_soon').get()).data()?.status).toBe('ACTIVE');

      // Consume both lots -> next call throws 429 QUOTA_EXHAUSTED
      await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_2', now);
      await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_3', now);
      await expect(engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_4', now)).rejects.toMatchObject({
        statusCode: 429,
        code: 'QUOTA_EXHAUSTED',
      });

      // Next day triggers DAILY_RESET (`FREE -> 3/3`), consumes DAILY, and mid-day upgrade boosts to 47
      const nextDay = new Date('2026-11-25T16:00:00.000Z');
      const rDaily = await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_day2', nextDay);
      expect(rDaily.source).toBe('DAILY');
      expect(rDaily.subscription.dailyRemainingTurns).toBe(2);

      // Same-day compensate restores back to 3
      await engine.compensateTurn(rDaily, nextDay);
      const afterComp = (await cols.loungeSubscriptions.doc(uid).get()).data()!;
      expect(afterComp.dailyRemainingTurns).toBe(3);

      // Cross-day compensate is safely ignored
      await engine.compensateTurn(
        { ...rDaily, nextDailyResetAt: '2026-11-24T15:00:00.000Z' },
        nextDay,
      );

      // Upgrade transition recalculates daily quota minus todaysConsumedDailyTurns
      const upgraded = applySubscriptionTransition(
        { ...afterComp, todaysConsumedDailyTurns: 3, dailyRemainingTurns: 2 },
        [],
        'Asia/Tokyo',
        'STANDARD',
        'ACTIVE',
        nextDay,
      );
      expect(upgraded.subscription.dailyTurnQuota).toBe(50);
      expect(upgraded.subscription.dailyRemainingTurns).toBe(47);
      expect(upgraded.ledgerEntries.some((l) => l.deltaType === 'UPGRADE_TOPUP')).toBe(true);

      // Evaluate lazy state with corrupted reset timestamp still resets cleanly
      const lazyBroken = evaluateLazyQuotaState(
        { ...afterComp, nextDailyResetAt: 'bad-date' },
        [],
        'UTC',
        nextDay,
      );
      expect(lazyBroken.mutated).toBe(true);
    });
  });

  describe('StripeSdkGatewayAdapter & LocalTestStripeGatewayAdapter', () => {
    it('delegates customers, Checkout, Portal, v23 subscriptions, invoicePayments refunds, and webhooks', async () => {
      const mockStripe = {
        customers: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({ id: 'cus_existing', deleted: false })
            .mockResolvedValueOnce({ id: 'cus_deleted', deleted: true })
            .mockRejectedValueOnce({ code: 'resource_missing' }),
          create: jest.fn().mockResolvedValue({ id: 'cus_created_1' }),
          del: jest.fn().mockResolvedValue({ id: 'cus_del', deleted: true }),
        },
        checkout: {
          sessions: {
            create: jest
              .fn()
              .mockResolvedValueOnce({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' })
              .mockResolvedValueOnce({ id: 'cs_sub', url: 'https://checkout.stripe.com/pay/cs_sub' })
              .mockResolvedValueOnce({ id: 'cs_nourl', url: null }),
            retrieve: jest.fn().mockResolvedValue({
              id: 'cs_1',
              url: 'https://checkout.stripe.com/pay/cs_1',
              customer: { id: 'cus_created_1' },
              mode: 'payment',
              payment_status: 'paid',
              payment_intent: { id: 'pi_1', created: 1795400000 },
              currency: 'jpy',
              amount_total: 500,
              metadata: { uid: 'uid_1', productId: 'CHARGE_TICKET_100', ignoredNum: 42 },
            }),
            list: jest.fn().mockReturnValue((async function* () {
              yield { id: 'cs_open_1' };
            })()),
            expire: jest.fn().mockResolvedValue({ id: 'cs_open_1' }),
          },
        },
        billingPortal: {
          sessions: {
            create: jest.fn().mockResolvedValue({ url: 'https://billing.stripe.com/p/session' }),
          },
        },
        subscriptions: {
          retrieve: jest.fn().mockResolvedValue({
            id: 'sub_1',
            customer: { id: 'cus_created_1' },
            status: 'paused',
            cancel_at_period_end: false,
            currency: 'usd',
            latest_invoice: { id: 'in_1' },
            schedule: { id: 'sub_sched_1' },
            items: { data: [{ current_period_end: 1798000000 }] },
          }),
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'sub_active_1', status: 'active' };
            yield { id: 'sub_done', status: 'canceled' };
          })()),
          cancel: jest
            .fn()
            .mockRejectedValueOnce({ code: 'resource_missing' })
            .mockResolvedValueOnce({ id: 'sub_active_1', status: 'canceled' }),
        },
        subscriptionSchedules: {
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'sched_1', status: 'active' };
          })()),
          release: jest.fn().mockResolvedValue({ id: 'sched_1' }),
        },
        invoices: {
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'in_open_1' };
          })()),
          voidInvoice: jest.fn().mockResolvedValue({ id: 'in_open_1' }),
        },
        charges: {
          list: jest.fn().mockResolvedValue({
            data: [
              {
                id: 'ch_1',
                customer: 'cus_1',
                status: 'succeeded',
                amount: 500,
                amount_refunded: 0,
                refunded: false,
                disputed: false,
                currency: 'jpy',
                created: 1795400000,
                payment_intent: 'pi_1',
                receipt_url: 'https://pay.stripe.com/receipts/ch_1',
                metadata: { productId: 'CHARGE_TICKET_100' },
              },
            ],
            has_more: false,
          }),
          retrieve: jest.fn().mockResolvedValue({
            id: 'ch_1',
            customer: 'cus_1',
            status: 'failed',
            amount: 500,
            amount_refunded: 0,
            refunded: false,
            disputed: false,
            currency: 'usd',
            created: 1795400000,
            metadata: {},
          }),
        },
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({
              data: [{ invoice: { id: 'in_del', deleted: true } }],
            })
            .mockResolvedValueOnce({
              data: [
                {
                  invoice: {
                    id: 'in_real',
                    period_end: 1798000000,
                    parent: { subscription_details: { subscription: { id: 'sub_1' } } },
                  },
                },
              ],
            }),
        },
        refunds: {
          create: jest.fn().mockResolvedValue({ id: 're_1' }),
        },
        webhooks: {
          constructEvent: jest
            .fn()
            .mockReturnValueOnce({
              id: 'evt_1',
              type: 'invoice.paid',
              data: { object: { id: 'in_1' } },
            })
            .mockImplementationOnce(() => {
              throw new Error('bad sig');
            }),
        },
      };

      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_existing', uid: 'u1', xHandle: '@u1', countryCode: 'JP' })).customerId,
      ).toBe('cus_existing');
      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_deleted', uid: 'u1', xHandle: '@u1', countryCode: 'JP' })).customerId,
      ).toBe('cus_created_1');
      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_missing', uid: 'u2', xHandle: '@u2', countryCode: 'US' })).customerId,
      ).toBe('cus_created_1');
      expect(mockStripe.customers.create).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({ idempotencyKey: 'lounge_customer_u2' }),
      );

      await adapter.createCheckoutSession({
        customerId: 'cus_created_1',
        uid: 'u1',
        productId: 'CHARGE_TICKET_100',
        mode: 'payment',
        priceId: 'price_1',
        currency: 'JPY',
        successUrl: 'https://example.com/ok',
        cancelUrl: 'https://example.com/cancel',
        allowPromotionCodes: true,
        enableInvoiceCreation: true,
        submitMessage: 'Submit',
        metadata: { uid: 'u1' },
      });
      expect(mockStripe.checkout.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          automatic_tax: { enabled: false },
          managed_payments: { enabled: false },
        }),
      );
      await adapter.createCheckoutSession({
        customerId: 'cus_created_1',
        uid: 'u1',
        productId: 'STANDARD_MONTHLY',
        mode: 'subscription',
        priceId: 'price_sub',
        currency: 'USD',
        successUrl: 'https://example.com/ok',
        cancelUrl: 'https://example.com/cancel',
        allowPromotionCodes: false,
        enableInvoiceCreation: false,
        submitMessage: 'Monthly',
        metadata: { uid: 'u1' },
      });
      await expect(
        adapter.createCheckoutSession({
          customerId: 'cus_created_1',
          uid: 'u1',
          productId: 'TRIAL_TICKET_50',
          mode: 'payment',
          priceId: 'price_t',
          currency: 'JPY',
          successUrl: 'https://example.com/ok',
          cancelUrl: 'https://example.com/cancel',
          allowPromotionCodes: false,
          enableInvoiceCreation: false,
          submitMessage: 'Trial',
          metadata: {},
        }),
      ).rejects.toThrow(/did not return a hosted URL/);

      const retrievedSession = await adapter.retrieveCheckoutSession('cs_1');
      expect(retrievedSession.customerId).toBe('cus_created_1');
      expect(retrievedSession.paymentIntentId).toBe('pi_1');

      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'payment_method_update',
        configurationId: 'bpc_1',
      });
      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'subscription_cancel',
        subscriptionId: 'sub_1',
      });
      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'default',
      });

      const subSnap = await adapter.retrieveSubscription('sub_1');
      expect(subSnap.status).toBe('past_due');
      expect(subSnap.scheduleId).toBe('sub_sched_1');
      expect((await adapter.listCharges({ customerId: 'cus_1', limit: 10 })).charges).toHaveLength(1);
      expect((await adapter.retrieveCharge('ch_1')).status).toBe('failed');

      expect(await adapter.resolveInvoiceByPaymentIntent('pi_none')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_deleted')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_real')).toMatchObject({
        id: 'in_real',
        subscriptionId: 'sub_1',
      });

      await adapter.createFullRefund({
        paymentIntentId: 'pi_1',
        idempotencyKey: 'key_1',
        reason: 'duplicate',
        amountMinor: 500,
      });
      await adapter.cancelSubscriptionImmediately('sub_missing');
      await adapter.cancelAndDeleteCustomer('cus_1');
      expect(mockStripe.customers.del).toHaveBeenCalledWith('cus_1');

      expect(
        adapter.constructWebhookEvent(Buffer.from('{}'), 'sig', 'whsec_1').type,
      ).toBe('invoice.paid');
      expect(() => adapter.constructWebhookEvent(Buffer.from('{}'), 'bad', 'whsec_1')).toThrow(
        /Invalid Stripe webhook signature/,
      );

      // LocalTestStripeGatewayAdapter coverage for synthetic signature/state paths
      const localStripe = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      localStripe.seedTestSubscriptionState({
        id: 'sub_syn_1',
        customerId: 'cus_syn_1',
        status: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEndIso: '2026-12-24T00:00:00.000Z',
        latestInvoiceId: 'in_syn_1',
      });
      const signedFail = createSignedWebhookArgs({
        id: 'evt_syn_1',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_syn_1', subscription: 'sub_syn_1' } },
      });
      expect(
        localStripe.constructWebhookEvent(signedFail.rawBody, signedFail.signature, signedFail.secret).type,
      ).toBe('invoice.payment_failed');
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('past_due');

      const signedPaid = createSignedWebhookArgs({
        id: 'evt_syn_2',
        type: 'invoice.paid',
        data: { object: { id: 'in_syn_2', subscription: 'sub_syn_1', period_end: 1799000000 } },
      });
      localStripe.constructWebhookEvent(signedPaid.rawBody, signedPaid.signature, signedPaid.secret);
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('active');
      expect(() =>
        localStripe.constructWebhookEvent(signedPaid.rawBody, 't=123,v1=deadbeef', signedPaid.secret),
      ).toThrow(/Invalid Stripe webhook signature/);
    });
  });

  describe('HTTP Billing Routes, All 7 Stripe Webhooks, Safety Guardrails & Account Withdrawal', () => {
    function setupBillingAppHarness(envOverrides: NodeJS.ProcessEnv = {}) {
      const { firestore } = createInMemoryFirestore();
      const stripeGateway = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const config = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        GCP_PROJECT_ID: 'demo-rebecca-lounge',
        STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
        LOUNGE_TRIAL_HMAC_KEYS: '{"1":"old-hmac-secret","2":"active-hmac-secret"}',
        ...envOverrides,
      });

      const deps = createProductionLoungeDependencies(undefined, {
        config,
        firestore,
        stripeGateway,
        authVerifier: {
          async verifyBearerToken(idToken: string) {
            if (idToken === 'uid_b') {
              return {
                uid: 'uid_user_b',
                xUserId: 'x_999002',
                xHandle: '@user_b',
                displayName: 'User B',
                avatarUrl: 'assets/gemitec_icon.svg',
              };
            }
            return {
              uid: 'uid_user_a',
              xUserId: 'x_999001',
              xHandle: '@user_a',
              displayName: 'User A',
              avatarUrl: 'assets/gemitec_icon.svg',
            };
          },
        },
      });
      const cols = getCollections(firestore);
      const app = createLoungeApp(deps);

      return { app, firestore, cols, stripeGateway, config, deps };
    }

    it('validates billing input helpers thoroughly', () => {
      expect(maskCheckoutSessionId('cs_123')).toBe('***');
      expect(maskCheckoutSessionId('cs_test_1234567890')).toBe('cs_tes...7890');
      expect(() => parseAndValidateCreateCheckoutRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateCreateCheckoutRequest({ productId: 'NOPE' })).toThrow(/productId/);
      expect(() =>
        parseAndValidateCreateCheckoutRequest({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: false,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        }),
      ).toThrow(/statutory/);
      expect(() =>
        parseAndValidateCreateCheckoutRequest({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
          euDigitalWaiverAccepted: 'yes',
        }),
      ).toThrow(/boolean/);
      expect(() => parseAndValidateVerifyCheckoutRequest({ sessionId: 'bad' })).toThrow(/Checkout Session/);
      expect(() => parseAndValidatePortalRequest({ flow: 'bad' })).toThrow(/flow/);
      expect(() => parseAndValidateEuWithdrawalRequest({ targetType: 'BAD' })).toThrow(/SUBSCRIPTION/);
      expect(() => parseOrdersQueryParams({ limit: 0 })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ startingAfter: 'bad' })).toThrow(/Charge ID/);
      expect(parseOrdersQueryParams({ limit: '50', startingAfter: 'ch_abc123' })).toEqual({
        limit: 30,
        startingAfter: 'ch_abc123',
      });
    });

    it('executes catalog, checkout, verify, trial race auto-refund across rotated HMAC keys, and orders/receipt', async () => {
      const { app, cols, stripeGateway, config } = setupBillingAppHarness();

      // Register User A via real route + LoungeAuthRepository
      const regRes = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      expect(regRes.status).toBe(201);
      expect(regRes.body.user.preferredCurrency).toBe('JPY');

      // Catalog shows JPY and Trial eligible
      const catRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'US'); // locked to JPY once created/JP
      expect(catRes.status).toBe(200);
      expect(catRes.body.currency).toBe('JPY');
      expect(catRes.body.trialEligible).toBe(true);

      // Phase 1 EEA geo-block verification across signup, catalog, and checkout
      const regBlockedDe = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          language: 'de',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });
      expect(regBlockedDe.status).toBe(403);
      expect(regBlockedDe.body.code).toBe('GEO_BLOCKED');

      const regB = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'US')
        .send({
          idToken: 'uid_b',
          language: 'en',
          timezone: 'America/New_York',
          disclaimerConsent: validConsent(1),
        });
      expect(regB.status).toBe(201);

      const eeaCat = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE');
      expect(eeaCat.body.products.every((p: { ineligibleReason?: string }) => p.ineligibleReason === 'GEO_BLOCKED')).toBe(
        true,
      );
      const eeaBlockedCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(eeaBlockedCheckout.status).toBe(403);
      expect(eeaBlockedCheckout.body.code).toBe('GEO_BLOCKED');

      // User A buys Trial Ticket & verifies synchronously
      const trialCheckoutRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(trialCheckoutRes.status).toBe(200);
      const trialSessionId = new URL(trialCheckoutRes.body.checkoutUrl).searchParams.get('session_id')!;

      const verifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: trialSessionId });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.verified).toBe(true);
      expect(verifyRes.body.subscription.purchasedRemainingTurns).toBe(70); // +20 welcome + 50 trial
      expect(verifyRes.body.subscription.trialTicketUsed).toBe(true);

      // Outdated disclaimerVersion is rejected fail-closed with 403 DISCLAIMER_RECONSENT_REQUIRED on checkout and resume
      const staleConsentHarness = setupBillingAppHarness({ LOUNGE_DISCLAIMER_VERSION: '2' });
      await staleConsentHarness.cols.loungeUsers.doc('uid_user_a').set({
        uid: 'uid_user_a',
        xUserId: 'x_999001',
        xHandle: '@user_a',
        displayName: 'User A',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        countryCode: 'JP',
        isEeaResident: false,
        preferredCurrency: 'JPY',
        disclaimerConsent: {
          disclaimerVersion: 1,
          agreedToGeminiTrainingUsage: true,
          agreedToZeroPiiProhibition: true,
          agreedToOneWayMemoryIsolation: true,
          agreedToNonEeaEligibility: true,
          scrolledToBottomAt: '2026-11-24T00:00:00.000Z',
          consentedAt: '2026-11-24T00:00:01.000Z',
        },
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
        lastLoginAt: '2026-11-24T00:00:00.000Z',
      });
      await staleConsentHarness.cols.loungeSubscriptions.doc('uid_user_a').set({
        uid: 'uid_user_a',
        tier: 'STANDARD',
        status: 'CANCELING',
        billingCurrency: 'JPY',
        stripeSubscriptionId: 'sub_stale_1',
        cancelAtPeriodEnd: true,
        dailyTurnQuota: 50,
        dailyRemainingTurns: 50,
        todaysConsumedDailyTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 100,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-24T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-25T00:00:00.000Z',
        currentPeriodEnd: '2026-12-24T00:00:00.000Z',
        trialTicketUsed: true,
        updatedAt: '2026-11-24T00:00:00.000Z',
      });
      const staleCheckoutRes = await request(staleConsentHarness.app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(staleCheckoutRes.status).toBe(403);
      expect(staleCheckoutRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');
      const staleResumeRes = await request(staleConsentHarness.app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(staleResumeRes.status).toBe(403);
      expect(staleResumeRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');

      // Cross-user verification rejected (403)
      const crossVerifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: trialSessionId });
      expect(crossVerifyRes.status).toBe(403);

      // Re-buying trial rejected (409 TRIAL_ALREADY_USED)
      const dupTrialRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(dupTrialRes.status).toBe(409);
      expect(dupTrialRes.body.code).toBe('TRIAL_ALREADY_USED');

      // Trial race webhook across rotated key version (v1 hash already claimed on User A while sub temporarily reset)
      const oldV1Hash = computeTrialHmacDigest('x_999001', config.trialHmacKeyring.keys.get(1)!);
      const legacyGrant: LoungeTrialGrantDoc = {
        xUserIdHash: oldV1Hash,
        keyVersion: 1,
        riskStatus: 'OK',
        trialTicketGrantedAt: '2026-10-01T00:00:00.000Z',
        retainUntil: '2029-10-01T00:00:00.000Z',
      };
      await cols.loungeTrialGrants.doc(oldV1Hash).set(legacyGrant);

      const trialPriceId = config.stripePriceIds.JPY.TRIAL_TICKET_50;
      if (!trialPriceId) {
        throw new Error('Expected JPY TRIAL_TICKET_50 price ID');
      }
      const raceSession = await stripeGateway.createCheckoutSession({
        customerId: (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.stripeCustomerId!,
        uid: 'uid_user_a',
        productId: 'TRIAL_TICKET_50',
        mode: 'payment',
        priceId: trialPriceId,
        currency: 'JPY',
        successUrl: 'http://localhost:4300/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'http://localhost:4300/?checkout=cancel',
        allowPromotionCodes: false,
        enableInvoiceCreation: false,
        submitMessage: 'Trial',
        metadata: { uid: 'uid_user_a', productId: 'TRIAL_TICKET_50' },
      });
      // Reset local trialTicketUsed to simulate concurrent checkout race right before webhook
      const subBeforeRace = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_a').set({ ...subBeforeRace, trialTicketUsed: false });
      const refundSpy = jest.spyOn(stripeGateway, 'createFullRefund');

      const signedRace = createSignedWebhookArgs({
        id: 'evt_trial_race_1',
        type: 'checkout.session.completed',
        data: { object: { id: raceSession.id } },
      });
      const raceWebhookRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);
      expect(raceWebhookRes.status).toBe(200);
      expect(refundSpy).toHaveBeenCalledTimes(1);

      // Replaying same webhook idempotently returns ignored: true
      const replayRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.ignored).toBe(true);

      // Orders history & receipt retrieval
      const ordersRes = await request(app)
        .get('/api/v1/lounge/billing/orders?limit=1')
        .set('Authorization', 'Bearer uid_a');
      expect(ordersRes.status).toBe(200);
      expect(ordersRes.body.orders).toHaveLength(1);
      expect(ordersRes.body.hasMore).toBe(true);
      expect(ordersRes.body.orders[0].receiptAvailable).toBe(true);

      const receiptRes = await request(app)
        .get(`/api/v1/lounge/billing/orders/${ordersRes.body.orders[0].chargeId}/receipt`)
        .set('Authorization', 'Bearer uid_a');
      expect(receiptRes.status).toBe(200);
      expect(receiptRes.body.receiptUrl).toMatch(/^https:\/\/pay\.stripe\.com\/receipts\//);

      // User B lacks stripeCustomerId -> receipt 404
      const noCustomerReceipt = await request(app)
        .get(`/api/v1/lounge/billing/orders/${ordersRes.body.orders[0].chargeId}/receipt`)
        .set('Authorization', 'Bearer uid_b');
      expect(noCustomerReceipt.status).toBe(404);
    });

    it('processes subscription webhooks, cross-month refund guard, disputes, and fail-closed withdrawal', async () => {
      const { app, cols, stripeGateway, config } = setupBillingAppHarness();

      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });

      // Missing signature returns 400; invalid signature returns 401
      const missingSig = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .send('{}');
      expect(missingSig.status).toBe(400);

      const badSig = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', 't=123,v1=bad000')
        .set('Content-Type', 'application/json')
        .send('{"id":"evt_x"}');
      expect(badSig.status).toBe(401);

      // Subscribe STANDARD_MONTHLY
      const subCheckoutRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(subCheckoutRes.status).toBe(200);
      const subSessionId = new URL(subCheckoutRes.body.checkoutUrl).searchParams.get('session_id')!;

      const verifySub = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSessionId });
      expect(verifySub.status).toBe(200);
      expect(verifySub.body.subscription.tier).toBe('STANDARD');
      expect(verifySub.body.subscription.dailyTurnQuota).toBe(50);

      // Duplicate subscription checkout rejected
      const dupSubCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(dupSubCheckout.status).toBe(409);

      // Portal session for subscription_cancel succeeds
      const portalRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portalRes.status).toBe(200);
      expect(portalRes.body.portalUrl).toContain('portal_flow=subscription_cancel');

      // Retrieve subscription snapshot & issue invoice.paid for month 2 renewal
      const storedSub = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const stripeSubId = storedSub.stripeSubscriptionId!;
      const month2PeriodEnd = Math.floor((Date.now() + 60 * 86400_000) / 1000);
      const paidEvent = createSignedWebhookArgs({
        id: 'evt_inv_paid_m2',
        type: 'invoice.paid',
        data: {
          object: {
            id: 'in_month_2',
            subscription: stripeSubId,
            period_end: month2PeriodEnd,
          },
        },
      });
      const invPaidRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', paidEvent.signature)
        .set('Content-Type', 'application/json')
        .send(paidEvent.rawText);
      expect(invPaidRes.status).toBe(200);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.lastProcessedInvoiceId).toBe(
        'in_month_2',
      );

      // Month-boundary protection: refunding OLD invoice in_month_1 does NOT revoke active month 2 subscription!
      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: 'in_month_1_old',
        subscriptionId: stripeSubId,
      });
      const oldRefundEvt = createSignedWebhookArgs({
        id: 'evt_refund_old_m1',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_old',
            customer: storedSub.stripeCustomerId,
            payment_intent: 'pi_old_sub',
            amount_captured: 1500,
            amount_refunded: 1500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', oldRefundEvt.signature)
        .set('Content-Type', 'application/json')
        .send(oldRefundEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('ACTIVE');

      // customer.subscription.updated with cancel_at_period_end transitions to CANCELING
      const subCancelEndEvt = createSignedWebhookArgs({
        id: 'evt_sub_canceling',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: stripeSubId,
            customer: storedSub.stripeCustomerId,
            status: 'active',
            cancel_at_period_end: true,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', subCancelEndEvt.signature)
        .set('Content-Type', 'application/json')
        .send(subCancelEndEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELING');

      // invoice.payment_failed transitions subscription to PAST_DUE
      const invFailEvt = createSignedWebhookArgs({
        id: 'evt_inv_fail',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_fail_1', subscription: stripeSubId } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', invFailEvt.signature)
        .set('Content-Type', 'application/json')
        .send(invFailEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('PAST_DUE');

      // customer.subscription.deleted downgrades immediately to FREE / CANCELED
      const subDeletedEvt = createSignedWebhookArgs({
        id: 'evt_sub_del',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: stripeSubId,
            customer: storedSub.stripeCustomerId,
            status: 'canceled',
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', subDeletedEvt.signature)
        .set('Content-Type', 'application/json')
        .send(subDeletedEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');

      // Portal return single-shot GET /billing/subscription syncs updated Stripe status
      await stripeGateway.cancelSubscriptionImmediately(stripeSubId);
      const portalSyncRes = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(portalSyncRes.status).toBe(200);
      expect(portalSyncRes.body.subscription.status).toBe('CANCELED');

      // Buy Charge Ticket, partial refund skipped, then dispute locks account & DISPUTE_BLOCKED
      const chargeCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const chargeSessionId = new URL(chargeCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: chargeSessionId });
      const chargeSession = await stripeGateway.retrieveCheckoutSession(chargeSessionId);

      // Partial refund skipped, then full refund revokes lot cleanly
      const partialLotRefund = createSignedWebhookArgs({
        id: 'evt_partial_lot',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_p',
            payment_intent: chargeSession.paymentIntentId,
            amount_captured: 500,
            amount_refunded: 100,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', partialLotRefund.signature)
        .set('Content-Type', 'application/json')
        .send(partialLotRefund.rawText);
      expect((await cols.loungeCreditLots.doc(chargeSessionId).get()).data()!.status).toBe('ACTIVE');

      const fullLotRefund = createSignedWebhookArgs({
        id: 'evt_full_lot',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_f',
            payment_intent: chargeSession.paymentIntentId,
            amount_captured: 500,
            amount_refunded: 500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', fullLotRefund.signature)
        .set('Content-Type', 'application/json')
        .send(fullLotRefund.rawText);
      expect((await cols.loungeCreditLots.doc(chargeSessionId).get()).data()!.status).toBe('REVOKED');

      // Fail-closed withdrawal preserves DB when Stripe deletion fails, then succeeds on retry
      stripeGateway.forceFailures.cancelAndDeleteCustomer = true;
      const failWithdraw = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer uid_a')
        .send({
          confirmedIrreversibleDeletion: true,
          confirmedNoRefundForRemainingTurns: true,
        });
      expect(failWithdraw.status).toBe(502);
      expect(failWithdraw.body.code).toBe('STRIPE_CANCELLATION_FAILED');
      // Retrying succeeded once Stripe recovers (note DELETING user can retry DELETE safely)
      stripeGateway.forceFailures.cancelAndDeleteCustomer = false;
      const retryWithdraw = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer uid_a')
        .send({
          confirmedIrreversibleDeletion: true,
          confirmedNoRefundForRemainingTurns: true,
        });
      expect(retryWithdraw.status).toBe(204);
      expect((await cols.loungeUsers.doc('uid_user_a').get()).exists).toBe(false);
      // Re-registering same X account does NOT grant duplicate +20 welcome bonus!
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      const subAfterRejoin = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      expect(subAfterRejoin.purchasedRemainingTurns).toBe(0);

      // Now verify charge.dispute.created suspends User B with DISPUTE_BLOCKED
      const { app: p2App, cols: p2Cols, stripeGateway: p2Stripe } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });
      await request(p2App)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'FR')
        .send({
          idToken: 'uid_b',
          xOAuthCode: 'x_oauth_test_code_b',
          language: 'en',
          timezone: 'Europe/Paris',
          disclaimerConsent: validConsent(1),
        });
      const frCheckout = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
          euDigitalWaiverAccepted: false,
        });
      const frSid = new URL(frCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSid });

      // Failed Stripe refund rolls back provisional CREDIT_LOT revocation cleanly
      jest
        .spyOn(p2Stripe, 'createFullRefund')
        .mockRejectedValueOnce(new Error('Stripe transient refund outage'));
      const euWithdrawRollbackRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'CREDIT_LOT',
          targetId: frSid,
          confirmedWithdrawal: true,
        });
      expect(euWithdrawRollbackRes.status).toBe(500);
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.status).toBe('ACTIVE');
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.remainingTurns).toBe(100);

      // Phase 2 EEA withdrawal on CREDIT_LOT refunds 100% and revokes lot
      const euWithdrawRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'CREDIT_LOT',
          targetId: frSid,
          confirmedWithdrawal: true,
        });
      expect(euWithdrawRes.status).toBe(200);
      expect(euWithdrawRes.body.revokedTurns).toBe(100);
      expect(euWithdrawRes.body.refundId).toMatch(/^re_/);
      expect(euWithdrawRes.body.confirmationChannel).toBe('STRIPE_RECEIPT_AND_IN_APP');
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.status).toBe('REVOKED');

      // Phase 2 EEA withdrawal on STANDARD_MONTHLY subscription cancels immediately & downgrades
      const frSubCheckout = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const frSubSid = new URL(frSubCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSubSid });
      const frSubId = (await p2Cols.loungeSubscriptions.doc('uid_user_b').get()).data()!
        .stripeSubscriptionId!;
      const cancelSubSpy = jest.spyOn(p2Stripe, 'cancelSubscriptionImmediately');
      const euSubWithdrawRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'SUBSCRIPTION',
          targetId: 'ACTIVE_SUBSCRIPTION',
          confirmedWithdrawal: true,
        });
      expect(euSubWithdrawRes.status).toBe(200);
      expect(cancelSubSpy).toHaveBeenCalledWith(frSubId);
      cancelSubSpy.mockRestore();
      expect(euSubWithdrawRes.body.refundId).toMatch(/^re_/);
      expect(euSubWithdrawRes.body.confirmationChannel).toBe('STRIPE_RECEIPT_AND_IN_APP');
      expect(euSubWithdrawRes.body.subscription.tier).toBe('FREE');
      expect(euSubWithdrawRes.body.subscription.status).toBe('CANCELED');

      // Portal conflict (CANCELED sub) & validation error checks across billing endpoints
      expect(
        (
          await request(p2App)
            .post('/api/v1/lounge/billing/portal')
            .set('Authorization', 'Bearer uid_b')
            .send({ flow: 'subscription_cancel' })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(p2App)
            .get('/api/v1/lounge/billing/orders?limit=0')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);
      expect(
        (
          await request(p2App)
            .get('/api/v1/lounge/billing/orders/invalid_charge/receipt')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);

      // Buy another lot and dispute it
      const frCheckout2 = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const frSid2 = new URL(frCheckout2.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSid2 });
      const frSession2 = await p2Stripe.retrieveCheckoutSession(frSid2);

      const disputeEvt = createSignedWebhookArgs({
        id: 'evt_dispute_b',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_1', payment_intent: frSession2.paymentIntentId } },
      });
      await request(p2App)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', disputeEvt.signature)
        .set('Content-Type', 'application/json')
        .send(disputeEvt.rawText);

      expect((await p2Cols.loungeUsers.doc('uid_user_b').get()).data()!.status).toBe('SUSPENDED');
      // Unknown webhook event ignored cleanly
      const unknownEvt = createSignedWebhookArgs({
        id: 'evt_unknown',
        type: 'customer.created',
        data: { object: { id: 'cus_x' } },
      });
      const unknownRes = await request(p2App)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unknownEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unknownEvt.rawText);
      expect(unknownRes.status).toBe(200);
      expect(unknownRes.body.ignored).toBe(true);
      void chargeSession;
      void config;
    });

    it('covers validation bounds, portal/orders/receipt errors, current-cycle subscription refund clawback, and LocalTestStripeGateway branches', async () => {
      // Input validation boundary checks
      expect(() => parseAndValidateVerifyCheckoutRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidatePortalRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateEuWithdrawalRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateEuWithdrawalRequest({ targetType: 'SUBSCRIPTION', targetId: '  ' })).toThrow(
        /non-empty/,
      );
      expect(() =>
        parseAndValidateEuWithdrawalRequest({
          targetType: 'SUBSCRIPTION',
          targetId: 'sub_1',
          confirmedWithdrawal: false,
        }),
      ).toThrow(/confirmedWithdrawal/);
      expect(() => parseOrdersQueryParams({ limit: ['1'] })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ limit: 1.5 })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ startingAfter: '  ' })).toThrow(/Charge ID/);
      expect(parseOrdersQueryParams({})).toEqual({ limit: 20 });

      // LocalTestStripeGatewayAdapter error & cursor paths
      const gw = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const { customerId } = await gw.ensureCustomer({ uid: 'u_gw', xHandle: '@gw', countryCode: 'JP' });
      await gw.cancelAndDeleteCustomer(customerId);
      const { customerId: recreatedId } = await gw.ensureCustomer({
        existingCustomerId: customerId,
        uid: 'u_gw',
        xHandle: '@gw',
        countryCode: 'JP',
      });
      expect(recreatedId).not.toBe(customerId);
      await expect(gw.retrieveCheckoutSession('cs_missing')).rejects.toThrow(/not found/);
      await expect(gw.retrieveSubscription('sub_missing')).rejects.toThrow(/not found/);
      await expect(gw.retrieveCharge('ch_missing')).rejects.toThrow(/not found/);
      gw.forceFailures.refund = true;
      await expect(
        gw.createFullRefund({ paymentIntentId: 'pi_x', idempotencyKey: 'k_x' }),
      ).rejects.toThrow(/Forced synthetic refund failure/);
      gw.forceFailures.refund = false;
      expect(
        await gw.createPortalSession({
          customerId: recreatedId,
          returnUrl: 'http://localhost:4300/?a=1',
          flow: 'default',
        }),
      ).toEqual({ url: 'http://localhost:4300/?a=1&portal_flow=default' });

      // Full billing edge cases: missing profile (401), suspended user (403), portal 404, portalReturn catch, current-cycle refund clawback
      const { app, cols, stripeGateway } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });

      // Missing profile hits 401 across billing endpoints
      expect((await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_a')).status).toBe(401);
      expect(
        (await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/lounge/billing/subscription').set('Authorization', 'Bearer uid_a')).status,
      ).toBe(401);

      // Register User A & test orders/receipt/portal pre-customer states
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      expect(
        (await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status,
      ).toBe(404);
      expect((await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_a')).body).toEqual({
        orders: [],
        nextCursor: null,
        hasMore: false,
      });
      // Non-EEA EU withdrawal rejected 403
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_a')
            .send({ targetType: 'SUBSCRIPTION', targetId: 'sub_1', confirmedWithdrawal: true })
        ).status,
      ).toBe(403);

      // Subscribe, verify portalReturn graceful fallback when retrieveSubscription throws, then refund current invoice
      const subCk = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCk.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      jest.spyOn(stripeGateway, 'retrieveSubscription').mockRejectedValueOnce(new Error('transient stripe outage'));
      const portalFallbackRes = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(portalFallbackRes.status).toBe(200);
      expect(portalFallbackRes.body.subscription.status).toBe('ACTIVE');

      const curSub = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      // Current invoice refund triggers cancelSubscriptionImmediately + downgradeSubscriptionOnRefundTx
      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: curSub.lastProcessedInvoiceId!,
        subscriptionId: curSub.stripeSubscriptionId!,
      });
      const curRefundEvt = createSignedWebhookArgs({
        id: 'evt_cur_sub_refund',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_cur_ref',
            customer: curSub.stripeCustomerId,
            payment_intent: 'pi_cur_ref',
            amount_captured: 1500,
            amount_refunded: 1500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', curRefundEvt.signature)
        .set('Content-Type', 'application/json')
        .send(curRefundEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');

      // Diverse charge status projection on GET /billing/orders & unsafe receipt URL rejection
      jest.spyOn(stripeGateway, 'listCharges').mockResolvedValueOnce({
        charges: [
          {
            id: 'ch_s1',
            customerId: curSub.stripeCustomerId,
            status: 'succeeded',
            amount: 500,
            amountRefunded: 200,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            receiptUrl: 'https://evil.example.com/phish',
            metadata: { productId: 'CHARGE_TICKET_100' },
          },
          {
            id: 'ch_s2',
            customerId: curSub.stripeCustomerId,
            status: 'failed',
            amount: 500,
            amountRefunded: 0,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            metadata: {},
          },
          {
            id: 'ch_s3',
            customerId: curSub.stripeCustomerId,
            status: 'pending',
            amount: 500,
            amountRefunded: 0,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            metadata: {},
          },
        ],
        hasMore: false,
      });
      const mixedOrdersRes = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');
      expect(mixedOrdersRes.body.orders.map((o: { status: string }) => o.status)).toEqual([
        'PARTIAL_REFUNDED',
        'FAILED',
        'PENDING',
      ]);
      expect(mixedOrdersRes.body.orders[0].receiptAvailable).toBe(false);

      jest.spyOn(stripeGateway, 'retrieveCharge').mockResolvedValueOnce({
        id: 'ch_s1',
        customerId: curSub.stripeCustomerId,
        status: 'succeeded',
        amount: 500,
        amountRefunded: 0,
        refunded: false,
        disputed: false,
        currency: 'JPY',
        createdIso: '2026-11-24T00:00:00.000Z',
        receiptUrl: 'https://evil.example.com/phish',
        metadata: {},
      });
      expect(
        (await request(app).get('/api/v1/lounge/billing/orders/ch_s1/receipt').set('Authorization', 'Bearer uid_a')).status,
      ).toBe(404);

      // Unlinked webhook customer/payment_intent edge cases + unpaid session verify + EU missing lot 404
      jest.spyOn(stripeGateway, 'retrieveCheckoutSession').mockResolvedValueOnce({
        id: 'cs_unpaid_1',
        url: 'https://checkout.stripe.com/cs_unpaid_1',
        customerId: curSub.stripeCustomerId!,
        mode: 'payment',
        paymentStatus: 'unpaid',
        paymentIntentCreatedIso: '2026-11-24T00:00:00.000Z',
        currency: 'JPY',
        metadata: { uid: 'uid_user_a', productId: 'CHARGE_TICKET_100' },
      });
      const unpaidVerifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: 'cs_unpaid_1' });
      expect(unpaidVerifyRes.status).toBe(200);
      expect(unpaidVerifyRes.body.verified).toBe(false);

      const unlinkedSubEvt = createSignedWebhookArgs({
        id: 'evt_unlinked_sub_upd',
        type: 'customer.subscription.updated',
        data: { object: { id: 'sub_never_seen', customer: 'cus_never_seen', status: 'active' } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unlinkedSubEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unlinkedSubEvt.rawText);

      const unlinkedDisputeEvt = createSignedWebhookArgs({
        id: 'evt_unlinked_dispute',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_unlinked', payment_intent: 'pi_unlinked' } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unlinkedDisputeEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unlinkedDisputeEvt.rawText);

      const badInvEvt = createSignedWebhookArgs({
        id: 'evt_bad_inv',
        type: 'invoice.paid',
        data: { object: { id: '' } },
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('stripe-signature', badInvEvt.signature)
            .set('Content-Type', 'application/json')
            .send(badInvEvt.rawText)
        ).body.ignored,
      ).toBe(true);

      // Register User B as EEA resident to check missing EU lot 404 & mismatched sub 404 + suspended 403
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          xOAuthCode: 'x_oauth_b2',
          language: 'en',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_missing', confirmedWithdrawal: true })
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'SUBSCRIPTION', targetId: 'sub_missing', confirmedWithdrawal: true })
        ).status,
      ).toBe(404);

      const uA = (await cols.loungeUsers.doc('uid_user_a').get()).data()!;
      await cols.loungeUsers.doc('uid_user_a').set({ ...uA, status: 'SUSPENDED' });
      expect((await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_a')).status).toBe(403);
    });

    it('enforces fail-fast Stripe schema guards, timing-safe test-sig, expired retainUntil grants, portalReturn bounds, and withdrawal contracts', async () => {
      const notFoundErr = Object.assign(new Error('No such customer'), {
        statusCode: 404,
        code: 'resource_missing',
      });
      const mockStripeStr = {
        customers: {
          retrieve: jest
            .fn()
            .mockRejectedValueOnce({ statusCode: 500, message: 'stripe down' })
            .mockRejectedValueOnce(notFoundErr),
          create: jest.fn().mockResolvedValueOnce({ id: 'cus_recreated' }),
          del: jest
            .fn()
            .mockRejectedValueOnce({ statusCode: 500, message: 'del fail' })
            .mockRejectedValueOnce(notFoundErr),
        },
        checkout: {
          sessions: {
            create: jest.fn(),
            retrieve: jest
              .fn()
              .mockResolvedValueOnce({
                id: 'cs_str',
                url: null,
                customer: 'cus_str',
                mode: 'subscription',
                payment_status: 'no_payment_required',
                payment_intent: 'pi_str',
                subscription: 'sub_str',
                created: 1700000000,
                currency: 'usd',
                amount_total: null,
                metadata: null,
              })
              .mockResolvedValueOnce({
                id: 'cs_bad_cur',
                url: null,
                customer: 'cus_str',
                mode: 'payment',
                payment_status: 'paid',
                created: 1700000000,
                currency: null,
                metadata: {},
              })
              .mockResolvedValueOnce({
                id: 'cs_bad_mode',
                url: null,
                customer: 'cus_str',
                mode: 'setup',
                payment_status: 'paid',
                created: 1700000000,
                currency: 'usd',
                metadata: {},
              }),
            list: jest.fn().mockReturnValue((async function* () {})()),
          },
        },
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_str',
              customer: 'cus_str',
              status: 'incomplete_expired',
              cancel_at_period_end: false,
              latest_invoice: 'in_str',
              schedule: 'sched_str',
              currency: 'usd',
              items: { data: [{ current_period_end: 1798000000 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_bad_cur',
              customer: 'cus_str',
              status: 'active',
              cancel_at_period_end: false,
              currency: 'eur',
              items: { data: [{ current_period_end: 1798000000 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_zero_ts',
              customer: 'cus_str',
              status: 'active',
              cancel_at_period_end: false,
              currency: 'usd',
              items: { data: [{ current_period_end: 0 }] },
            })
            .mockRejectedValueOnce(notFoundErr),
          list: jest.fn().mockReturnValue((async function* () {})()),
          cancel: jest.fn().mockRejectedValueOnce({ statusCode: 500, message: 'cancel fail' }),
        },
        subscriptionSchedules: { list: jest.fn().mockReturnValue((async function* () {})()) },
        invoices: {
          list: jest.fn().mockReturnValue((async function* () {})()),
        },
        charges: {
          list: jest.fn().mockResolvedValueOnce({ data: [], has_more: false }),
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'ch_ok',
              customer: 'cus_str',
              status: 'pending',
              amount: 500,
              amount_refunded: 0,
              refunded: false,
              disputed: false,
              currency: 'jpy',
              created: 1700000000,
              receipt_url: 'https://pay.stripe.com/receipts/ch_ok',
              metadata: {},
            })
            .mockRejectedValueOnce(notFoundErr),
        },
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({
              data: [
                {
                  invoice: {
                    id: 'in_str_parent',
                    period_end: 1798000000,
                    parent: { subscription_details: { subscription: 'sub_parent_str' } },
                  },
                },
              ],
            })
            .mockResolvedValueOnce({
              data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_resolved_1' } }],
            }),
        },
        refunds: { create: jest.fn() },
        webhooks: {
          constructEvent: jest
            .fn()
            .mockReturnValueOnce({ id: 'evt_sdk_1', type: 'invoice.paid', data: { object: { id: 'in_1' } } })
            .mockImplementationOnce(() => {
              throw new Error('Bad signature');
            }),
        },
      };
      const strAdapter = new StripeSdkGatewayAdapter('sk_test_str', mockStripeStr as unknown as Stripe);
      await expect(
        strAdapter.ensureCustomer({ existingCustomerId: 'cus_err', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).rejects.toMatchObject({ statusCode: 500 });
      await expect(
        strAdapter.ensureCustomer({ existingCustomerId: 'cus_missing', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).resolves.toEqual({ customerId: 'cus_recreated' });
      await expect(strAdapter.cancelSubscriptionImmediately('sub_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(strAdapter.cancelAndDeleteCustomer('cus_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(strAdapter.cancelAndDeleteCustomer('cus_missing')).resolves.toBeUndefined();
      expect(await strAdapter.listCharges({ customerId: 'cus_str', limit: 5, startingAfter: 'ch_0' })).toEqual({
        charges: [],
        hasMore: false,
      });
      expect((await strAdapter.retrieveCharge('ch_ok')).status).toBe('pending');
      await expect(strAdapter.retrieveCharge('ch_missing')).rejects.toMatchObject({ statusCode: 404 });
      expect(
        strAdapter.constructWebhookEvent(Buffer.from('{}'), 't=1,v1=sig', 'whsec_test').id,
      ).toBe('evt_sdk_1');
      expect(() => strAdapter.constructWebhookEvent(Buffer.from('{}'), 'bad', 'whsec_test')).toThrow(
        /Invalid Stripe webhook signature/,
      );
      const strSession = await strAdapter.retrieveCheckoutSession('cs_str');
      expect(strSession.customerId).toBe('cus_str');
      expect(strSession.paymentStatus).toBe('no_payment_required');
      expect(strSession.currency).toBe('USD');
      await expect(strAdapter.retrieveCheckoutSession('cs_bad_cur')).rejects.toThrow(
        /Unsupported or missing Stripe currency/,
      );
      await expect(strAdapter.retrieveCheckoutSession('cs_bad_mode')).rejects.toThrow(/Unsupported Stripe Checkout Session mode/);
      const strSub = await strAdapter.retrieveSubscription('sub_str');
      expect(strSub.status).toBe('incomplete_expired');
      expect(strSub.latestInvoiceId).toBe('in_str');
      expect(strSub.currency).toBe('USD');
      await expect(strAdapter.retrieveSubscription('sub_bad_cur')).rejects.toThrow(
        /Unsupported or missing Stripe currency/,
      );
      await expect(strAdapter.retrieveSubscription('sub_zero_ts')).rejects.toThrow(
        /missing valid positive timestamp/,
      );
      await expect(strAdapter.retrieveSubscription('sub_missing')).rejects.toMatchObject({ statusCode: 404 });
      expect(await strAdapter.resolveInvoiceByPaymentIntent('pi_str')).toMatchObject({
        id: 'in_str_parent',
        subscriptionId: 'sub_parent_str',
      });
      expect(await strAdapter.resolvePaymentIntentByInvoice('in_sub_pi')).toBe('pi_resolved_1');

      // LocalTestStripeGatewayAdapter test-sig-<hex> & malformed JSON validation
      const localStripeSig = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const evtPayload = Buffer.from(JSON.stringify({ id: 'evt_test_sig', type: 'invoice.paid', data: { object: {} } }), 'utf8');
      const expectedHex = crypto
        .createHmac('sha256', 'whsec_test')
        .update(evtPayload)
        .digest('hex');
      expect(
        localStripeSig.constructWebhookEvent(evtPayload, `test-sig-${expectedHex}`, 'whsec_test').id,
      ).toBe('evt_test_sig');
      expect(() =>
        localStripeSig.constructWebhookEvent(evtPayload, 'whsec_test', 'whsec_test'),
      ).toThrow(/Invalid Stripe webhook signature/);
      expect(() =>
        localStripeSig.constructWebhookEvent(Buffer.from('{broken', 'utf8'), `test-sig-${crypto.createHmac('sha256', 'whsec_test').update('{broken').digest('hex')}`, 'whsec_test'),
      ).toThrow(/Malformed Stripe webhook JSON/);

      const { app, cols, stripeGateway, config, firestore, deps } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          language: 'en',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });

      // Query validation for portalReturn ('0', '1', 'true', 'false', vs invalid)
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=0')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=false')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=invalid')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);

      // Expired 3-year trial grant (retainUntil <= now) does NOT block trial checkout eligibility
      expect(LOUNGE_TRIAL_GRANT_RETENTION_YEARS).toBe(3);
      expect(computeTrialGrantRetainUntilIso(new Date('2024-02-29T12:00:00.000Z'))).toBe(
        '2027-02-28T12:00:00.000Z',
      );
      const grantHash = computeActiveTrialGrantHash('x_999002', config.trialHmacKeyring);
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        trialTicketGrantedAt: '2020-01-01T00:00:00.000Z',
        retainUntil: '2023-01-01T00:00:00.000Z',
      });
      const catExpiredGrant = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b');
      expect(catExpiredGrant.body.trialEligible).toBe(true);

      // Unconsumed paid CREDIT_LOT lacking stripePaymentIntentId throws fail-fast invariant 500 error
      await cols.loungeCreditLots.doc('lot_no_pi').set({
        id: 'lot_no_pi',
        uid: 'uid_user_b',
        productId: 'CHARGE_TICKET_100',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 100,
        currency: 'USD',
        unitAmount: 350,
        status: 'ACTIVE',
        purchasedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_no_pi', confirmedWithdrawal: true })
        ).status,
      ).toBe(500);

      // Expired 14d credit lot throws 409 on EU withdrawal
      await cols.loungeCreditLots.doc('lot_old_eu').set({
        id: 'lot_old_eu',
        uid: 'uid_user_b',
        productId: 'CHARGE_TICKET_100',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 100,
        currency: 'USD',
        unitAmount: 350,
        status: 'ACTIVE',
        purchasedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_old_eu', confirmedWithdrawal: true })
        ).status,
      ).toBe(409);

      // Dispute blocked trial checkout returns 403 DISPUTE_BLOCKED (overwrite expired grant)
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        retainUntil: '2029-12-31T00:00:00.000Z',
      });
      const blockedTrial = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(blockedTrial.status).toBe(403);
      expect(blockedTrial.body.code).toBe('DISPUTE_BLOCKED');

      // Catalog shows TRIAL_ALREADY_USED + SUBSCRIPTION_ALREADY_ACTIVE, listOrders handles empty charges + DISPUTED/REFUNDED/COMPLETED
      const subB = (await cols.loungeSubscriptions.doc('uid_user_b').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_b').set({
        ...subB,
        trialTicketUsed: true,
        status: 'ACTIVE',
        tier: 'STANDARD',
        stripeCustomerId: 'cus_b_branch',
      });
      const catActive = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b');
      expect(catActive.body.products.find((p: { productId: string }) => p.productId === 'TRIAL_TICKET_50').ineligibleReason).toBe(
        'TRIAL_ALREADY_USED',
      );
      expect(catActive.body.products.find((p: { productId: string }) => p.productId === 'STANDARD_MONTHLY').ineligibleReason).toBe(
        'SUBSCRIPTION_ALREADY_ACTIVE',
      );

      jest
        .spyOn(stripeGateway, 'listCharges')
        .mockResolvedValueOnce({ charges: [], hasMore: false })
        .mockResolvedValueOnce({
          charges: [
            {
              id: 'ch_disp',
              customerId: 'cus_b_branch',
              status: 'succeeded',
              amount: 350,
              amountRefunded: 0,
              refunded: false,
              disputed: true,
              currency: 'USD',
              createdIso: '2026-11-24T00:00:00.000Z',
              metadata: { productId: 'CHARGE_TICKET_100' },
            },
            {
              id: 'ch_ref',
              customerId: 'cus_b_branch',
              status: 'succeeded',
              amount: 350,
              amountRefunded: 350,
              refunded: true,
              disputed: false,
              currency: 'USD',
              createdIso: '2026-11-24T00:00:00.000Z',
              metadata: { productId: 'WELCOME_BONUS_20' },
            },
          ],
          hasMore: false,
        });
      expect(
        (await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_b')).body.orders,
      ).toEqual([]);
      const dispRefOrders = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_b');
      expect(dispRefOrders.body.orders.map((o: { status: string }) => o.status)).toEqual(['DISPUTED', 'REFUNDED']);
      expect(dispRefOrders.body.orders[1].productId).toBe('UNKNOWN');

      // Nested parent.subscription_details.subscription webhook + missing subId ignored
      const nestedFailMissing = createSignedWebhookArgs({
        id: 'evt_fail_missing',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_only' } },
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('stripe-signature', nestedFailMissing.signature)
            .set('Content-Type', 'application/json')
            .send(nestedFailMissing.rawText)
        ).body.ignored,
      ).toBe(true);

      // Unconfigured / Coming Soon Stripe product & Free-only DisabledLoungeStripeGatewayAdapter
      const freeOnlyEnv = loadLoungeRuntimeConfig({
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'proj-coming-soon',
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec-coming-soon',
        LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
        LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
        FIREBASE_WEB_API_KEY: 'web-key',
        FIREBASE_WEB_APP_ID: 'web-app',
        LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
        GEMINI_API_KEY: 'gem-key',
        LOUNGE_X_OAUTH2_CLIENT_ID: 'cs-x-oauth2-cid',
        LOUNGE_X_OAUTH2_CLIENT_SECRET: 'cs-x-oauth2-csecret',
        LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
        IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
      });
      const freeOnlyDeps = createProductionLoungeDependencies({}, {
        config: freeOnlyEnv,
        firestore,
        authVerifier: deps.authVerifier,
      });
      const freeOnlyApp = createLoungeApp(freeOnlyDeps);
      const freeCfgRes = await request(freeOnlyApp).get('/api/v1/lounge/config');
      expect(freeCfgRes.body.billingEnabled).toBe(false);

      const comingSoonCat = await request(freeOnlyApp)
        .get('/api/v1/lounge/billing/catalog')
        .set('x-client-country', 'DE')
        .set('Authorization', 'Bearer uid_b');
      expect(comingSoonCat.status).toBe(200);
      expect(
        comingSoonCat.body.products.every(
          (p: { available: boolean; eligible: boolean; ineligibleReason?: string }) =>
            p.available === false && p.eligible === false && p.ineligibleReason === 'COMING_SOON',
        ),
      ).toBe(true);

      const comingSoonCheckout = await request(freeOnlyApp)
        .post('/api/v1/lounge/billing/checkout')
        .set('x-client-country', 'DE')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(comingSoonCheckout.status).toBe(409);
      expect(comingSoonCheckout.body.code).toBe('COMING_SOON');
    });

    it('reconciles Stripe cancel_at on GET /billing/subscription, maps portal already-canceling to 409, and prevents duplicate cancel portals', async () => {
      const mockStripeCancel = {
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_cancel_at_active',
              customer: 'cus_cancel_at',
              status: 'active',
              cancel_at_period_end: false,
              cancel_at: 1798821105,
              currency: 'jpy',
              items: { data: [{ current_period_end: 1799999999 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_cancel_at_terminal',
              customer: 'cus_cancel_at',
              status: 'canceled',
              cancel_at_period_end: false,
              cancel_at: 1798821105,
              currency: 'jpy',
              items: { data: [{ current_period_end: 1798821105 }] },
            }),
        },
        billingPortal: {
          sessions: {
            create: jest.fn().mockRejectedValueOnce(
              Object.assign(
                new Error(
                  'The subscription sub_cancel_test is already set to be canceled at period end.',
                ),
                { statusCode: 400, type: 'StripeInvalidRequestError' },
              ),
            ),
          },
        },
      };

      const adapter = new StripeSdkGatewayAdapter(
        'sk_test_cancel_check',
        mockStripeCancel as unknown as Stripe,
      );
      const cancelAtActive = await adapter.retrieveSubscription('sub_cancel_at_active');
      expect(cancelAtActive.status).toBe('active');
      expect(cancelAtActive.cancelAtPeriodEnd).toBe(true);
      expect(cancelAtActive.currentPeriodEndIso).toBe(new Date(1798821105 * 1000).toISOString());

      const cancelAtTerminal = await adapter.retrieveSubscription('sub_cancel_at_terminal');
      expect(cancelAtTerminal.status).toBe('canceled');
      expect(cancelAtTerminal.cancelAtPeriodEnd).toBe(false);

      await expect(
        adapter.createPortalSession({
          customerId: 'cus_cancel_at',
          returnUrl: 'http://localhost:4300/?portal_return=1',
          flow: 'subscription_cancel',
          subscriptionId: 'sub_cancel_test',
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'SUBSCRIPTION_ALREADY_CANCELING',
      });

      // Integration checks: stale ACTIVE Firestore syncs cleanly on plain GET /billing/subscription
      // and on 409 SUBSCRIPTION_ALREADY_CANCELING from Stripe Portal
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });

      const subCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      const storedActive = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      expect(storedActive.status).toBe('ACTIVE');

      // 1. Simulate portal already-canceling race (Firestore still ACTIVE, Stripe throws 409 conflict)
      jest.spyOn(stripeGateway, 'createPortalSession').mockRejectedValueOnce(
        new LoungeConflictError('Subscription is already scheduled for cancellation', {
          code: 'SUBSCRIPTION_ALREADY_CANCELING',
        }),
      );
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });

      const portalConflictRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portalConflictRes.status).toBe(409);
      expect(portalConflictRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );

      // 2. Subsequent subscription_cancel call short-circuits in use case without calling Stripe gateway
      const createPortalSpy = jest.spyOn(stripeGateway, 'createPortalSession');
      createPortalSpy.mockClear();
      const duplicateCancelRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(duplicateCancelRes.status).toBe(409);
      expect(duplicateCancelRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELING');
      expect(createPortalSpy).not.toHaveBeenCalled();

      // 3. Reset Firestore to stale ACTIVE and verify plain GET /billing/subscription (no portalReturn)
      // reconciles cancelAtPeriodEnd: true -> CANCELING from Stripe
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...storedActive,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });
      const syncedGetRes = await request(app)
        .get('/api/v1/lounge/billing/subscription')
        .set('Authorization', 'Bearer uid_a');
      expect(syncedGetRes.status).toBe(200);
      expect(syncedGetRes.body.subscription.status).toBe('CANCELING');
      expect(syncedGetRes.body.subscription.cancelAtPeriodEnd).toBe(true);

      // 4. Reset Firestore to stale ACTIVE and verify GET /billing/catalog also reconciles
      // cancelAtPeriodEnd: true -> CANCELING from Stripe immediately on opening Billing Hub
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...storedActive,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });
      const syncedCatalogRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      expect(syncedCatalogRes.status).toBe(200);
      expect(syncedCatalogRes.body.subscriptionStatus).toBe('CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );
    });

    it('resumes a cancel-scheduled Stripe subscription with zero immediate charge and enforces terminal/geo/disabled guards', async () => {
      // 1. StripeSdkGatewayAdapter sequentially clears both cancel_at_period_end and cancel_at without
      // passing mutually-exclusive fields in a single subscriptions.update request
      const updateSpy = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: false,
          cancel_at: 1798821105,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: false,
          cancel_at: null,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        });
      const retrieveSpy = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: true,
          cancel_at: 1798821105,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockResolvedValueOnce({
          id: 'sub_resume_terminal',
          customer: 'cus_resume_1',
          status: 'canceled',
          cancel_at_period_end: false,
          cancel_at: null,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockRejectedValueOnce(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }));

      const sdkAdapter = new StripeSdkGatewayAdapter('sk_test_resume', {
        subscriptions: {
          retrieve: retrieveSpy,
          update: updateSpy,
        },
      } as unknown as Stripe);

      const resumedSnapshot = await sdkAdapter.resumeCancelingSubscription('sub_resume_both');
      expect(updateSpy).toHaveBeenNthCalledWith(1, 'sub_resume_both', {
        cancel_at_period_end: false,
        expand: ['schedule', 'latest_invoice'],
      });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'sub_resume_both', {
        cancel_at: '',
        expand: ['schedule', 'latest_invoice'],
      });
      expect(resumedSnapshot.status).toBe('active');
      expect(resumedSnapshot.cancelAtPeriodEnd).toBe(false);

      const terminalSnapshot = await sdkAdapter.resumeCancelingSubscription('sub_resume_terminal');
      expect(terminalSnapshot.status).toBe('canceled');
      expect(updateSpy).toHaveBeenCalledTimes(2);

      await expect(sdkAdapter.resumeCancelingSubscription('sub_missing')).rejects.toMatchObject({
        statusCode: 404,
      });

      // 2. Full Express BFF flow: CANCELING -> ACTIVE -> idempotent retry -> PAST_DUE / CANCELED / GEO / COMING_SOON
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });

      // Missing Stripe subscription fails 409 SUBSCRIPTION_ALREADY_CANCELED
      const noSubRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(noSubRes.status).toBe(409);
      expect(noSubRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');

      const subCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      const activeDoc = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const existingStripeSub = await stripeGateway.retrieveSubscription(activeDoc.stripeSubscriptionId!);
      stripeGateway.seedTestSubscriptionState({
        ...existingStripeSub,
        cancelAtPeriodEnd: true,
      });
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      });

      const ordersBefore = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');

      const resumeRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(resumeRes.status).toBe(200);
      expect(resumeRes.body.resumed).toBe(true);
      expect(resumeRes.body.subscription.status).toBe('ACTIVE');
      expect(resumeRes.body.subscription.cancelAtPeriodEnd).toBe(false);
      expect(resumeRes.body.subscription.currentPeriodEnd).toBe(activeDoc.currentPeriodEnd);

      // Verify zero extra charges were created
      const ordersAfter = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');
      expect(ordersAfter.body.orders.length).toBe(ordersBefore.body.orders.length);

      // Idempotent call while already ACTIVE
      const idempotentRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(idempotentRes.status).toBe(200);
      expect(idempotentRes.body.resumed).toBe(false);
      expect(idempotentRes.body.subscription.status).toBe('ACTIVE');

      // PAST_DUE rejection
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'PAST_DUE',
        cancelAtPeriodEnd: false,
      });
      const pastDueRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(pastDueRes.status).toBe(409);
      expect(pastDueRes.body.code).toBe('SUBSCRIPTION_PAST_DUE');

      // Race condition: local DB says CANCELING, Stripe says terminal canceled -> syncs DB to CANCELED and returns 409
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      });
      stripeGateway.seedTestSubscriptionState({
        ...existingStripeSub,
        status: 'canceled',
        cancelAtPeriodEnd: false,
      });
      const canceledRaceRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(canceledRaceRes.status).toBe(409);
      expect(canceledRaceRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELED',
      );

      // Phase 1 EEA Geo block
      const eeaRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'DE');
      expect(eeaRes.status).toBe(403);
      expect(eeaRes.body.code).toBe('GEO_BLOCKED');

      // Coming Soon disabled Stripe gateway rejection
      const disabledGateway = new DisabledLoungeStripeGatewayAdapter();
      await expect(disabledGateway.resumeCancelingSubscription()).rejects.toMatchObject({
        statusCode: 409,
        code: 'COMING_SOON',
      });
    });
  });
});
