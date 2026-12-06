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
    uid: 'x_2068292355',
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
  signInWithCustomToken: (auth: unknown, token: string) => {
    void auth;
    void token;
    return mockSignInWithCustomToken();
  },
  signOut: (auth: unknown) => {
    void auth;
    return mockSignOut();
  },
}));

import { LoungeAuthService } from './lounge-auth.service';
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

  it('handles uninitialized tokens safely and fails closed before /config', async () => {
    const svc = new LoungeAuthService();
    await expect(svc.waitForInit()).resolves.toBeUndefined();
    expect(await svc.getToken(false)).toBeNull();
    expect(svc.isXOAuth2Configured()).toBe(false);
    await expect(svc.signOutFirebase()).resolves.toBeUndefined();
  });

  it('connects Firebase Auth Emulator and captures ?emuXUser= strictly on loopback dev origins', async () => {
    window.history.replaceState({}, '', '/?emuXUser=emu_user_42');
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
    expect(window.sessionStorage.getItem('lounge_emu_x_user')).toBe('emu_user_42');

    // Reads cached sessionStorage ID when query parameter disappears
    window.history.replaceState({}, '', '/');
    expect(svc.resolveEmulatorXUserId()).toBe('emu_user_42');

    // Invalid query falls back after clearing storage
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/?emuXUser=invalid!@');
    expect(svc.resolveEmulatorXUserId()).toBe('1000000099');
  });

  it('reuses existing named Firebase app, never connects emulator in production, and enforces getToken timeout guard', async () => {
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
    expect(svc.isXOAuth2Configured()).toBe(false);
    await expect(svc.signOutFirebase()).resolves.toBeUndefined();

    await svc.waitForInit();
    expect(mockGetApp).toHaveBeenCalledWith('private-lounge');
    expect(mockConnectAuthEmulator).not.toHaveBeenCalled();

    mockAuthInstance.currentUser = {
      uid: 'uid_cached',
      stsTokenManager: { accessToken: 'stale-internal-token' },
      getIdToken: jest.fn(async (force?: boolean) => (force ? 'forced-fresh-token' : 'fresh-sdk-token')),
    };
    svc.currentUserSignal.set(mockAuthInstance.currentUser as never);

    expect(await svc.getToken(false)).toBe('fresh-sdk-token');
    expect(mockAuthInstance.currentUser.getIdToken).toHaveBeenCalledWith(false);
    expect(await svc.getToken(true)).toBe('forced-fresh-token');
    expect(mockAuthInstance.currentUser.getIdToken).toHaveBeenCalledWith(true);

    mockAuthInstance.currentUser.getIdToken.mockRejectedValueOnce(new Error('network error'));
    expect(await svc.getToken(true)).toBeNull();

    jest.useFakeTimers();
    try {
      mockAuthInstance.currentUser.getIdToken.mockImplementationOnce(
        () => new Promise<string>(() => undefined),
      );
      const tokenTimeoutPromise = svc.getToken(false);
      jest.advanceTimersByTime(3000);
      expect(await tokenTimeoutPromise).toBeNull();
    } finally {
      jest.useRealTimers();
    }

    await svc.signOutFirebase();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(svc.currentUserSignal()).toBeNull();
  });

  it('detects persisted Firebase session hints without loading Firebase SDK', async () => {
    const svc = new LoungeAuthService();
    const origIndexedDb = window.indexedDB;

    try {
      // Explicit signed-out hint skips Firebase SDK init when no Firebase keys or DB exist
      window.localStorage.setItem('lounge_has_firebase_session', '0');
      expect(await svc.hasPersistedSessionHint()).toBe(false);

      // Existing Firebase localStorage key overrides signed-out hint conservatively
      window.localStorage.setItem('firebase:authUser:demo:[DEFAULT]', '{"uid":"u1"}');
      expect(await svc.hasPersistedSessionHint()).toBe(true);
      window.localStorage.clear();

      // Explicit signed-in hint returns true immediately
      window.localStorage.setItem('lounge_has_firebase_session', '1');
      expect(await svc.hasPersistedSessionHint()).toBe(true);
      window.localStorage.clear();

      // Inspects indexedDB.databases() when available for pre-upgrade returning visitors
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

      // prefetchSdk safely no-ops before configuration and warms module once configured
      svc.prefetchSdk();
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
    } finally {
      Object.defineProperty(window, 'indexedDB', {
        value: origIndexedDb,
        configurable: true,
      });
    }
  });

  it('unifies OAuth 2.0 PKCE across loopback emulator and production, ignoring emulator overrides on non-loopback origins', async () => {
    const { webcrypto } = await import('node:crypto');
    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    const loopbackSpy = jest.spyOn(trustedOriginUtils, 'isLocalLoopbackWindowOrigin');
    try {
      const svc = new LoungeAuthService();
      await expect(svc.prepareXOAuth2AuthorizeRequest()).rejects.toThrow(
        /X OAuth 2\.0 client ID is missing/i,
      );

      // 1. Loopback Auth Emulator routes PKCE authorize URL to same-origin local emulator endpoint
      window.history.replaceState({}, '', '/?emuXUser=emu_user_99');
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
      expect(svc.isXOAuth2Configured()).toBe(true);
      const emuPrepared = await svc.prepareXOAuth2AuthorizeRequest();
      const parsedEmuUrl = new URL(emuPrepared.authorizeUrl);
      expect(parsedEmuUrl.origin).toBe(window.location.origin);
      expect(parsedEmuUrl.pathname).toBe('/api/v1/lounge/auth/x/emulator-authorize');
      expect(parsedEmuUrl.searchParams.get('emu_x_user')).toBe('emu_user_99');
      expect(parsedEmuUrl.searchParams.get('code_challenge_method')).toBe('S256');

      // 2. Non-loopback origin forces production mode and ignores emulator endpoint/flags
      loopbackSpy.mockReturnValue(false);
      svc.configure({
        production: false,
        useEmulators: true,
        xOAuth2ClientId: 'client_id_live',
        xOAuth2AuthorizeEndpoint: `${window.location.origin}/api/v1/lounge/auth/x/emulator-authorize`,
        firebase: {
          apiKey: 'live-key',
          authDomain: 'demo-project.firebaseapp.com',
          projectId: 'demo-project',
          appId: '1:123:web:live',
        },
      });
      expect(svc.isXOAuth2Configured()).toBe(true);

      const livePrepared = await svc.prepareXOAuth2AuthorizeRequest();
      expect(livePrepared.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(livePrepared.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(livePrepared.redirectUri).toBe(`${window.location.origin}/auth/x/callback`);
      const parsedLiveUrl = new URL(livePrepared.authorizeUrl);
      expect(parsedLiveUrl.origin).toBe('https://x.com');
      expect(parsedLiveUrl.pathname).toBe('/i/oauth2/authorize');
      expect(parsedLiveUrl.searchParams.get('client_id')).toBe('client_id_live');
      expect(parsedLiveUrl.searchParams.get('scope')).toBe('users.read tweet.read');
      expect(parsedLiveUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsedLiveUrl.searchParams.get('emu_x_user')).toBeNull();
      expect(parsedLiveUrl.searchParams.get('state')).toBe(livePrepared.state);

      const cred = await svc.signInWithCustomToken('minted-custom-token');
      expect(cred).toEqual({
        idToken: 'custom-id-token',
        uid: 'x_2068292355',
      });
      expect(mockSignInWithCustomToken).toHaveBeenCalledTimes(1);
      expect(mockConnectAuthEmulator).not.toHaveBeenCalled();
      expect(window.localStorage.getItem('lounge_has_firebase_session')).toBe('1');
    } finally {
      loopbackSpy.mockRestore();
      Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true });
    }
  });
});
