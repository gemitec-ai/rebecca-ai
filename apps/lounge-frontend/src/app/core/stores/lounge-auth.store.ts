import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  LoungeAuthSessionDto,
  LoungeLanguage,
  LoungeUser,
  LoungeUserDisclaimerConsent,
} from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LOUNGE_LANGUAGE_OPTIONS } from '../i18n/lounge-locale.utils';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeAuthPort } from '../ports/lounge-auth.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  assertValidReconsentSubmission,
  assertValidSignUpConsent,
} from '../validators/lounge-business.validator';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeShellStore, type LoungeActiveView } from './lounge-shell.store';

/** Authentication tab modes on the X-linked entrance view. */
export type LoungeAuthMode = 'LOGIN' | 'SIGNUP';

const PENDING_X_AUTH_INTENT_KEY = 'lounge_pending_x_auth_intent';
const PENDING_X_AUTH_INTENT_TTL_MS = 10 * 60 * 1000;
const PENDING_X_AUTH_INTENT_MAX_FUTURE_SKEW_MS = 60 * 1000;

type PendingXAuthIntent =
  | {
      readonly mode: 'LOGIN';
      readonly createdAtMs: number;
    }
  | {
      readonly mode: 'SIGNUP';
      readonly createdAtMs: number;
      readonly language: LoungeLanguage;
      readonly timezone: string;
      readonly disclaimerConsent: LoungeUserDisclaimerConsent;
    };

interface XOAuth2CallbackParams {
  readonly code?: string;
  readonly state?: string;
  readonly error?: string;
}

function readNonEmptySearchParam(params: URLSearchParams, key: string): string | undefined {
  const raw = params.get(key)?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSupportedLoungeLanguage(value: unknown): value is LoungeLanguage {
  return (
    typeof value === 'string' &&
    LOUNGE_LANGUAGE_OPTIONS.some((option) => option.value === value)
  );
}

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPendingDisclaimerConsent(value: unknown): value is LoungeUserDisclaimerConsent {
  if (!isPlainRecord(value)) {
    return false;
  }
  const version = value['disclaimerVersion'];
  return (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    value['agreedToGeminiTrainingUsage'] === true &&
    value['agreedToZeroPiiProhibition'] === true &&
    value['agreedToOneWayMemoryIsolation'] === true &&
    isNonEmptyTrimmedString(value['scrolledToBottomAt']) &&
    isNonEmptyTrimmedString(value['consentedAt']) &&
    (value['agreedToNonEeaEligibility'] === undefined ||
      typeof value['agreedToNonEeaEligibility'] === 'boolean')
  );
}

/**
 * Parses and validates a serialized `lounge_pending_x_auth_intent` payload at the browser storage
 * trust boundary. Fails closed (`null`) on malformed JSON, non-positive or far-future timestamps
 * (>60s clock skew), entries older than the 10-minute TTL, unsupported locales, or tampered consent.
 */
function parsePendingAuthIntent(raw: string | null): PendingXAuthIntent | null {
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) {
    return null;
  }
  const createdAtMs = parsed['createdAtMs'];
  if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs) || createdAtMs <= 0) {
    return null;
  }
  const ageMs = Date.now() - createdAtMs;
  if (
    ageMs > PENDING_X_AUTH_INTENT_TTL_MS ||
    ageMs < -PENDING_X_AUTH_INTENT_MAX_FUTURE_SKEW_MS
  ) {
    return null;
  }
  if (parsed['mode'] === 'LOGIN') {
    return {
      mode: 'LOGIN',
      createdAtMs,
    };
  }
  if (
    parsed['mode'] === 'SIGNUP' &&
    isSupportedLoungeLanguage(parsed['language']) &&
    isNonEmptyTrimmedString(parsed['timezone']) &&
    isPendingDisclaimerConsent(parsed['disclaimerConsent'])
  ) {
    return {
      mode: 'SIGNUP',
      createdAtMs,
      language: parsed['language'],
      timezone: parsed['timezone'],
      disclaimerConsent: parsed['disclaimerConsent'],
    };
  }
  return null;
}

