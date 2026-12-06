import { Injectable, signal } from '@angular/core';
import type { LoungeFirebaseWebConfig, LoungeRuntimeConfigDto } from '@rebecca/types';
import type { FirebaseApp } from 'firebase/app';
import type { Auth, Unsubscribe, User } from 'firebase/auth';
import { isLocalLoopbackWindowOrigin, isSameTrustedOrigin } from '../utils/trusted-origin.utils';

interface FirebaseSdkModules {
  readonly appMod: typeof import('firebase/app');
  readonly authMod: typeof import('firebase/auth');
}

const LOUNGE_FIREBASE_APP_NAME = 'private-lounge';
const EMU_X_USER_STORAGE_KEY = 'lounge_emu_x_user';
const HAS_FIREBASE_SESSION_HINT_KEY = 'lounge_has_firebase_session';
const FIREBASE_INDEXED_DB_NAME = 'firebaseLocalStorageDb';
const DEFAULT_EMU_X_USER = '1000000099';
const SAFE_EMU_X_USER_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;

const X_OAUTH2_AUTHORIZE_ENDPOINT = 'https://x.com/i/oauth2/authorize';
const X_OAUTH2_CALLBACK_PATH = '/auth/x/callback';
const X_OAUTH2_SCOPES = 'users.read tweet.read';

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** Validates that an emulator X user identifier matches the safe synthetic allowlist pattern. */
export function isSafeEmulatorXUserId(value: string): boolean {
  return SAFE_EMU_X_USER_PATTERN.test(value);
}

/**
 * Credential bundle returned after interactive X (`twitter.com`) authentication.
 */
export interface LoungeXAuthCredentialResult {
  readonly idToken: string;
  readonly xOAuthCode?: string;
  readonly uid: string;
}

/**
 * Prepared X OAuth 2.0 PKCE authorization redirect parameters and opaque CSRF state.
 */
export interface LoungeXOAuth2AuthorizeRequest {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly authorizeUrl: string;
}

/**
 * Modular Firebase Web Auth adapter scoped cleanly to a named Firebase App instance so
 * Private Lounge sessions never collide with other Firebase apps in shared environments.
 * Dynamically imports `firebase/app` and `firebase/auth` out of the initial bootstrap bundle.
 */
@Injectable({ providedIn: 'root' })
export class LoungeAuthService {
  private firebaseConfig: LoungeFirebaseWebConfig | null = null;
  private xOAuth2ClientId: string | null = null;
  private xOAuth2AuthorizeEndpoint: string | null = null;
  private useEmulators = false;
  private isProduction = true;

  private sdk: FirebaseSdkModules | null = null;
  private sdkLoadPromise: Promise<FirebaseSdkModules> | null = null;
  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private emulatorConnected = false;
  private authReadyPromise: Promise<void> | null = null;
  private authUnsubscribe: Unsubscribe | null = null;

  /** Reactive signal reflecting the currently signed-in Firebase User. */
  public readonly currentUserSignal = signal<User | null>(null);

  /** Returns `true` once Firebase Web configuration has been applied from `/api/v1/lounge/config`. */
  public isConfigured(): boolean {
    return this.firebaseConfig !== null;
  }

  private isLocalEmulatorAllowed(): boolean {
    return !this.isProduction && this.useEmulators && isLocalLoopbackWindowOrigin();
  }

  /**
   * Returns `true` when X OAuth 2.0 PKCE authentication is configured.
   */
  public isXOAuth2Configured(): boolean {
    return this.xOAuth2ClientId !== null;
  }

  /** Applies runtime Firebase configuration resolved from `/api/v1/lounge/config`. */
  public configure(
    config: Pick<
      LoungeRuntimeConfigDto,
      'firebase' | 'useEmulators' | 'production' | 'xOAuth2ClientId' | 'xOAuth2AuthorizeEndpoint'
    >,
  ): void {
    this.isProduction = config.production !== false || !isLocalLoopbackWindowOrigin();
    this.useEmulators = config.useEmulators === true && !this.isProduction;
    const trimmedClientId = config.xOAuth2ClientId?.trim();
    this.xOAuth2ClientId = trimmedClientId && trimmedClientId.length > 0 ? trimmedClientId : null;
    const rawEmulatorEndpoint = config.xOAuth2AuthorizeEndpoint?.trim();
    this.xOAuth2AuthorizeEndpoint =
      this.isLocalEmulatorAllowed() &&
      rawEmulatorEndpoint &&
      typeof window !== 'undefined' &&
      isSameTrustedOrigin(rawEmulatorEndpoint, window.location.origin)
        ? rawEmulatorEndpoint
        : null;
    if (this.isLocalEmulatorAllowed()) {
      this.resolveEmulatorXUserId();
    }
    if (config.firebase) {
      this.firebaseConfig = { ...config.firebase };
    }
  }

