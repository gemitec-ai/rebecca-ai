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

describe('Private Lounge Config & Hybrid Quota Engine', () => {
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
      expect(defaultCfg.imageSimilarityThreshold).toBe(0.4);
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
});