function mapExplicitLoginFailure(err: unknown): unknown {
  if (
    err instanceof LoungeClientApiError &&
    ((err.statusCode === 401 && !err.code) || err.statusCode === 404)
  ) {
    return new LoungeClientApiError(err.statusCode, err.message, 'ACCOUNT_NOT_FOUND');
  }
  return err;
}

function isDailySignupCapReachedError(err: unknown): boolean {
  return err instanceof LoungeClientApiError && err.code === 'DAILY_SIGNUP_CAP_REACHED';
}

/**
 * Feature store orchestrating Firebase X authentication, session restoration,
 * scroll-verified disclaimer consent, mid-session re-consent gating, and logout.
 */
@Injectable({ providedIn: 'root' })
export class LoungeAuthStore {
  private readonly authPort = inject(LoungeAuthPort);
  private readonly accountPort = inject(LoungeAccountPort);
  private readonly authService = inject(LoungeAuthService);
  private readonly shell = inject(LoungeShellStore);
  private readonly accountStore = inject(LoungeAccountOptionsStore);

  public readonly authMode = signal<LoungeAuthMode>(
    this.authService.getDefaultAuthMode(),
  );
  public readonly showAccountNotFoundSignUpBanner = signal<boolean>(false);
  public readonly isReconsentRequired = signal<boolean>(false);
  public readonly disclaimerScrollProgress = signal<number>(0);
  public readonly disclaimerScrolledToBottom = signal<boolean>(false);
  public readonly disclaimerScrolledAt = signal<string | null>(null);
  public readonly disclaimerChecked = signal<boolean>(false);
  public readonly nonEeaEligibilityChecked = signal<boolean>(false);

  public readonly canSubmitReconsent = computed(
    () =>
      !this.shell.isLoading() &&
      this.disclaimerScrolledToBottom() &&
      this.disclaimerChecked() &&
      (this.shell.phase2EeaEnabled() || this.nonEeaEligibilityChecked()),
  );

  public readonly canSubmitSignUp = computed(
    () =>
      this.canSubmitReconsent() &&
      !this.shell.dailySignupCapReached() &&
      !this.shell.signupsPaused(),
  );

  /**
   * Restores any active Firebase + BFF session silently on startup. When Firebase config is present,
   * waits for Firebase Auth persistence initialization, fetches an ID token, and signs out stale
   * Firebase state cleanly on `401`/`403`/`404`.
   */
  public async restoreSession(): Promise<LoungeAuthSessionDto | null> {
    if (!this.authService.isConfigured()) {
      if (this.shell.isProductionRuntime()) {
        return null;
      }
      return this.authPort.getCurrentSession();
    }

    const oauth2Callback = this.consumeXOAuth2CallbackParams();

    if (oauth2Callback) {
      if (oauth2Callback.error) {
        this.clearPendingAuthIntent();
        if (oauth2Callback.error === 'access_denied') {
          return null;
        }
        throw new LoungeClientApiError(401, 'X OAuth 2.0 authorization failed');
      }
      if (!oauth2Callback.code || !oauth2Callback.state) {
        this.clearPendingAuthIntent();
        throw new LoungeClientApiError(401, 'X OAuth 2.0 state verification failed');
      }
      // Fall back to LOGIN when client storage did not survive cross-app/cross-browser hops.
      // Server-side PKCE/CSRF protection remains enforced via the HttpOnly __session cookie,
      // and unregistered accounts are safely redirected to scroll-gated SIGNUP on 401.
      const pendingIntent: PendingXAuthIntent = this.consumePendingAuthIntent() ?? {
        mode: 'LOGIN',
        createdAtMs: Date.now(),
      };

      let exchanged: Awaited<ReturnType<LoungeAuthPort['exchangeXOAuth2Code']>>;
      try {
        exchanged = await this.authPort.exchangeXOAuth2Code({
          code: oauth2Callback.code,
          state: oauth2Callback.state,
        });
      } catch (err) {
        if (isDailySignupCapReachedError(err)) {
          this.authMode.set('SIGNUP');
          this.handleDailySignupCapReached();
        }
        throw err;
      }
      const customCred = await this.authService.signInWithCustomToken(exchanged.customToken);
      try {
        if (pendingIntent.mode === 'SIGNUP') {
          assertValidSignUpConsent(
            pendingIntent.disclaimerConsent,
            this.shell.phase2EeaEnabled(),
          );
          const session = await this.authPort.signUpWithX({
            idToken: customCred.idToken,
            language: pendingIntent.language,
            timezone: pendingIntent.timezone,
            disclaimerConsent: pendingIntent.disclaimerConsent,
          });
          this.showAccountNotFoundSignUpBanner.set(false);
          return session;
        }
        return await this.authPort.loginWithX({ idToken: customCred.idToken });
      } catch (err) {
        await this.authService.signOutFirebase().catch(() => undefined);
        if (pendingIntent.mode === 'SIGNUP') {
          if (isDailySignupCapReachedError(err)) {
            this.authMode.set('SIGNUP');
            this.handleDailySignupCapReached();
          }
          throw err;
        }
        const mappedErr = mapExplicitLoginFailure(err);
        if (mappedErr instanceof LoungeClientApiError && mappedErr.code === 'ACCOUNT_NOT_FOUND') {
          this.switchToSignUpForMissingAccount();
        }
        throw mappedErr;
      }
    }

    const hasPersistedHint = await (
      this.authService.hasPersistedSessionHint?.() ?? Promise.resolve(true)
    );
    if (!hasPersistedHint) {
      return null;
    }

    await this.authService.waitForInit();
    const idToken = await this.authService.getToken();
    if (!idToken) {
      return null;
    }

    try {
      return await this.authPort.loginWithX({ idToken });
    } catch (err) {
      if (err instanceof LoungeClientApiError) {
        if (err.statusCode === 401 || err.statusCode === 404) {
          await this.authService.signOutFirebase().catch(() => undefined);
          return null;
        }
        if (err.statusCode === 403) {
          if (err.code === 'ACCOUNT_SUSPENDED') {
            throw err;
          }
          await this.authService.signOutFirebase().catch(() => undefined);
          throw err;
        }
      }
      throw err;
    }
  }

