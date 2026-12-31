import request from 'supertest';
import { getCollections } from '@rebecca/db';
import {
  LOUNGE_DAILY_SIGNUP_CAP_MAX,
  LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
  LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
} from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig, loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LoungeAuthUseCase } from '../../src/features/auth/usecases/loungeAuth.usecase';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { LoungeQuotaExhaustedError } from '../../src/utils/errors';
import { loungeLogger } from '../../src/utils/logger';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-bff-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
    createCustomToken: jest.fn(async () => 'minted_token'),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
        createCustomToken: jest.fn(async () => 'minted_token'),
      }),
    }),
  }),
}));

describe('Runtime daily signup cap, pause (0), and orphan auth prevention (#670)', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('LOUNGE_GLOBAL_DAILY_SIGNUP_CAP config parsing', () => {
    it('accepts 0 (pause) and max boundary without clamping', () => {
      expect(
        loadLoungeRuntimeConfig({ NODE_ENV: 'test', LOUNGE_GLOBAL_DAILY_SIGNUP_CAP: '0' })
          .globalDailySignupCap,
      ).toBe(0);
      expect(
        loadLoungeRuntimeConfig({
          NODE_ENV: 'test',
          LOUNGE_GLOBAL_DAILY_SIGNUP_CAP: String(LOUNGE_DAILY_SIGNUP_CAP_MAX),
        }).globalDailySignupCap,
      ).toBe(LOUNGE_DAILY_SIGNUP_CAP_MAX);
    });

    it.each(['-1', '1.5', 'abc', String(LOUNGE_DAILY_SIGNUP_CAP_MAX + 1)])(
      'fails fast on invalid LOUNGE_GLOBAL_DAILY_SIGNUP_CAP="%s"',
      (rawCap) => {
        expect(() =>
          loadLoungeRuntimeConfig({ NODE_ENV: 'test', LOUNGE_GLOBAL_DAILY_SIGNUP_CAP: rawCap }),
        ).toThrow(/LOUNGE_GLOBAL_DAILY_SIGNUP_CAP/);
      },
    );
  });

  describe('LoungeAuthRepository override precedence & orphan cleanup', () => {
    it('prefers Firestore override over envCap, falls back when null, and handles cap=0 pause', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authMock = {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      };
      const repo = new LoungeAuthRepository(firestore, cols, keyring, authMock);

      // No settings doc -> falls back to envCap (5)
      expect(await repo.getEffectiveDailySignupStatus(5)).toEqual({
        effectiveCap: 5,
        todaySignupCount: 0,
        signupsPaused: false,
        dailySignupCapReached: false,
      });

      // Firestore override = 0 -> paused
      await cols.loungeRuntimeSettings.doc(LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID).set({
        id: LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
        globalDailySignupCap: 0,
        updatedAt: '2026-12-30T12:00:00.000Z',
        updatedBy: 'admin_1',
      });
      expect(await repo.getEffectiveDailySignupStatus(5)).toEqual({
        effectiveCap: 0,
        todaySignupCount: 0,
        signupsPaused: true,
        dailySignupCapReached: true,
      });
      await expect(
        repo.createUserWithConsent({
          uid: 'uid_paused',
          xUserId: 'x_paused',
          xHandle: '@paused',
          displayName: 'Paused',
          avatarUrl: 'assets/gemitec_icon.svg',
          disclaimerConsent: createValidLoungeConsent(1),
          onboardingCompleted: false,
          globalDailySignupCap: 5,
        }),
      ).rejects.toMatchObject({
        statusCode: 429,
        code: LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
      });

      // Firestore override = null -> falls back to envCap (1)
      await cols.loungeRuntimeSettings.doc(LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID).set({
        id: LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
        globalDailySignupCap: null,
        updatedAt: '2026-12-30T12:01:00.000Z',
        updatedBy: 'admin_1',
      });
      expect(await repo.getEffectiveDailySignupStatus(1)).toEqual({
        effectiveCap: 1,
        todaySignupCount: 0,
        signupsPaused: false,
        dailySignupCapReached: false,
      });

      // Register 1 user -> reaches envCap (1)
      await repo.createUserWithConsent({
        uid: 'uid_first',
        xUserId: 'x_first',
        xHandle: '@first',
        displayName: 'First',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: false,
        globalDailySignupCap: 1,
      });
      expect(await repo.getEffectiveDailySignupStatus(1)).toEqual({
        effectiveCap: 1,
        todaySignupCount: 1,
        signupsPaused: false,
        dailySignupCapReached: true,
      });

      // Registered user must NEVER be deleted by deleteOrphanedAuthUser
      await repo.deleteOrphanedAuthUser('uid_first');
      expect(authMock.deleteUser).not.toHaveBeenCalled();

      // Unregistered orphan IS deleted; auth/user-not-found is tolerated
      await repo.deleteOrphanedAuthUser('uid_orphan');
      expect(authMock.deleteUser).toHaveBeenCalledWith('uid_orphan');
      authMock.deleteUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });
      await expect(repo.deleteOrphanedAuthUser('uid_missing')).resolves.toBeUndefined();

      // Unexpected delete error surfaces fail-fast
      authMock.deleteUser.mockRejectedValueOnce(new Error('auth unavailable'));
      await expect(repo.deleteOrphanedAuthUser('uid_err')).rejects.toThrow(
        /Failed to delete orphaned Firebase Auth user/,
      );
    });
  });

  describe('LoungeAuthUseCase gating before createCustomToken & orphan cleanup on race', () => {
    it('blocks new user exchange when cap=0/reached before createCustomToken while allowing existing users', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const deleteUser = jest.fn().mockResolvedValue(undefined);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser,
      });

      // Seed existing registered user
      await authRepo.createUserWithConsent({
        uid: 'x_1001',
        xUserId: '1001',
        xHandle: '@existing',
        displayName: 'Existing',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 10,
      });

      const createCustomToken = jest.fn(async () => 'custom_tok');
      const exchangeCodeForProfile = jest.fn();
      const useCase = new LoungeAuthUseCase(
        authRepo,
        { verifyBearerToken: jest.fn() },
        'v1.45.2',
        1,
        0, // Paused via envCap = 0
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        { exchangeCodeForProfile },
        {
          createCustomToken,
          verifyIdToken: jest.fn(),
          revokeRefreshTokens: jest.fn(),
          deleteUser,
        },
      );

      // Existing user can still sign in when cap=0
      exchangeCodeForProfile.mockResolvedValueOnce({
        xUserId: '1001',
        username: 'existing',
        name: 'Existing',
      });
      await expect(
        useCase.exchangeXOAuth2Code({
          code: 'c1',
          codeVerifier: 'v'.repeat(43),
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        }),
      ).resolves.toEqual({ customToken: 'custom_tok' });
      expect(createCustomToken).toHaveBeenCalledTimes(1);

      // Brand-new user blocked BEFORE createCustomToken
      exchangeCodeForProfile.mockResolvedValueOnce({
        xUserId: '2002',
        username: 'newcomer',
        name: 'Newcomer',
      });
      await expect(
        useCase.exchangeXOAuth2Code({
          code: 'c2',
          codeVerifier: 'v'.repeat(43),
          redirectUri: 'https://lounge.example.com/auth/x/callback',
        }),
      ).rejects.toMatchObject({
        statusCode: 429,
        code: LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
      });
      expect(createCustomToken).toHaveBeenCalledTimes(1);
    });

    it('cleans up orphaned auth user when signUpWithX hits DAILY_SIGNUP_CAP_REACHED race without hiding 429', async () => {
      const deleteOrphanedAuthUser = jest.fn().mockRejectedValueOnce(new Error('cleanup boom'));
      const createUserWithConsent = jest.fn().mockRejectedValueOnce(
        new LoungeQuotaExhaustedError('Daily registration capacity reached; please try again later', {
          code: LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
        }),
      );
      const useCase = new LoungeAuthUseCase(
        {
          findUserByUid: jest.fn(),
          findUserByXUserId: jest.fn(),
          getEffectiveDailySignupStatus: jest.fn(),
          createUserWithConsent,
          recordLoginTimestamp: jest.fn(),
          recordSuspendedBlockedTrialGrant: jest.fn(),
          updateUserPreferences: jest.fn(),
          updateUserDisclaimerConsent: jest.fn(),
          updateUserStatus: jest.fn(),
          revokeSession: jest.fn(),
          deleteUser: jest.fn(),
          deleteOrphanedAuthUser,
        },
        {
          verifyBearerToken: jest.fn().mockResolvedValue({
            uid: 'x_race_99',
            xUserId: '99',
            xHandle: '@race',
            displayName: 'Race',
            avatarUrl: 'assets/gemitec_icon.svg',
          }),
        },
        'v1.45.2',
        1,
        10,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

      await expect(
        useCase.signUpWithX({
          idToken: 'tok_race',
          disclaimerConsent: createValidLoungeConsent(1),
        }),
      ).rejects.toMatchObject({
        statusCode: 429,
        code: LOUNGE_ERROR_CODE_DAILY_SIGNUP_CAP_REACHED,
      });
      expect(deleteOrphanedAuthUser).toHaveBeenCalledWith('x_race_99');
      expect(loungeLogger.warn).toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/lounge/config status flags (no raw count/cap leakage)', () => {
    it('exposes dailySignupCapReached and signupsPaused without raw effectiveCap or todaySignupCount', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const config = loadLoungeRuntimeConfig({
        NODE_ENV: 'test',
        GCP_PROJECT_ID: 'demo-rebecca-cap',
        LOUNGE_GLOBAL_DAILY_SIGNUP_CAP: '0',
      });
      const deps = createProductionLoungeDependencies({}, {
        config,
        firestore,
        stripeGateway: new LocalTestStripeGatewayAdapter('http://localhost:4300'),
      });
      const app = createLoungeApp(deps);

      const pausedRes = await request(app).get('/api/v1/lounge/config');
      expect(pausedRes.status).toBe(200);
      expect(pausedRes.body.signupsPaused).toBe(true);
      expect(pausedRes.body.dailySignupCapReached).toBe(true);
      expect(pausedRes.body.effectiveCap).toBeUndefined();
      expect(pausedRes.body.todaySignupCount).toBeUndefined();
      expect(pausedRes.body.globalDailySignupCap).toBeUndefined();

      await cols.loungeRuntimeSettings.doc(LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID).set({
        id: LOUNGE_RUNTIME_SETTINGS_GLOBAL_DOC_ID,
        globalDailySignupCap: 5,
        updatedAt: new Date().toISOString(),
        updatedBy: 'admin_1',
      });
      const openRes = await request(app).get('/api/v1/lounge/config');
      expect(openRes.status).toBe(200);
      expect(openRes.body.signupsPaused).toBe(false);
      expect(openRes.body.dailySignupCapReached).toBe(false);
    });
  });
});