  /**
   * Returns `true` when browser persistence suggests a returning Firebase Auth session might
   * exist (`localStorage` hint, Firebase auth storage keys, or IndexedDB `firebaseLocalStorageDb`).
   * Lets first-time visitors bypass eager Firebase Auth SDK initialization while remaining
   * conservative when browser APIs cannot confirm absence cleanly.
   */
  public async hasPersistedSessionHint(): Promise<boolean> {
    if (typeof window === 'undefined') {
      return true;
    }
    try {
      const storage = window.localStorage;
      if (storage) {
        const explicitHint = storage.getItem(HAS_FIREBASE_SESSION_HINT_KEY);
        if (explicitHint === '1') {
          return true;
        }
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (key && key.startsWith('firebase:authUser:')) {
            return true;
          }
        }
        if (explicitHint === '0') {
          return false;
        }
      }
      if (
        typeof window.indexedDB !== 'undefined' &&
        typeof window.indexedDB.databases === 'function'
      ) {
        const dbs = await window.indexedDB.databases();
        return dbs.some((db) => db.name === FIREBASE_INDEXED_DB_NAME);
      }
    } catch {
      return true;
    }
    return true;
  }

  /** Warms both the lazy Firebase SDK chunk and Auth instance during idle or auth interaction. */
  public prefetchSdk(): void {
    if (!this.firebaseConfig || this.auth || this.sdkLoadPromise) {
      return;
    }
    void this.tryEnsureAuth().catch(() => undefined);
  }

  /**
   * Builds cryptographic OAuth 2.0 PKCE parameters (`state`, RFC 7636 `codeVerifier`, SHA-256
   * `codeChallenge`) and returns the X read-only authorization URL (`users.read tweet.read`).
   *
   * @throws Error When X OAuth 2.0 client ID or browser Web Crypto API is unavailable.
   */
  public async prepareXOAuth2AuthorizeRequest(): Promise<LoungeXOAuth2AuthorizeRequest> {
    if (!this.xOAuth2ClientId) {
      throw new Error('X OAuth 2.0 client ID is missing from /api/v1/lounge/config');
    }
    if (typeof window === 'undefined' || !globalThis.crypto?.subtle) {
      throw new Error('Browser Web Crypto API is unavailable for X OAuth 2.0 PKCE');
    }
    const stateBytes = new Uint8Array(32);
    const verifierBytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(stateBytes);
    globalThis.crypto.getRandomValues(verifierBytes);

    const state = encodeBase64Url(stateBytes);
    const codeVerifier = encodeBase64Url(verifierBytes);
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(codeVerifier),
    );
    const codeChallenge = encodeBase64Url(new Uint8Array(digest));
    const redirectUri = `${window.location.origin}${X_OAUTH2_CALLBACK_PATH}`;

    const authorizeEndpoint =
      this.isLocalEmulatorAllowed() && this.xOAuth2AuthorizeEndpoint
        ? this.xOAuth2AuthorizeEndpoint
        : X_OAUTH2_AUTHORIZE_ENDPOINT;
    const url = new URL(authorizeEndpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.xOAuth2ClientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', X_OAUTH2_SCOPES);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (this.isLocalEmulatorAllowed() && authorizeEndpoint !== X_OAUTH2_AUTHORIZE_ENDPOINT) {
      url.searchParams.set('emu_x_user', this.resolveEmulatorXUserId());
    }

    return {
      state,
      codeVerifier,
      redirectUri,
      authorizeUrl: url.toString(),
    };
  }

  /** Navigates top-level window to an OAuth 2.0 authorization endpoint (overridable in unit tests). */
  public navigateToAuthorizeUrl(authorizeUrl: string): void {
    if (typeof window !== 'undefined' && window.location) {
      window.location.assign(authorizeUrl);
    }
  }

  /**
   * Signs into the scoped Firebase Auth client using a backend-minted Custom Token from X OAuth 2.0.
   *
   * @throws Error When Firebase Web configuration is unavailable or custom-token sign-in fails.
   */
  public async signInWithCustomToken(customToken: string): Promise<LoungeXAuthCredentialResult> {
    const { auth, authMod } = await this.ensureAuthOrThrow();
    const result = await authMod.signInWithCustomToken(auth, customToken);
    const idToken = await result.user.getIdToken(true);
    this.currentUserSignal.set(result.user);
    this.writeSessionHint('1');
    return {
      idToken,
      uid: result.user.uid,
    };
  }

  /**
   * Resolves deterministic emulator X ID from `?emuXUser=` query string or `sessionStorage`
   * strictly on local loopback Auth Emulator origins outside production.
   */
  public resolveEmulatorXUserId(): string {
    if (this.isLocalEmulatorAllowed() && typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const queryVal = params.get('emuXUser')?.trim();
        if (queryVal && SAFE_EMU_X_USER_PATTERN.test(queryVal)) {
          window.sessionStorage?.setItem(EMU_X_USER_STORAGE_KEY, queryVal);
          return queryVal;
        }
        const storedVal = window.sessionStorage?.getItem(EMU_X_USER_STORAGE_KEY)?.trim();
        if (storedVal && SAFE_EMU_X_USER_PATTERN.test(storedVal)) {
          return storedVal;
        }
      } catch {
        // Fallback to synthetic local ID when storage is restricted.
      }
    }
    return DEFAULT_EMU_X_USER;
  }

  /** Waits for Firebase Auth persistence initialization to settle. */
  public async waitForInit(): Promise<void> {
    const loaded = await this.tryEnsureAuth();
    if (!loaded) {
      return;
    }
    if (this.authReadyPromise) {
      await this.authReadyPromise;
    }
    const current = loaded.auth.currentUser ?? null;
    if (this.currentUserSignal() !== current) {
      this.currentUserSignal.set(current);
    }
  }

  /**
   * Returns the current user's Firebase ID token asynchronously via `user.getIdToken()`,
   * ensuring automatic SDK token refresh when cached tokens expire and clearing timeout timers.
   */
  public async getToken(forceRefresh = false): Promise<string | null> {
    const user = this.currentUserSignal() ?? this.auth?.currentUser ?? null;
    if (!user) {
      return null;
    }
    let timerId: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new Error('Firebase getIdToken timed out')), 3000);
      });
      return await Promise.race([user.getIdToken(forceRefresh), timeoutPromise]);
    } catch {
      return null;
    } finally {
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  }

  /** Signs out of the scoped Firebase Auth client safely if initialized. */
  public async signOutFirebase(): Promise<void> {
    this.writeSessionHint('0');
    if (!this.auth || !this.sdk) {
      this.currentUserSignal.set(null);
      return;
    }
    await this.sdk.authMod.signOut(this.auth);
    this.currentUserSignal.set(null);
  }

  private loadFirebaseSdk(): Promise<FirebaseSdkModules> {
    if (this.sdk) {
      return Promise.resolve(this.sdk);
    }
    if (!this.sdkLoadPromise) {
      this.sdkLoadPromise = Promise.all([import('firebase/app'), import('firebase/auth')])
        .then(([appMod, authMod]) => {
          const loaded = { appMod, authMod };
          this.sdk = loaded;
          return loaded;
        })
        .catch((err: unknown) => {
          this.sdkLoadPromise = null;
          throw err;
        });
    }
    return this.sdkLoadPromise;
  }

  private async tryEnsureAuth(): Promise<{
    readonly auth: Auth;
    readonly authMod: typeof import('firebase/auth');
  } | null> {
    if (!this.firebaseConfig) {
      return null;
    }
    if (this.auth && this.sdk) {
      return { auth: this.auth, authMod: this.sdk.authMod };
    }
    const { appMod, authMod } = await this.loadFirebaseSdk();
    if (this.auth) {
      return { auth: this.auth, authMod };
    }
    const existingApp = appMod
      .getApps()
      .find((candidate) => candidate.name === LOUNGE_FIREBASE_APP_NAME);
    this.app = existingApp
      ? appMod.getApp(LOUNGE_FIREBASE_APP_NAME)
      : appMod.initializeApp(this.firebaseConfig, LOUNGE_FIREBASE_APP_NAME);
    const auth = authMod.getAuth(this.app);
    if (this.firebaseConfig.tenantId) {
      auth.tenantId = this.firebaseConfig.tenantId;
    }
    if (this.isLocalEmulatorAllowed() && !this.emulatorConnected) {
      authMod.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      this.emulatorConnected = true;
    }
    this.authUnsubscribe?.();
    this.authUnsubscribe = authMod.onAuthStateChanged(auth, (user) => {
      this.currentUserSignal.set(user);
      if (user) {
        this.writeSessionHint('1');
      }
    });
    this.authReadyPromise =
      typeof auth.authStateReady === 'function' ? auth.authStateReady() : Promise.resolve();
    this.auth = auth;
    return { auth, authMod };
  }

  private async ensureAuthOrThrow(): Promise<{
    readonly auth: Auth;
    readonly authMod: typeof import('firebase/auth');
  }> {
    const loaded = await this.tryEnsureAuth();
    if (!loaded) {
      throw new Error('Firebase Web configuration is missing from /api/v1/lounge/config');
    }
    return loaded;
  }

  private writeSessionHint(value: '0' | '1'): void {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage?.setItem(HAS_FIREBASE_SESSION_HINT_KEY, value);
    } catch {
      // Ignore storage-restricted sandboxes safely.
    }
  }
}