  /** Preloads lazy Firebase Auth chunks in the background once the Entrance screen is ready. */
  public prefetchAuthSdk(): void {
    this.authService.prefetchSdk?.();
  }

  /** Switches between Login and Sign-Up modes on the X-linked entrance card. */
  public setAuthMode(mode: LoungeAuthMode): void {
    if (this.authMode() !== mode) {
      this.resetDisclaimerScrollState();
      this.showAccountNotFoundSignUpBanner.set(false);
    }
    this.authMode.set(mode);
    this.shell.errorMessage.set(null);
  }

  /** Records scroll progress inside the Sign-Up disclaimer and unlocks agreement at bottom. */
  public updateDisclaimerScroll(scrollTop: number, clientHeight: number, scrollHeight: number): void {
    const maxScroll = Math.max(scrollHeight - clientHeight, 0);
    if (maxScroll === 0) {
      this.disclaimerScrollProgress.set(100);
      this.markDisclaimerScrolledToBottom();
      return;
    }
    const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
    this.disclaimerScrollProgress.set(Math.min(100, Math.round(ratio * 100)));
    if (scrollHeight - scrollTop - clientHeight <= 6) {
      this.markDisclaimerScrolledToBottom();
    }
  }

  /** Toggles the sign-up consent checkbox only when the disclaimer has been scrolled to bottom. */
  public setDisclaimerChecked(checked: boolean): void {
    if (!this.disclaimerScrolledToBottom()) {
      return;
    }
    this.disclaimerChecked.set(checked);
  }

  /** Toggles the Phase 1 non-EEA/UK/CH residency confirmation checkbox when scroll is completed. */
  public setNonEeaEligibilityChecked(checked: boolean): void {
    if (!this.disclaimerScrolledToBottom()) {
      return;
    }
    this.nonEeaEligibilityChecked.set(checked);
  }

