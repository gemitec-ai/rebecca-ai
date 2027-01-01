import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeAuthPort } from '../ports/lounge-auth.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticUser,
} from '../../testing/lounge-test-fixtures.helpers';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeAuthStore } from './lounge-auth.store';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeAuthStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeAuthStore;
  let shell: LoungeShellStore;
  let accountStore: LoungeAccountOptionsStore;
  let authServiceStub: {
    configured: boolean;
    isConfigured: jest.Mock<boolean, []>;
    configure: jest.Mock;
    hasPersistedSessionHint: jest.Mock<Promise<boolean>, []>;
    getDefaultAuthMode: jest.Mock<'LOGIN' | 'SIGNUP', []>;
    waitForInit: jest.Mock<Promise<void>, []>;
    getToken: jest.Mock<Promise<string | null>, []>;
    isXOAuth2Configured: jest.Mock<boolean, []>;
    buildXOAuth2AuthorizePayload: jest.Mock;
    navigateToAuthorizeUrl: jest.Mock;
    signInWithCustomToken: jest.Mock;
    signOutFirebase: jest.Mock<Promise<void>, []>;
    prefetchSdk: jest.Mock;
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    fakeBff = new InMemoryLoungeBffFake();
    authServiceStub = {
      configured: true,
      isConfigured: jest.fn(() => authServiceStub.configured),
      configure: jest.fn(),
      hasPersistedSessionHint: jest.fn(async () => true),
      getDefaultAuthMode: jest.fn(() => 'SIGNUP'),
      waitForInit: jest.fn(async () => undefined),
      getToken: jest.fn(async () => 'fb-token-1'),
      isXOAuth2Configured: jest.fn(() => true),
      buildXOAuth2AuthorizePayload: jest.fn(() => ({
        redirectUri: 'http://localhost/auth/x/callback',
      })),
      navigateToAuthorizeUrl: jest.fn(),
      signInWithCustomToken: jest.fn(async () => ({
        idToken: 'custom-token-id-jwt',
        uid: 'x_1000000001',
      })),
      signOutFirebase: jest.fn(async () => undefined),
      prefetchSdk: jest.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAuthPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        { provide: LoungeAuthService, useValue: authServiceStub },
      ],
    });
    store = TestBed.inject(LoungeAuthStore);
    shell = TestBed.inject(LoungeShellStore);
    accountStore = TestBed.inject(LoungeAccountOptionsStore);
    shell.isProductionRuntime.set(false);
    shell.disclaimerVersion.set(1);
    shell.phase2EeaEnabled.set(false);
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    TestBed.resetTestingModule();
  });

  it('enforces scroll completion and Phase 1 non-EEA eligibility before enabling sign-up', () => {
    store.setAuthMode('SIGNUP');
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    expect(store.disclaimerChecked()).toBe(false);
    expect(store.nonEeaEligibilityChecked()).toBe(false);
    expect(store.canSubmitSignUp()).toBe(false);

    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    expect(store.canSubmitSignUp()).toBe(false);

    store.setNonEeaEligibilityChecked(true);
    expect(store.canSubmitSignUp()).toBe(true);
  });

  it('resets disclaimer scroll and checkbox states when switching authMode', () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setAuthMode('LOGIN');
    expect(store.disclaimerScrolledToBottom()).toBe(false);
    expect(store.disclaimerChecked()).toBe(false);
  });

  it('restores session via persisted hint and signs out stale Firebase state on 401/403', async () => {
    authServiceStub.hasPersistedSessionHint.mockResolvedValueOnce(false);
    expect(await store.restoreSession()).toBeNull();

    jest
      .spyOn(fakeBff, 'loginWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(401, 'Expired'));
    expect(await store.restoreSession()).toBeNull();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);

    jest
      .spyOn(fakeBff, 'loginWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(403, 'Geo blocked', 'GEO_BLOCKED'));
    await expect(store.restoreSession()).rejects.toMatchObject({ statusCode: 403 });
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(2);
  });

  it('fails closed in production when Firebase Web config is missing', async () => {
    authServiceStub.configured = false;
    shell.isProductionRuntime.set(true);
    const getCurSpy = jest.spyOn(fakeBff, 'getCurrentSession');
    expect(await store.restoreSession()).toBeNull();
    expect(getCurSpy).not.toHaveBeenCalled();

    await store.submitLoginWithX('', async () => undefined);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('completes OAuth 2.0 PKCE login callback while storing intent in both storages without PKCE secrets', async () => {
    const startSpy = jest.spyOn(fakeBff, 'startXOAuth2Authorize');
    await store.submitLoginWithX('', async () => undefined);
    expect(startSpy).toHaveBeenCalledWith({ redirectUri: 'http://localhost/auth/x/callback' });
    const storedSessionIntent = window.sessionStorage.getItem('lounge_pending_x_auth_intent') ?? '';
    const storedLocalIntent = window.localStorage.getItem('lounge_pending_x_auth_intent') ?? '';
    expect(storedSessionIntent.length).toBeGreaterThan(0);
    expect(storedLocalIntent).toBe(storedSessionIntent);
    expect(storedSessionIntent).not.toContain('verifier');
    expect(storedSessionIntent).not.toContain('pkce-state');

    const exchangeSpy = jest.spyOn(fakeBff, 'exchangeXOAuth2Code');
    const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_code_login&state=state_1');
    const restored = await store.restoreSession();
    expect(exchangeSpy).toHaveBeenCalledWith({ code: 'x_code_login', state: 'state_1' });
    expect(loginSpy).toHaveBeenCalledWith({ idToken: 'custom-token-id-jwt' });
    expect(restored?.user.uid).toBe('uid_test_001');
    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toBe('');
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
  });

  it('maps unregistered callback login 401 to ACCOUNT_NOT_FOUND, switches to SIGNUP with guidance banner, and clears Firebase session', async () => {
    await store.submitLoginWithX('', async () => undefined);
    window.history.replaceState({}, '', '/auth/x/callback?code=x_unreg&state=s1');
    jest
      .spyOn(fakeBff, 'loginWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(401, 'Not registered'));

    await expect(store.restoreSession()).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
    expect(store.authMode()).toBe('SIGNUP');
    expect(store.showAccountNotFoundSignUpBanner()).toBe(true);
    expect(shell.errorMessage()).toBeNull();

    // Switching tabs clears the guidance banner.
    store.setAuthMode('LOGIN');
    expect(store.showAccountNotFoundSignUpBanner()).toBe(false);
  });

  it('handles OAuth 2.0 callback cancellation (access_denied) by clearing both storages and ignores unrelated routes without wiping pending intent', async () => {
    await store.submitLoginWithX('', async () => undefined);
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).not.toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).not.toBeNull();

    window.history.replaceState({}, '', '/auth/x/callback?error=access_denied&state=s1');
    expect(await store.restoreSession()).toBeNull();
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();

    // Unrelated route load (e.g., another open tab) must NOT consume or delete pending intent.
    await store.submitLoginWithX('', async () => undefined);
    const savedLocal = window.localStorage.getItem('lounge_pending_x_auth_intent');
    const savedSession = window.sessionStorage.getItem('lounge_pending_x_auth_intent');
    const exchangeSpy = jest.spyOn(fakeBff, 'exchangeXOAuth2Code');
    window.history.replaceState({}, '', '/?code=unrelated&state=unrelated');
    authServiceStub.getToken.mockResolvedValueOnce(null);
    await store.restoreSession();
    expect(exchangeSpy).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?code=unrelated&state=unrelated');
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBe(savedLocal);
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBe(savedSession);
  });

  it('preserves sign-up disclaimer consent across OAuth 2.0 PKCE round-trip', async () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('', undefined, async () => undefined);

    const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_signup&state=s1');
    await store.restoreSession();
    expect(signUpSpy).toHaveBeenCalledWith(
      expect.objectContaining({ idToken: 'custom-token-id-jwt' }),
    );
  });

  it('auto-switches to SIGNUP with banner on explicit login 404/401, clears on signup success, and triggers signOut on logout', async () => {
    store.setAuthMode('LOGIN');
    jest
      .spyOn(fakeBff, 'loginWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(404, 'Unregistered'));
    await store.submitLoginWithX('explicit-jwt', async () => undefined);
    expect(store.authMode()).toBe('SIGNUP');
    expect(store.showAccountNotFoundSignUpBanner()).toBe(true);
    expect(shell.errorMessage()).toBeNull();
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);

    // Completing sign-up clears the guidance banner.
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('signup-jwt', undefined, async () => undefined);
    expect(store.showAccountNotFoundSignUpBanner()).toBe(false);

    const onReset = jest.fn();
    await store.logout(onReset);
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(2);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('enforces re-consent gate and mid-session version upgrade cleanly', async () => {
    const outdated = createSyntheticUser({
      disclaimerConsent: {
        ...fakeBff.user.disclaimerConsent,
        disclaimerVersion: 0,
      },
    });
    accountStore.applyHydratedSummary(createSyntheticAccountSummary({ user: outdated }), 1);
    store.resolvePostAuthView(outdated);
    expect(store.isReconsentRequired()).toBe(true);
    expect(shell.activeView()).toBe('CHAT');

    await store.submitDisclaimerReconsent();
    expect(shell.errorMessage()).toBe(shell.t('scrollRequiredError'));

    store.triggerMidSessionReconsent(2);
    expect(shell.disclaimerVersion()).toBe(2);
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);

    await store.submitDisclaimerReconsent();
    expect(store.isReconsentRequired()).toBe(false);
    expect(accountStore.agreedDisclaimerVersion()).toBe(2);
  });

  it('fails fast when xOAuth2ClientId is missing during login or signup', async () => {
    authServiceStub.isXOAuth2Configured.mockReturnValue(false);
    await store.submitLoginWithX('', async () => undefined);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    shell.dismissError();
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('', undefined, async () => undefined);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('cleans up Firebase on explicit signup 409 conflict and rejects CSRF state mismatch', async () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    jest
      .spyOn(fakeBff, 'signUpWithX')
      .mockRejectedValueOnce(new LoungeClientApiError(409, 'Conflict'));
    await store.submitSignUpWithX('explicit-jwt', 'oauth-1', async () => undefined);
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);

    await store.submitLoginWithX('', async () => undefined);
    jest
      .spyOn(fakeBff, 'exchangeXOAuth2Code')
      .mockRejectedValueOnce(new LoungeClientApiError(401, 'State mismatch'));
    window.history.replaceState({}, '', '/auth/x/callback?code=evil&state=wrong');
    await expect(store.restoreSession()).rejects.toMatchObject({ statusCode: 401 });
  });

  it('surfaces error and keeps re-consent overlay open when updateDisclaimerConsent fails', async () => {
    store.triggerMidSessionReconsent(2);
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    fakeBff.shouldFailReconsent = true;

    await store.submitDisclaimerReconsent();
    expect(store.isReconsentRequired()).toBe(true);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('still calls onResetLocalState and signOutFirebase when BFF logout rejects', async () => {
    fakeBff.shouldFailLogout = true;
    const onReset = jest.fn();
    await store.logout(onReset);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('tracks partial scroll progress and unlocks only within bottom threshold', () => {
    store.updateDisclaimerScroll(100, 200, 600);
    expect(store.disclaimerScrollProgress()).toBe(25);
    expect(store.disclaimerScrolledToBottom()).toBe(false);

    store.updateDisclaimerScroll(395, 200, 600);
    expect(store.disclaimerScrolledToBottom()).toBe(true);
    expect(store.disclaimerScrolledAt()).not.toBeNull();
  });

  it('rejects OAuth callback with provider error or missing code/state and clears both storages', async () => {
    await store.submitLoginWithX('', async () => undefined);
    window.history.replaceState({}, '', '/auth/x/callback?error=server_error');
    await expect(store.restoreSession()).rejects.toMatchObject({ statusCode: 401 });
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();

    await store.submitLoginWithX('', async () => undefined);
    window.history.replaceState({}, '', '/auth/x/callback?state=s1');
    await expect(store.restoreSession()).rejects.toMatchObject({
      statusCode: 401,
      message: 'X OAuth 2.0 state verification failed',
    });
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();

    await store.submitLoginWithX('', async () => undefined);
    window.history.replaceState({}, '', '/auth/x/callback?code=abc');
    await expect(store.restoreSession()).rejects.toMatchObject({
      statusCode: 401,
      message: 'X OAuth 2.0 state verification failed',
    });
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
  });

  it('recovers LOGIN across isolated tabs when sessionStorage is empty and only localStorage has pending intent', async () => {
    await store.submitLoginWithX('', async () => undefined);
    window.sessionStorage.clear();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).not.toBeNull();

    const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_android_login&state=s_android_1');
    const loginSession = await store.restoreSession();
    expect(loginSession?.user.uid).toBe('uid_test_001');
    expect(loginSpy).toHaveBeenCalledWith({ idToken: 'custom-token-id-jwt' });
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
  });

  it('recovers SIGNUP across isolated tabs when sessionStorage is empty and only localStorage has pending intent', async () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('', undefined, async () => undefined);
    window.sessionStorage.clear();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).not.toBeNull();

    const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_android_signup&state=s_android_2');
    const signUpSession = await store.restoreSession();
    expect(signUpSession?.user.uid).toBe('uid_test_001');
    expect(signUpSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        idToken: 'custom-token-id-jwt',
        language: shell.lang(),
        timezone: shell.timezone(),
        disclaimerConsent: expect.objectContaining({
          disclaimerVersion: 1,
          agreedToGeminiTrainingUsage: true,
          agreedToZeroPiiProhibition: true,
          agreedToOneWayMemoryIsolation: true,
          agreedToNonEeaEligibility: true,
        }),
      }),
    );
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
  });

  it('falls back to sessionStorage for LOGIN when localStorage throws SecurityError', async () => {
    const storageProto = Object.getPrototypeOf(window.localStorage) as Storage;
    const origSet = storageProto.setItem;
    const origGet = storageProto.getItem;
    const origRemove = storageProto.removeItem;
    const securityErr = new DOMException('Blocked', 'SecurityError');

    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origSet.call(this, k, v);
    });
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origGet.call(this, k);
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origRemove.call(this, k);
    });

    try {
      await store.submitLoginWithX('', async () => undefined);
      expect(origGet.call(window.sessionStorage, 'lounge_pending_x_auth_intent')).not.toBeNull();

      const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
      window.history.replaceState({}, '', '/auth/x/callback?code=x_sec_login&state=s_sec_login');
      const restored = await store.restoreSession();
      expect(restored?.user.uid).toBe('uid_test_001');
      expect(loginSpy).toHaveBeenCalledWith({ idToken: 'custom-token-id-jwt' });
      expect(origGet.call(window.sessionStorage, 'lounge_pending_x_auth_intent')).toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('falls back to sessionStorage for SIGNUP when localStorage throws SecurityError or holds corrupt data', async () => {
    const storageProto = Object.getPrototypeOf(window.localStorage) as Storage;
    const origSet = storageProto.setItem;
    const origGet = storageProto.getItem;
    const origRemove = storageProto.removeItem;
    const securityErr = new DOMException('Blocked', 'SecurityError');

    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origSet.call(this, k, v);
    });
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origGet.call(this, k);
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.localStorage) {
        throw securityErr;
      }
      return origRemove.call(this, k);
    });

    try {
      store.setAuthMode('SIGNUP');
      store.updateDisclaimerScroll(100, 100, 100);
      store.setDisclaimerChecked(true);
      store.setNonEeaEligibilityChecked(true);
      await store.submitSignUpWithX('', undefined, async () => undefined);
      expect(origGet.call(window.sessionStorage, 'lounge_pending_x_auth_intent')).not.toBeNull();

      const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');
      window.history.replaceState({}, '', '/auth/x/callback?code=x_sec_signup&state=s_sec_1');
      const restored = await store.restoreSession();
      expect(restored?.user.uid).toBe('uid_test_001');
      expect(signUpSpy).toHaveBeenCalledTimes(1);
      expect(origGet.call(window.sessionStorage, 'lounge_pending_x_auth_intent')).toBeNull();
    } finally {
      jest.restoreAllMocks();
    }

    // Corrupt localStorage entry falls back cleanly to valid sessionStorage entry
    await store.submitLoginWithX('', async () => undefined);
    window.localStorage.setItem('lounge_pending_x_auth_intent', '{corrupt-json');
    const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
    window.history.replaceState({}, '', '/auth/x/callback?code=x_corrupt_local&state=s_sec_2');
    const restored = await store.restoreSession();
    expect(restored?.user.uid).toBe('uid_test_001');
    expect(loginSpy).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
    expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
  });

  it('succeeds via localStorage when sessionStorage throws SecurityError and falls back to LOGIN when both storages throw', async () => {
    const storageProto = Object.getPrototypeOf(window.localStorage) as Storage;
    const origSet = storageProto.setItem;
    const origGet = storageProto.getItem;
    const origRemove = storageProto.removeItem;
    const securityErr = new DOMException('Blocked', 'SecurityError');

    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === window.sessionStorage) {
        throw securityErr;
      }
      return origSet.call(this, k, v);
    });
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.sessionStorage) {
        throw securityErr;
      }
      return origGet.call(this, k);
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
      if (this === window.sessionStorage) {
        throw securityErr;
      }
      return origRemove.call(this, k);
    });

    try {
      store.setAuthMode('SIGNUP');
      store.updateDisclaimerScroll(100, 100, 100);
      store.setDisclaimerChecked(true);
      store.setNonEeaEligibilityChecked(true);
      await store.submitSignUpWithX('', undefined, async () => undefined);
      expect(origGet.call(window.localStorage, 'lounge_pending_x_auth_intent')).not.toBeNull();

      const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');
      window.history.replaceState({}, '', '/auth/x/callback?code=x_sess_err&state=s_sess_err');
      const restored = await store.restoreSession();
      expect(restored?.user.uid).toBe('uid_test_001');
      expect(signUpSpy).toHaveBeenCalledTimes(1);
      expect(origGet.call(window.localStorage, 'lounge_pending_x_auth_intent')).toBeNull();
    } finally {
      jest.restoreAllMocks();
    }

    // Both storages throw SecurityError -> callback with code+state falls back cleanly to LOGIN
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw securityErr;
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw securityErr;
    });
    try {
      const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
      window.history.replaceState({}, '', '/auth/x/callback?code=x_both_err&state=s_both_err');
      const restored = await store.restoreSession();
      expect(restored?.user.uid).toBe('uid_test_001');
      expect(loginSpy).toHaveBeenCalledWith({ idToken: 'custom-token-id-jwt' });
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('enforces exact 10-minute TTL, future clock-skew, and consent boundary checks, falling back to LOGIN and routing 401 ACCOUNT_NOT_FOUND to SIGNUP', async () => {
    const baseNow = 1_750_000_000_000;
    const validConsent = {
      disclaimerVersion: 1,
      agreedToGeminiTrainingUsage: true,
      agreedToZeroPiiProhibition: true,
      agreedToOneWayMemoryIsolation: true,
      agreedToNonEeaEligibility: true,
      scrolledToBottomAt: '2026-12-31T00:00:00.000Z',
      consentedAt: '2026-12-31T00:00:05.000Z',
    };
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
    const exchangeSpy = jest.spyOn(fakeBff, 'exchangeXOAuth2Code');
    const loginSpy = jest.spyOn(fakeBff, 'loginWithX');
    const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');

    try {
      // 1. Missing pendingIntent -> attempts LOGIN and succeeds for registered account
      window.history.replaceState({}, '', '/auth/x/callback?code=x_no_intent&state=s_no_intent');
      const session = await store.restoreSession();
      expect(exchangeSpy).toHaveBeenCalledWith({ code: 'x_no_intent', state: 's_no_intent' });
      expect(loginSpy).toHaveBeenCalledWith({ idToken: 'custom-token-id-jwt' });
      expect(session?.user.uid).toBe('uid_test_001');

      // 2. Exact TTL boundary (age === 10 * 60 * 1000 ms) -> valid SIGNUP intent is honored
      const exactBoundaryIntent = JSON.stringify({
        mode: 'SIGNUP',
        createdAtMs: baseNow - 10 * 60 * 1000,
        language: 'ja',
        timezone: 'Asia/Tokyo',
        disclaimerConsent: validConsent,
      });
      window.localStorage.setItem('lounge_pending_x_auth_intent', exactBoundaryIntent);
      window.history.replaceState({}, '', '/auth/x/callback?code=x_ttl_ok&state=s_ttl_ok');
      await store.restoreSession();
      expect(signUpSpy).toHaveBeenCalledTimes(1);

      // 3. 1 ms past TTL (age === 10 * 60 * 1000 + 1 ms) -> rejected; falls back to LOGIN, 401 routes to SIGNUP
      const expiredIntent = JSON.stringify({
        mode: 'SIGNUP',
        createdAtMs: baseNow - (10 * 60 * 1000 + 1),
        language: 'ja',
        timezone: 'Asia/Tokyo',
        disclaimerConsent: validConsent,
      });
      window.localStorage.setItem('lounge_pending_x_auth_intent', expiredIntent);
      window.sessionStorage.setItem('lounge_pending_x_auth_intent', expiredIntent);
      loginSpy.mockRejectedValueOnce(new LoungeClientApiError(401, 'Not registered', 'ACCOUNT_NOT_FOUND'));
      window.history.replaceState({}, '', '/auth/x/callback?code=x_expired&state=s_expired');

      await expect(store.restoreSession()).rejects.toMatchObject({
        statusCode: 401,
        code: 'ACCOUNT_NOT_FOUND',
      });
      expect(signUpSpy).toHaveBeenCalledTimes(1);
      expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
      expect(store.authMode()).toBe('SIGNUP');
      expect(store.showAccountNotFoundSignUpBanner()).toBe(true);
      expect(window.localStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();
      expect(window.sessionStorage.getItem('lounge_pending_x_auth_intent')).toBeNull();

      // 4. Far-future timestamp (>60s clock skew) -> rejected, falls back to LOGIN (never executes SIGNUP)
      window.localStorage.setItem(
        'lounge_pending_x_auth_intent',
        JSON.stringify({
          mode: 'SIGNUP',
          createdAtMs: baseNow + 120_000,
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent,
        }),
      );
      window.history.replaceState({}, '', '/auth/x/callback?code=x_future&state=s_future');
      await store.restoreSession();
      expect(signUpSpy).toHaveBeenCalledTimes(1);

      // 5. Tampered consent flag (agreedToZeroPiiProhibition: false) -> rejected at storage boundary, falls back to LOGIN
      window.localStorage.setItem(
        'lounge_pending_x_auth_intent',
        JSON.stringify({
          mode: 'SIGNUP',
          createdAtMs: baseNow,
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: { ...validConsent, agreedToZeroPiiProhibition: false },
        }),
      );
      window.history.replaceState({}, '', '/auth/x/callback?code=x_tampered&state=s_tampered');
      await store.restoreSession();
      expect(signUpSpy).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('allows sign-up without non-EEA checkbox during Phase 2 and sends disclaimerConsent', async () => {
    shell.phase2EeaEnabled.set(true);
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    expect(store.canSubmitSignUp()).toBe(true);

    const signUpSpy = jest.spyOn(fakeBff, 'signUpWithX');
    await store.submitSignUpWithX('phase2-jwt', 'oauth-p2', async () => undefined);
    expect(signUpSpy).toHaveBeenCalledWith(
      expect.objectContaining({ idToken: 'phase2-jwt', xOAuthCode: 'oauth-p2' }),
    );
  });

  it('disables sign-up when dailySignupCapReached or signupsPaused is true while preserving re-consent', async () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    expect(store.canSubmitSignUp()).toBe(true);
    expect(store.canSubmitReconsent()).toBe(true);

    shell.dailySignupCapReached.set(true);
    expect(store.canSubmitSignUp()).toBe(false);
    expect(store.canSubmitReconsent()).toBe(true);

    await store.submitSignUpWithX('capped-jwt', undefined, async () => undefined);
    expect(shell.errorMessage()).toBe(shell.t('errorDailySignupCapReached'));

    shell.dismissError();
    shell.dailySignupCapReached.set(false);
    shell.signupsPaused.set(true);
    expect(store.canSubmitSignUp()).toBe(false);
    expect(store.canSubmitReconsent()).toBe(true);

    await store.submitSignUpWithX('paused-jwt', undefined, async () => undefined);
    expect(shell.errorMessage()).toBe(shell.t('errorDailySignupCapReached'));
  });

  it('handles explicit 429 DAILY_SIGNUP_CAP_REACHED by signing out Firebase, marking cap reached, and refreshing runtime config', async () => {
    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    const loadConfigSpy = jest.spyOn(shell, 'loadRuntimeConfig').mockResolvedValue(undefined);
    jest
      .spyOn(fakeBff, 'signUpWithX')
      .mockRejectedValueOnce(
        new LoungeClientApiError(429, 'Daily cap reached', 'DAILY_SIGNUP_CAP_REACHED'),
      );

    await store.submitSignUpWithX('explicit-jwt', undefined, async () => undefined);

    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
    expect(shell.dailySignupCapReached()).toBe(true);
    expect(loadConfigSpy).toHaveBeenCalledTimes(1);
    expect(shell.errorMessage()).toBe(shell.t('errorDailySignupCapReached'));
  });

  it('handles OAuth2 callback 429 DAILY_SIGNUP_CAP_REACHED during signUpWithX', async () => {
    const loadConfigSpy = jest.spyOn(shell, 'loadRuntimeConfig').mockResolvedValue(undefined);

    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('', undefined, async () => undefined);

    jest
      .spyOn(fakeBff, 'signUpWithX')
      .mockRejectedValueOnce(
        new LoungeClientApiError(429, 'Daily cap reached', 'DAILY_SIGNUP_CAP_REACHED'),
      );
    window.history.replaceState({}, '', '/auth/x/callback?code=x_cap_signup&state=s1');
    await expect(store.restoreSession()).rejects.toMatchObject({
      statusCode: 429,
      code: 'DAILY_SIGNUP_CAP_REACHED',
    });
    expect(authServiceStub.signOutFirebase).toHaveBeenCalledTimes(1);
    expect(store.authMode()).toBe('SIGNUP');
    expect(shell.dailySignupCapReached()).toBe(true);
    expect(loadConfigSpy).toHaveBeenCalledTimes(1);
  });

  it('handles OAuth2 callback 429 DAILY_SIGNUP_CAP_REACHED during exchangeXOAuth2Code', async () => {
    const loadConfigSpy = jest.spyOn(shell, 'loadRuntimeConfig').mockResolvedValue(undefined);

    store.setAuthMode('SIGNUP');
    store.updateDisclaimerScroll(100, 100, 100);
    store.setDisclaimerChecked(true);
    store.setNonEeaEligibilityChecked(true);
    await store.submitSignUpWithX('', undefined, async () => undefined);

    jest
      .spyOn(fakeBff, 'exchangeXOAuth2Code')
      .mockRejectedValueOnce(
        new LoungeClientApiError(429, 'Daily cap reached', 'DAILY_SIGNUP_CAP_REACHED'),
      );
    window.history.replaceState({}, '', '/auth/x/callback?code=x_cap_exchange&state=s1');
    await expect(store.restoreSession()).rejects.toMatchObject({
      statusCode: 429,
      code: 'DAILY_SIGNUP_CAP_REACHED',
    });
    expect(store.authMode()).toBe('SIGNUP');
    expect(shell.dailySignupCapReached()).toBe(true);
    expect(loadConfigSpy).toHaveBeenCalledTimes(1);
  });
});
