const mockInitializeApp = jest.fn((_cfg?: unknown, name?: string) => ({ name: name ?? '[DEFAULT]' }));
const mockGetApps = jest.fn(() => [] as { name: string }[]);
const mockGetApp = jest.fn((name?: string) => ({ name: name ?? '[DEFAULT]' }));

const mockAuthInstance: {
  currentUser: {
    uid: string;
    accessToken?: string;
    stsTokenManager?: { accessToken?: string };
    getIdToken: jest.Mock<Promise<string>, [boolean?]>;
  } | null;
  tenantId: string | null;
  authStateReady?: jest.Mock<Promise<void>, []>;
} = {
  currentUser: null,
  tenantId: null,
  authStateReady: jest.fn(async () => undefined),
};

const mockGetAuth = jest.fn(() => mockAuthInstance);
const mockConnectAuthEmulator = jest.fn();
const mockOnAuthStateChanged = jest.fn(
  (_auth: unknown, cb: (user: typeof mockAuthInstance.currentUser) => void) => {
    cb(mockAuthInstance.currentUser);
    return jest.fn();
  },
);
const mockSignInWithCustomToken = jest.fn(async () => ({
  user: {
    uid: 'x_1000000001',
    accessToken: 'custom-id-token',
    getIdToken: jest.fn(async () => 'custom-id-token'),
  },
}));
const mockSignOut = jest.fn(async () => {
  mockAuthInstance.currentUser = null;
});

jest.mock('firebase/app', () => ({
  initializeApp: (cfg: unknown, name?: string) => mockInitializeApp(cfg, name),
  getApps: () => mockGetApps(),
  getApp: (name?: string) => mockGetApp(name),
}));

jest.mock('firebase/auth', () => ({
  connectAuthEmulator: (auth: unknown, url: string, opts: unknown) =>
    mockConnectAuthEmulator(auth, url, opts),
  getAuth: () => mockGetAuth(),
  onAuthStateChanged: (auth: unknown, cb: (user: typeof mockAuthInstance.currentUser) => void) =>
    mockOnAuthStateChanged(auth, cb),
  signInWithCustomToken: (_auth: unknown, _token: string) => mockSignInWithCustomToken(),
  signOut: () => mockSignOut(),
}));

import { LoungeAuthService, resolveDefaultAuthMode } from './lounge-auth.service';
import * as trustedOriginUtils from '../utils/trusted-origin.utils';