  /** Authenticates an existing X-linked user, delegating Firebase popup/redirect auth when configured. */
  public async submitLoginWithX(
    idToken: string,
    onAuthenticated: (user: LoungeUser) => Promise<void>,
  ): Promise<void> {
    this.shell.isLoading.set(true);
    this.shell.errorMessage.set(null);
    let redirectStarted = false;
    try {
      const providedToken = idToken.trim();
      let creds: { readonly idToken: string; readonly xOAuthCode?: string };
      if (providedToken.length > 0) {
        creds = { idToken: providedToken };
      } else if (this.authService.isConfigured()) {
        if (!this.authService.isXOAuth2Configured()) {
          throw new Error('X OAuth 2.0 client ID is missing from /api/v1/lounge/config');
        }
        const authPayload = this.authService.buildXOAuth2AuthorizePayload();
        const { authorizeUrl } = await this.authPort.startXOAuth2Authorize(authPayload);
        this.savePendingAuthIntent({
          mode: 'LOGIN',
          createdAtMs: Date.now(),
        });
        this.authService.navigateToAuthorizeUrl(authorizeUrl);
        redirectStarted = true;
        return;
      } else if (this.shell.isProductionRuntime()) {
        throw new Error('Firebase Web configuration is missing from /api/v1/lounge/config');
      } else {
        creds = { idToken: '' };
      }

      this.clearPendingAuthIntent();

      let authSession: LoungeAuthSessionDto;
      try {
        authSession = await this.authPort.loginWithX({
          idToken: creds.idToken,
          ...(creds.xOAuthCode ? { xOAuthCode: creds.xOAuthCode } : {}),
        });
      } catch (err) {
        if (err instanceof LoungeClientApiError && err.code === 'ACCOUNT_SUSPENDED') {
          throw err;
        }
        await this.authService.signOutFirebase().catch(() => undefined);
        const mappedErr = mapExplicitLoginFailure(err);
        if (mappedErr instanceof LoungeClientApiError && mappedErr.code === 'ACCOUNT_NOT_FOUND') {
          this.switchToSignUpForMissingAccount();
          return;
        }
        throw mappedErr;
      }

      await onAuthenticated(authSession.user);
      this.shell.isSidebarOpen.set(false);
    } catch (err) {
      this.clearPendingAuthIntent();
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      if (!redirectStarted) {
        this.shell.isLoading.set(false);
      }
    }
  }

  /** Completes scroll-verified sign-up with X, enforcing business disclaimer rules before transport. */
  public async submitSignUpWithX(
    idToken: string,
    xOAuthCode: string | undefined,
    onAuthenticated: (user: LoungeUser) => Promise<void>,
  ): Promise<void> {
    if (!this.canSubmitSignUp()) {
      const messageKey =
        this.shell.dailySignupCapReached() || this.shell.signupsPaused()
          ? 'errorDailySignupCapReached'
          : 'scrollRequiredError';
      this.shell.errorMessage.set(this.shell.t(messageKey));
      return;
    }
    this.shell.isLoading.set(true);
    this.shell.errorMessage.set(null);
    let redirectStarted = false;
    try {
      const scrolledAt = this.disclaimerScrolledAt() ?? new Date().toISOString();
      const disclaimerConsent = {
        disclaimerVersion: this.shell.disclaimerVersion(),
        agreedToGeminiTrainingUsage: true,
        agreedToZeroPiiProhibition: true,
        agreedToOneWayMemoryIsolation: true,
        ...(!this.shell.phase2EeaEnabled() ? { agreedToNonEeaEligibility: true } : {}),
        scrolledToBottomAt: scrolledAt,
        consentedAt: new Date().toISOString(),
      };
      assertValidSignUpConsent(disclaimerConsent, this.shell.phase2EeaEnabled());

      const providedToken = idToken.trim();
      const providedOAuth = xOAuthCode?.trim();
      let creds: { readonly idToken: string; readonly xOAuthCode?: string };
      if (providedToken.length > 0) {
        creds = { idToken: providedToken, xOAuthCode: providedOAuth };
      } else if (this.authService.isConfigured()) {
        if (!this.authService.isXOAuth2Configured()) {
          throw new Error('X OAuth 2.0 client ID is missing from /api/v1/lounge/config');
        }
        const authPayload = this.authService.buildXOAuth2AuthorizePayload();
        const { authorizeUrl } = await this.authPort.startXOAuth2Authorize(authPayload);
        this.savePendingAuthIntent({
          mode: 'SIGNUP',
          createdAtMs: Date.now(),
          language: this.shell.lang(),
          timezone: this.shell.timezone(),
          disclaimerConsent,
        });
        this.authService.navigateToAuthorizeUrl(authorizeUrl);
        redirectStarted = true;
        return;
      } else if (this.shell.isProductionRuntime()) {
        throw new Error('Firebase Web configuration is missing from /api/v1/lounge/config');
      } else {
        creds = { idToken: '', xOAuthCode: providedOAuth };
      }

      this.clearPendingAuthIntent();

      let authSession: LoungeAuthSessionDto;
      try {
        authSession = await this.authPort.signUpWithX({
          idToken: creds.idToken,
          ...(creds.xOAuthCode ? { xOAuthCode: creds.xOAuthCode } : {}),
          language: this.shell.lang(),
          timezone: this.shell.timezone(),
          disclaimerConsent,
        });
      } catch (err) {
        await this.authService.signOutFirebase().catch(() => undefined);
        throw err;
      }

      this.showAccountNotFoundSignUpBanner.set(false);
      await onAuthenticated(authSession.user);
      this.shell.isSidebarOpen.set(false);
    } catch (err) {
      this.clearPendingAuthIntent();
      if (isDailySignupCapReachedError(err)) {
        this.handleDailySignupCapReached();
      }
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      if (!redirectStarted) {
        this.shell.isLoading.set(false);
      }
    }
  }

