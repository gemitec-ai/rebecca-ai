import { getCollections } from '@rebecca/db';
import type { LoungeCreditLotDoc, LoungeSubscriptionDoc } from '@rebecca/types';
import {
  assertSafeStripeKeyConfiguration,
  loadLoungeRuntimeConfig,
  loadTrialHmacKeyring,
} from '../../src/config/loungeConfig';
import {
  applySubscriptionTransition,
  buildQuotaBreakdownAndWarning,
  evaluateLazyQuotaState,
  nextLocalMidnightAfter,
  resolveNextDailyResetIso,
} from '../../src/features/billing/domain/loungeQuota.engine';
import { FirestoreLoungeQuotaRepository } from '../../src/features/billing/repositories/loungeQuota.repository';
import { resolveClientGeo } from '../../src/utils/clientGeo';
import {
  computeActiveTrialGrantHash,
  computeAllTrialGrantHashes,
  computeTrialHmacDigest,
} from '../../src/utils/trialGrantHmac';
import { createInMemoryFirestore } from '../helpers/inMemoryFirestore.helpers';

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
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

const VALID_STAGING_ENV: NodeJS.ProcessEnv = {
  ...VALID_PROD_ENV,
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

describe('Private Lounge Config & Hybrid Quota Engine', () => {
  describe('assertSafeStripeKeyConfiguration', () => {
    it.each([
      'STRIPE_SECRET_KEY',
      'STRIPE_PUBLISHABLE_KEY',
      'LOUNGE_STRIPE_SECRET_KEY',
      'LOUNGE_STRIPE_PUBLISHABLE_KEY',
    ] as const)('rejects live Stripe key prefixes on %s outside production', (keyName) => {
      for (const liveVal of ['sk_live_abc', 'rk_live_abc', 'pk_live_abc'] as const) {
        expect(() =>
          assertSafeStripeKeyConfiguration({ NODE_ENV: 'development', [keyName]: liveVal }),
        ).toThrow(/Refusing live Stripe key/);
        expect(() => assertSafeStripeKeyConfiguration({ [keyName]: liveVal })).toThrow(
          /Refusing live Stripe key/,
        );
      }
    });

    it('allows test keys in test, live keys in production, and rejects test keys in production', () => {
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
  });

  describe('resolveClientGeo & trial HMAC keyring', () => {
    it.each([
      {
        headers: { 'x-client-country': 'jp' },
        opts: undefined,
        expected: { countryCode: 'JP', isEeaResident: false, currency: 'JPY', hasTrustedGeoHeader: true },
      },
      {
        headers: { 'cf-ipcountry': 'de' },
        opts: { trustedGeoHeader: 'cf-ipcountry' as const },
        expected: { countryCode: 'DE', isEeaResident: true, currency: 'USD', hasTrustedGeoHeader: true },
      },
      {
        headers: { 'x-country-code': 'jp' },
        opts: { trustedGeoHeader: 'x-country-code' as const },
        expected: { countryCode: 'JP', isEeaResident: false, currency: 'JPY', hasTrustedGeoHeader: true },
      },
      {
        headers: { 'cf-ipcountry': 'DE', 'x-client-country': 'JP' },
        opts: undefined,
        expected: { countryCode: 'JP', isEeaResident: false, currency: 'JPY', hasTrustedGeoHeader: true },
      },
      {
        headers: { 'cf-ipcountry': 'DE' },
        opts: undefined,
        expected: { countryCode: 'JP', isEeaResident: false, currency: 'JPY', hasTrustedGeoHeader: false },
      },
      {
        headers: { 'x-client-country': 'invalid' },
        opts: { defaultCountryCode: 'GB' },
        expected: { countryCode: 'GB', isEeaResident: true, currency: 'USD', hasTrustedGeoHeader: false },
      },
      {
        headers: { 'x-client-country': 'US' },
        opts: { existingPreferredCurrency: 'JPY' as const },
        expected: { countryCode: 'US', isEeaResident: false, currency: 'JPY', hasTrustedGeoHeader: true },
      },
    ])('resolves client geo from %o', ({ headers, opts, expected }) => {
      expect(resolveClientGeo(headers, opts)).toEqual(expected);
    });

    it('rejects malformed HMAC keyring configurations fail-fast', () => {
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
      expect(() => computeTrialHmacDigest('   ', 'sec')).toThrow(/must not be empty/);
    });

    it('orders rotated HMAC key hashes newest-first and rejects unknown active key version', () => {
      const rotated = loadTrialHmacKeyring({
        NODE_ENV: 'production',
        LOUNGE_TRIAL_HMAC_KEYS: '{"1":"old-sec","3":"new-sec"}',
      });

      expect(rotated.activeVersion).toBe(3);
      expect(computeAllTrialGrantHashes('100001', rotated).map((h) => h.keyVersion)).toEqual([3, 1]);
      expect(computeActiveTrialGrantHash('100001', rotated).keyVersion).toBe(3);
      expect(() =>
        computeActiveTrialGrantHash('100001', { activeVersion: 99, keys: rotated.keys }),
      ).toThrow(/Missing HMAC secret/);
    });
  });

  describe('loadLoungeRuntimeConfig', () => {
    it.each([
      { env: { K_SERVICE: 'lounge-bff' }, pattern: /NODE_ENV is required when running on Cloud Run/ },
      {
        env: { ...VALID_PROD_ENV, ALLOW_GEO_FALLBACK_COUNTRY: 'true' },
        pattern: /ALLOW_GEO_FALLBACK_COUNTRY=true is forbidden/,
      },
      {
        env: { ...VALID_PROD_ENV, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
        pattern: /Refusing local emulator environment variable FIRESTORE_EMULATOR_HOST/,
      },
      {
        env: { ...VALID_PROD_ENV, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
        pattern: /Refusing local emulator environment variable FIREBASE_AUTH_EMULATOR_HOST/,
      },
      {
        env: { ...VALID_PROD_ENV, USE_FIREBASE_EMULATORS: 'true' },
        pattern: /USE_FIREBASE_EMULATORS=true is forbidden/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_BATCH_OIDC_AUDIENCE: undefined },
        pattern: /LOUNGE_BATCH_OIDC_AUDIENCE and LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL are required/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'not-an-email' },
        pattern: /must contain comma-separated valid service account emails/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_TRUSTED_GEO_HEADER: 'x-untrusted' },
        pattern: /Unsupported LOUNGE_TRUSTED_GEO_HEADER/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_FIREBASE_TENANT_ID: undefined },
        pattern: /LOUNGE_FIREBASE_TENANT_ID is required/,
      },
      {
        env: { ...VALID_PROD_ENV, CORS_ALLOWED_ORIGINS: 'http://lounge.example.com' },
        pattern: /CORS_ALLOWED_ORIGINS must use https:\/\/ in production/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_PUBLIC_ORIGIN: 'ftp://invalid.example.com' },
        pattern: /Invalid URL protocol/,
      },
      {
        env: { ...VALID_PROD_ENV, CORS_ALLOWED_ORIGINS: 'https://lounge.example.com, *' },
        pattern: /wildcard/,
      },
      {
        env: { ...VALID_PROD_ENV, STRIPE_PRICE_TRIAL_JPY: 'price_test_trial_jpy' },
        pattern: /Refusing placeholder Stripe Price ID/,
      },
      {
        env: { ...VALID_PROD_ENV, PORT: 'invalid' },
        pattern: /Invalid positive integer/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_IMAGE_SIMILARITY_THRESHOLD: '1.5' },
        pattern: /Invalid number/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_IMAGE_SIMILARITY_THRESHOLD: 'NaN' },
        pattern: /Invalid number/,
      },
      {
        env: { NODE_ENV: 'production', LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec' },
        pattern: /GCP_PROJECT_ID/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_PHASE2_EEA_ENABLED: 'maybe' },
        pattern: /Invalid boolean value/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_NEW_PURCHASES_PAUSED: 'yes' },
        pattern: /Invalid boolean value/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_GEMINI_THINKING_LEVEL: 'ULTRA' },
        pattern: /Invalid thinking level/,
      },
      {
        env: { ...VALID_PROD_ENV, GEMINI_API_KEY: undefined },
        pattern: /GEMINI_API_KEY is required/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_ALLOWED_X_USER_IDS: '@handle_not_allowed' },
        pattern: /Invalid X user ID/,
      },
      {
        env: { ...VALID_PROD_ENV, LOUNGE_ALLOWED_X_USER_IDS: '1000000001,' },
        pattern: /Invalid X user ID/,
      },
      {
        env: { ...VALID_STAGING_ENV, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
        pattern: /Refusing local emulator environment variable/,
      },
      {
        env: { ...VALID_STAGING_ENV, ALLOW_GEO_FALLBACK_COUNTRY: 'true' },
        pattern: /ALLOW_GEO_FALLBACK_COUNTRY=true is forbidden/,
      },
      {
        env: { ...VALID_STAGING_ENV, CORS_ALLOWED_ORIGINS: 'http://staging.example.com' },
        pattern: /must use https:\/\/ in production/,
      },
      {
        env: {
          ...VALID_STAGING_ENV,
          LOUNGE_X_OAUTH2_CLIENT_ID: undefined,
          LOUNGE_X_OAUTH2_CLIENT_SECRET: undefined,
        },
        pattern: /LOUNGE_X_OAUTH2_CLIENT_ID and LOUNGE_X_OAUTH2_CLIENT_SECRET are required/,
      },
    ])('fails fast on invalid env config matching $pattern', ({ env, pattern }) => {
      expect(() => loadLoungeRuntimeConfig(env)).toThrow(pattern);
    });

    it('supports free-only and partial Stripe configurations cleanly in production', () => {
      const freeOnlyEnv: NodeJS.ProcessEnv = {
        ...VALID_PROD_ENV,
        STRIPE_SECRET_KEY: undefined,
        STRIPE_WEBHOOK_SECRET: undefined,
        STRIPE_PRICE_TRIAL_JPY: undefined,
        STRIPE_PRICE_CHARGE_JPY: undefined,
        STRIPE_PRICE_STANDARD_JPY: undefined,
        STRIPE_PRICE_TRIAL_USD: undefined,
        STRIPE_PRICE_CHARGE_USD: undefined,
        STRIPE_PRICE_STANDARD_USD: undefined,
        SUPPORT_CONTACT_EMAIL: 'support@example.com',
      };
      const freeCfg = loadLoungeRuntimeConfig(freeOnlyEnv);
      expect(freeCfg.billingEnabled).toBe(false);
      expect(freeCfg.contactEmail).toBe('support [at mark] example.com');
      expect(freeCfg.stripePriceIds.JPY.STANDARD_MONTHLY).toBeNull();

      const partialCfg = loadLoungeRuntimeConfig({
        ...freeOnlyEnv,
        STRIPE_SECRET_KEY: 'sk_live_partial',
        STRIPE_WEBHOOK_SECRET: 'whsec_partial',
        STRIPE_PRICE_TRIAL_JPY: 'price_live_trial',
        STRIPE_PRICE_CHARGE_JPY: 'price_live_charge',
      });
      expect(partialCfg.billingEnabled).toBe(true);
      expect(partialCfg.stripePriceIds.JPY.TRIAL_TICKET_50).toBe('price_live_trial');
      expect(partialCfg.stripePriceIds.JPY.STANDARD_MONTHLY).toBeNull();
    });

    it('parses valid production overrides and disables local-only auth bypass switches', () => {
      const cfg = loadLoungeRuntimeConfig({
        ...VALID_PROD_ENV,
        LOUNGE_TRUSTED_GEO_HEADER: 'x-country-code',
        LOUNGE_GEMINI_THINKING_LEVEL: 'low',
        LOUNGE_MAX_OUTPUT_TOKENS: '9999',
        NO_AUTH: 'true',
        BATCH_SECRET_KEY: 'ignored-in-prod',
        LOUNGE_DISCLAIMER_VERSION: '2',
        ALLOW_GEO_FALLBACK_COUNTRY: 'false',
        LOUNGE_IMAGE_SIMILARITY_THRESHOLD: '0.75',
        LOUNGE_ALLOWED_X_USER_IDS: ' 1000000001 , 1000000002 ',
        LOUNGE_GEMINI_SEARCH_MODEL: ' custom-search-model ',
        LOUNGE_GEMINI_DREAMING_MODEL: ' custom-dreaming-model ',
        LOUNGE_NEW_PURCHASES_PAUSED: 'true',
      });

      expect(cfg).toMatchObject({
        port: 8083,
        trustedGeoHeader: 'x-country-code',
        geminiThinkingLevel: 'LOW',
        geminiMaxOutputTokens: 4096,
        geminiSearchModel: 'custom-search-model',
        geminiDreamingModel: 'custom-dreaming-model',
        disclaimerVersion: 2,
        imageSimilarityThreshold: 0.75,
        noAuth: false,
        allowDefaultGeoFallback: false,
        newPurchasesPaused: true,
      });
      expect(cfg.batchSecretKey).toBeUndefined();
      expect(Array.from(cfg.allowedXUserIds ?? [])).toEqual(['1000000001', '1000000002']);
      expect(cfg.firebaseWebConfig).toMatchObject({ projectId: 'proj-1', tenantId: 'tenant-lounge' });
      expect(loadLoungeRuntimeConfig({ ...VALID_PROD_ENV, LOUNGE_GEMINI_DREAMING_MODEL: '   ' }).geminiDreamingModel).toBe(
        'gemini-3.1-flash-lite',
      );
      expect(loadLoungeRuntimeConfig(VALID_PROD_ENV)).toMatchObject({
        geminiMaxOutputTokens: 2048,
        imageSimilarityThreshold: 0.4,
        newPurchasesPaused: false,
      });
      expect(loadLoungeRuntimeConfig(VALID_STAGING_ENV).isDeployedEnv).toBe(true);
      expect(
        loadLoungeRuntimeConfig({ ...VALID_PROD_ENV, LOUNGE_TRUSTED_GEO_HEADER: 'cf-ipcountry' })
          .trustedGeoHeader,
      ).toBe('cf-ipcountry');
    });

    it.each([
      { raw: '   ', expected: 'MEDIUM' },
      { raw: 'MINIMAL', expected: 'MINIMAL' },
      { raw: 'HIGH', expected: 'HIGH' },
    ])('resolves LOUNGE_GEMINI_THINKING_LEVEL=%s to $expected', ({ raw, expected }) => {
      expect(
        loadLoungeRuntimeConfig({ ...VALID_PROD_ENV, LOUNGE_GEMINI_THINKING_LEVEL: raw })
          .geminiThinkingLevel,
      ).toBe(expected);
    });
  });

  describe('FirestoreLoungeQuotaRepository & pure quota domain', () => {
    it('computes DST spring-forward local midnights and enforces 24h anti-TZ-hop clamps', () => {
      expect(
        nextLocalMidnightAfter(new Date('2026-03-07T18:00:00.000Z'), 'America/Los_Angeles'),
      ).toBe('2026-03-08T08:00:00.000Z');
      expect(
        nextLocalMidnightAfter(new Date('2026-03-08T20:00:00.000Z'), 'America/Los_Angeles'),
      ).toBe('2026-03-09T07:00:00.000Z');
      expect(nextLocalMidnightAfter(new Date('2026-11-24T12:00:00.000Z'), 'Mars/Olympus')).toBe(
        '2026-11-24T15:00:00.000Z',
      );

      const lastResetIso = '2026-11-24T00:00:00.000Z';
      const now = new Date('2026-11-24T01:00:00.000Z');
      const clamped = resolveNextDailyResetIso(now, lastResetIso, 'UTC', 'Asia/Tokyo');
      expect(Date.parse(clamped)).toBeGreaterThanOrEqual(
        Date.parse(lastResetIso) + 24 * 60 * 60 * 1000,
      );
      expect(resolveNextDailyResetIso(now, 'not-a-date', 'UTC', 'Asia/Tokyo')).toBe(
        nextLocalMidnightAfter(now, 'Asia/Tokyo'),
      );
    });

    it('returns null when syncing a missing subscription and degrades expired CANCELING state cleanly', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const engine = new FirestoreLoungeQuotaRepository(firestore, cols);
      expect(await engine.syncLazyState('uid_missing', 'Asia/Tokyo')).toBeNull();

      const now = new Date('2026-11-24T10:00:00.000Z');
      const uid = 'uid_quota_001';
      const sub: LoungeSubscriptionDoc = {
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

      await cols.loungeSubscriptions.doc(uid).set(sub);
      await cols.loungeCreditLots.doc(expiredLot.id).set(expiredLot);
      await cols.loungeCreditLots.doc(soonLot.id).set(soonLot);

      const synced = await engine.syncLazyState(uid, 'Asia/Tokyo', now);
      expect(synced?.subscription).toMatchObject({
        tier: 'FREE',
        status: 'CANCELED',
        dailyTurnQuota: 3,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 1,
        earliestLotExpiresAt: soonLot.expiresAt,
      });

      const breakdown = buildQuotaBreakdownAndWarning(synced!.subscription, synced!.activeLots, true, now);
      expect(breakdown.quotaBreakdown.phase2EuWithdrawalEligible).toBe(true);
      expect(breakdown.expiringSoonWarning?.expiringTurns).toBe(1);
    });

    it('consumes lots FIFO, restores on compensate, and throws 429 once exhausted', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const engine = new FirestoreLoungeQuotaRepository(firestore, cols);
      const uid = 'uid_fifo_001';
      const now = new Date('2026-11-24T10:00:00.000Z');

      await cols.loungeSubscriptions.doc(uid).set({
        uid,
        tier: 'FREE',
        status: 'CANCELED',
        billingCurrency: 'JPY',
        dailyTurnQuota: 3,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 2,
        remainingChatTurns: 2,
        earliestLotExpiresAt: '2026-11-30T10:00:00.000Z',
        lastDailyResetAt: '2026-11-23T15:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-25T15:00:00.000Z',
        currentPeriodEnd: '2026-11-24T09:30:00.000Z',
        trialTicketUsed: true,
        cancelAtPeriodEnd: false,
        todaysConsumedDailyTurns: 3,
        updatedAt: now.toISOString(),
      });
      await cols.loungeCreditLots.doc('lot_soon').set({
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
      });
      await cols.loungeCreditLots.doc('lot_later').set({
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
      });

      const r1 = await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_1', now);
      expect(r1).toMatchObject({ source: 'LOT', lotId: 'lot_soon' });
      expect((await cols.loungeCreditLots.doc('lot_soon').get()).data()?.status).toBe('EXHAUSTED');

      await engine.compensateTurn(r1, now);
      expect((await cols.loungeCreditLots.doc('lot_soon').get()).data()?.status).toBe('ACTIVE');

      await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_2', now);
      await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_3', now);
      await expect(engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_4', now)).rejects.toMatchObject({
        statusCode: 429,
        code: 'QUOTA_EXHAUSTED',
      });
    });

    it('resets daily turns next day, ignores cross-day compensate, and computes upgrade top-up', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const engine = new FirestoreLoungeQuotaRepository(firestore, cols);
      const uid = 'uid_daily_001';
      const nextDay = new Date('2026-11-25T16:00:00.000Z');

      await cols.loungeSubscriptions.doc(uid).set({
        uid,
        tier: 'FREE',
        status: 'CANCELED',
        billingCurrency: 'JPY',
        dailyTurnQuota: 3,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 0,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-23T15:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-25T15:00:00.000Z',
        currentPeriodEnd: '2026-11-24T09:30:00.000Z',
        trialTicketUsed: false,
        cancelAtPeriodEnd: false,
        todaysConsumedDailyTurns: 3,
        updatedAt: '2026-11-24T10:00:00.000Z',
      });

      const rDaily = await engine.reserveTurn(uid, 'Asia/Tokyo', 'msg_day2', nextDay);
      expect(rDaily.source).toBe('DAILY');
      expect(rDaily.subscription.dailyRemainingTurns).toBe(2);

      await engine.compensateTurn(rDaily, nextDay);
      expect((await cols.loungeSubscriptions.doc(uid).get()).data()?.dailyRemainingTurns).toBe(3);

      await engine.compensateTurn(
        { ...rDaily, nextDailyResetAt: '2026-11-24T15:00:00.000Z' },
        nextDay,
      );
      const afterCrossDay = (await cols.loungeSubscriptions.doc(uid).get()).data()!;
      expect(afterCrossDay.dailyRemainingTurns).toBe(3);

      const upgraded = applySubscriptionTransition(
        { ...afterCrossDay, todaysConsumedDailyTurns: 3, dailyRemainingTurns: 2 },
        [],
        'Asia/Tokyo',
        'STANDARD',
        'ACTIVE',
        nextDay,
      );
      expect(upgraded.subscription.dailyTurnQuota).toBe(50);
      expect(upgraded.subscription.dailyRemainingTurns).toBe(47);
      expect(upgraded.ledgerEntries.some((l) => l.deltaType === 'UPGRADE_TOPUP')).toBe(true);

      expect(
        evaluateLazyQuotaState({ ...afterCrossDay, nextDailyResetAt: 'bad-date' }, [], 'UTC', nextDay)
          .mutated,
      ).toBe(true);
    });
  });
});