describe('LoungeAuthService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
    mockGetApps.mockReturnValue([]);
    mockAuthInstance.currentUser = null;
    mockAuthInstance.tenantId = null;
    mockAuthInstance.authStateReady = jest.fn(async () => undefined);
  });

  it('fails closed before /config initializes Firebase', async () => {
    const svc = new LoungeAuthService();
    await expect(svc.waitForInit()).resolves.toBeUndefined();
    expect(await svc.getToken(false)).toBeNull();
    expect(svc.isXOAuth2Configured()).toBe(false);
    await expect(svc.signOutFirebase()).resolves.toBeUndefined();
  });

  it('connects Firebase Auth Emulator and applies tenantId on loopback dev origins', async () => {
    const svc = new LoungeAuthService();
    svc.configure({
      production: false,
      useEmulators: true,
      xOAuth2ClientId: 'local-emulator-x-oauth2-client',
      xOAuth2AuthorizeEndpoint: `${window.location.origin}/api/v1/lounge/auth/x/emulator-authorize`,
      firebase: {
        apiKey: 'demo-key',
        authDomain: 'localhost',
        projectId: 'demo-project',
        appId: '1:123:web:abc',
        tenantId: 'tenant-1',
      },
    });

    await svc.waitForInit();
    expect(mockInitializeApp).toHaveBeenCalledWith(expect.any(Object), 'private-lounge');
    expect(mockConnectAuthEmulator).toHaveBeenCalledWith(
      mockAuthInstance,
      'http://127.0.0.1:9099',
      { disableWarnings: true },
    );
    expect(mockAuthInstance.tenantId).toBe('tenant-1');
    expect(svc.isXOAuth2Configured()).toBe(true);
  });

  it('captures, caches, and validates ?emuXUser= strictly against safe identifier patterns', () => {
    window.history.replaceState({}, '', '/?emuXUser=emu_user_42');
    const svc = new LoungeAuthService();
    svc.configure({
      production: false,
      useEmulators: true,
      firebase: {
        apiKey: 'demo-key',
        authDomain: 'localhost',
        projectId: 'demo-project',
        appId: '1:123:web:abc',
      },
    });
    expect(window.sessionStorage.getItem('lounge_emu_x_user')).toBe('emu_user_42');

    window.history.replaceState({}, '', '/');
    expect(svc.resolveEmulatorXUserId()).toBe('emu_user_42');

    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/?emuXUser=invalid!@');
    expect(svc.resolveEmulatorXUserId()).toBe('1000000099');
  });

  it('reuses existing named Firebase app and skips emulator connection in production', async () => {
    mockGetApps.mockReturnValue([{ name: 'private-lounge' }]);
    const svc = new LoungeAuthService();
    svc.configure({
      production: true,
      useEmulators: true,
      firebase: {
        apiKey: 'live-key',
        authDomain: 'auth.example.com',
        projectId: 'live-project',
        appId: '1:999:web:xyz',
      },
    });

    await svc.waitForInit();
    expect(mockGetApp).toHaveBeenCalledWith('private-lounge');
    expect(mockConnectAuthEmulator).not.toHaveBeenCalled();
    expect(svc.isXOAuth2Configured()).toBe(false);
  });

  it('returns fresh SDK tokens and recovers cleanly as null on errors or timeouts', async () => {
    const svc = new LoungeAuthService();
    svc.configure({
      production: true,
      firebase: {
        apiKey: 'live-key',
        authDomain: 'auth.example.com',
        projectId: 'live-project',
        appId: '1:999:web:xyz',
      },
    });
    await svc.waitForInit();

    const getIdTokenSpy = jest.fn(async (force?: boolean) =>
      force ? 'forced-fresh-token' : 'fresh-sdk-token',
    );
    mockAuthInstance.currentUser = {
      uid: 'uid_cached',
      getIdToken: getIdTokenSpy,
    };
    mockSignInWithCustomToken.mockResolvedValueOnce({
      user: {
        uid: 'uid_cached',
        accessToken: 'fresh-sdk-token',
        getIdToken: getIdTokenSpy,
      },
    });
    await svc.signInWithCustomToken('seed-token');
    expect(svc.currentUserSignal()?.uid).toBe('uid_cached');

    expect(await svc.getToken(false)).toBe('fresh-sdk-token');
    expect(await svc.getToken(true)).toBe('forced-fresh-token');

    getIdTokenSpy.mockRejectedValueOnce(new Error('network error'));
    expect(await svc.getToken(true)).toBeNull();

    jest.useFakeTimers();
    try {
      getIdTokenSpy.mockImplementationOnce(() => new Promise<string>(() => undefined));
      const pending = svc.getToken(false);
      jest.advanceTimersByTime(3000);
      expect(await pending).toBeNull();
    } finally {
      jest.useRealTimers();
    }

    await svc.signOutFirebase();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(svc.currentUserSignal()).toBeNull();
  });

  it('detects persisted Firebase session hints from localStorage and indexedDB', async () => {
    const svc = new LoungeAuthService();
    const origIndexedDb = window.indexedDB;
    try {
      window.localStorage.setItem('lounge_has_firebase_session', '0');
      expect(await svc.hasPersistedSessionHint()).toBe(false);

      window.localStorage.setItem('firebase:authUser:demo:[DEFAULT]', '{"uid":"u1"}');
      expect(await svc.hasPersistedSessionHint()).toBe(true);
      window.localStorage.clear();

      window.localStorage.setItem('lounge_has_firebase_session', '1');
      expect(await svc.hasPersistedSessionHint()).toBe(true);
      window.localStorage.clear();

      Object.defineProperty(window, 'indexedDB', {
        value: { databases: jest.fn(async () => [{ name: 'otherDb' }]) },
        configurable: true,
      });
      expect(await svc.hasPersistedSessionHint()).toBe(false);

      Object.defineProperty(window, 'indexedDB', {
        value: { databases: jest.fn(async () => [{ name: 'firebaseLocalStorageDb' }]) },
        configurable: true,
      });
      expect(await svc.hasPersistedSessionHint()).toBe(true);
    } finally {
      Object.defineProperty(window, 'indexedDB', { value: origIndexedDb, configurable: true });
    }
  });

  it('prefetches SDK lazily only after configuration', async () => {
    const svc = new LoungeAuthService();
    svc.prefetchSdk();
    expect(mockInitializeApp).not.toHaveBeenCalled();

    svc.configure({
      production: true,
      useEmulators: false,
      firebase: {
        apiKey: 'live-key',
        authDomain: 'lounge.example.com',
        projectId: 'lounge-prod',
        appId: '1:2:web:live',
      },
    });
    svc.prefetchSdk();
    await Promise.resolve();
    await svc.waitForInit();
    expect(mockInitializeApp).toHaveBeenCalledTimes(1);
  });

  it('includes emuXUser only on loopback emulator origins and rejects untrusted authorize URLs', () => {
    window.history.replaceState({}, '', '/?emuXUser=emu_user_99');
    const svc = new LoungeAuthService();
    svc.configure({
      production: false,
      useEmulators: true,
      xOAuth2ClientId: 'local-emulator-x-oauth2-client',
      xOAuth2AuthorizeEndpoint: `${window.location.origin}/api/v1/lounge/auth/x/emulator-authorize`,
      firebase: {
        apiKey: 'demo-key',
        authDomain: 'localhost',
        projectId: 'demo-project',
        appId: '1:123:web:abc',
      },
    });

    expect(svc.buildXOAuth2AuthorizePayload()).toEqual({
      redirectUri: `${window.location.origin}/auth/x/callback`,
      emuXUser: 'emu_user_99',
    });
    expect(() => svc.navigateToAuthorizeUrl('https://evil.example.net/i/oauth2/authorize')).toThrow(
      /untrusted OAuth 2\.0 authorization origin/i,
    );
    expect(() => svc.navigateToAuthorizeUrl('not-a-valid-url')).toThrow(
      /Invalid OAuth 2\.0 authorize URL/i,
    );
  });

  it('omits emuXUser, blocks emulator redirect URLs on non-loopback origins, and signs in with custom token', async () => {
    const loopbackSpy = jest.spyOn(trustedOriginUtils, 'isLocalLoopbackWindowOrigin').mockReturnValue(false);
    try {
      const svc = new LoungeAuthService();
      svc.configure({
        production: false,
        useEmulators: true,
        xOAuth2ClientId: 'client_id_live',
        xOAuth2AuthorizeEndpoint: `${window.location.origin}/api/v1/lounge/auth/x/emulator-authorize`,
        firebase: {
          apiKey: 'live-key',
          authDomain: 'auth.example.com',
          projectId: 'demo-project',
          appId: '1:123:web:live',
        },
      });

      expect(svc.buildXOAuth2AuthorizePayload()).toEqual({
        redirectUri: `${window.location.origin}/auth/x/callback`,
      });
      expect(() =>
        svc.navigateToAuthorizeUrl(`${window.location.origin}/api/v1/lounge/auth/x/emulator-authorize`),
      ).toThrow(/untrusted OAuth 2\.0 authorization origin/i);

      const cred = await svc.signInWithCustomToken('minted-custom-token');
      expect(cred).toEqual({ idToken: 'custom-id-token', uid: 'x_1000000001' });
      expect(mockConnectAuthEmulator).not.toHaveBeenCalled();
      expect(window.localStorage.getItem('lounge_has_firebase_session')).toBe('1');
    } finally {
      loopbackSpy.mockRestore();
    }
  });

  it('resolves default authMode as SIGNUP for first-visit/throwing localStorage and LOGIN for returning browsers', () => {
    const svc = new LoungeAuthService();
    window.localStorage.clear();
    expect(resolveDefaultAuthMode()).toBe('SIGNUP');
    expect(svc.getDefaultAuthMode()).toBe('SIGNUP');

    window.localStorage.setItem('lounge_has_firebase_session', '1');
    expect(resolveDefaultAuthMode()).toBe('LOGIN');

    window.localStorage.setItem('lounge_has_firebase_session', '0');
    expect(resolveDefaultAuthMode()).toBe('LOGIN');

    const getItemSpy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    try {
      expect(resolveDefaultAuthMode()).toBe('SIGNUP');
    } finally {
      getItemSpy.mockRestore();
    }
  });
});