  /** Submits scroll-verified re-acceptance when the disclaimer version has increased. */
  public async submitDisclaimerReconsent(): Promise<void> {
    if (!this.canSubmitReconsent()) {
      this.shell.errorMessage.set(this.shell.t('scrollRequiredError'));
      return;
    }
    this.shell.isLoading.set(true);
    this.shell.errorMessage.set(null);
    try {
      const scrolledAt = this.disclaimerScrolledAt() ?? new Date().toISOString();
      const disclaimerConsent = {
        disclaimerVersion: this.shell.disclaimerVersion(),
        agreedToGeminiTrainingUsage: true,
        agreedToZeroPiiProhibition: true,
        agreedToOneWayMemoryIsolation: true,
        ...(!this.shell.phase2EeaEnabled() ? { agreedToNonEeaEligibility: true } : {}),
        scrolledToBottomAt: scrolledAt,
        consentedAt: new Date().toISOString(),
      };
      assertValidReconsentSubmission(
        disclaimerConsent,
        this.shell.disclaimerVersion(),
        this.shell.phase2EeaEnabled(),
      );

      const updatedUser = await this.accountPort.updateDisclaimerConsent({ disclaimerConsent });
      this.accountStore.applyUpdatedUser(updatedUser);
      this.resolvePostAuthView(updatedUser);
    } catch (err) {
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      this.shell.isLoading.set(false);
    }
  }

  /** Activates the blocking re-consent overlay mid-session while preserving unsent composer draft. */
  public triggerMidSessionReconsent(requiredVersion?: number): void {
    if (
      typeof requiredVersion === 'number' &&
      Number.isInteger(requiredVersion) &&
      requiredVersion >= 1
    ) {
      this.shell.disclaimerVersion.set(requiredVersion);
    }
    this.resetDisclaimerScrollState();
    this.shell.isSidebarOpen.set(false);
    this.isReconsentRequired.set(true);
    this.shell.errorMessage.set(null);
  }

  /** Routes authenticated users to `CHAT` or `ONBOARDING` and enforces disclaimer re-consent. */
  public resolvePostAuthView(user: LoungeUser): void {
    const nextView: LoungeActiveView = user.onboardingCompleted ? 'CHAT' : 'ONBOARDING';
    this.shell.activeView.set(nextView);

    if (user.disclaimerConsent.disclaimerVersion < this.shell.disclaimerVersion()) {
      this.resetDisclaimerScrollState();
      this.shell.isSidebarOpen.set(false);
      this.isReconsentRequired.set(true);
      return;
    }
    this.isReconsentRequired.set(false);
  }

  /** Logs out cleanly from both BFF and Firebase Auth before resetting all local stores. */
  public async logout(onResetLocalState: () => void): Promise<void> {
    this.shell.isLoading.set(true);
    try {
      await this.authPort.logout();
      this.shell.errorMessage.set(null);
    } catch (err) {
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      await this.authService.signOutFirebase().catch(() => undefined);
      onResetLocalState();
      this.shell.isLoading.set(false);
    }
  }

  /** Resets disclaimer scroll tracking and checkbox signals. */
  public resetDisclaimerScrollState(): void {
    this.disclaimerChecked.set(false);
    this.nonEeaEligibilityChecked.set(false);
    this.disclaimerScrolledToBottom.set(false);
    this.disclaimerScrollProgress.set(0);
    this.disclaimerScrolledAt.set(null);
  }

  /** Resets auth mode and re-consent overlay state on session termination. */
  public reset(nextAuthMode: LoungeAuthMode): void {
    this.resetDisclaimerScrollState();
    this.showAccountNotFoundSignUpBanner.set(false);
    this.isReconsentRequired.set(false);
    this.authMode.set(nextAuthMode);
  }

  private handleDailySignupCapReached(): void {
    this.shell.dailySignupCapReached.set(true);
    void this.shell.loadRuntimeConfig().catch(() => undefined);
  }

  private switchToSignUpForMissingAccount(): void {
    this.resetDisclaimerScrollState();
    this.authMode.set('SIGNUP');
    this.showAccountNotFoundSignUpBanner.set(true);
    this.shell.errorMessage.set(null);
  }

  private markDisclaimerScrolledToBottom(): void {
    if (!this.disclaimerScrolledToBottom()) {
      this.disclaimerScrolledToBottom.set(true);
      this.disclaimerScrolledAt.set(new Date().toISOString());
    }
  }

  private savePendingAuthIntent(intent: PendingXAuthIntent): void {
    if (typeof window === 'undefined') {
      return;
    }
    const serialized = JSON.stringify(intent);
    try {
      window.localStorage?.setItem(PENDING_X_AUTH_INTENT_KEY, serialized);
    } catch {
      // Ignore restricted localStorage contexts (e.g., private browsing / SecurityError).
    }
    try {
      window.sessionStorage?.setItem(PENDING_X_AUTH_INTENT_KEY, serialized);
    } catch {
      // Ignore restricted sessionStorage contexts cleanly.
    }
  }

  private clearPendingAuthIntent(): void {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage?.removeItem(PENDING_X_AUTH_INTENT_KEY);
    } catch {
      // Ignore restricted localStorage contexts cleanly.
    }
    try {
      window.sessionStorage?.removeItem(PENDING_X_AUTH_INTENT_KEY);
    } catch {
      // Ignore restricted sessionStorage contexts cleanly.
    }
  }

  private consumePendingAuthIntent(): PendingXAuthIntent | null {
    if (typeof window === 'undefined') {
      return null;
    }
    let localRaw: string | null = null;
    try {
      localRaw = window.localStorage?.getItem(PENDING_X_AUTH_INTENT_KEY) ?? null;
    } catch {
      // Ignore restricted localStorage contexts cleanly.
    }
    let sessionRaw: string | null = null;
    try {
      sessionRaw = window.sessionStorage?.getItem(PENDING_X_AUTH_INTENT_KEY) ?? null;
    } catch {
      // Ignore restricted sessionStorage contexts cleanly.
    }
    this.clearPendingAuthIntent();
    return parsePendingAuthIntent(localRaw) ?? parsePendingAuthIntent(sessionRaw);
  }

  private consumeXOAuth2CallbackParams(): XOAuth2CallbackParams | null {
    if (typeof window === 'undefined' || !window.location) {
      return null;
    }
    if (window.location.pathname !== '/auth/x/callback') {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const code = readNonEmptySearchParam(params, 'code');
    const state = readNonEmptySearchParam(params, 'state');
    const error = readNonEmptySearchParam(params, 'error');
    try {
      window.history?.replaceState({}, '', '/');
    } catch {
      // Ignore read-only history contexts in tests cleanly.
    }
    return {
      ...(code ? { code } : {}),
      ...(state ? { state } : {}),
      ...(error ? { error } : {}),
    };
  }
}
