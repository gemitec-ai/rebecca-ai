import type { Request, Response } from 'express';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../../middleware/loungeAuth';
import {
  assertGeoEligibleForPhase,
  resolveClientGeo,
  type LoungeGeoCompliancePolicy,
  type TrustedGeoHeaderName,
} from '../../../utils/clientGeo';
import {
  extractTraceHeader,
  handleLoungeControllerError,
  LoungeAuthError,
  LoungeHttpError,
} from '../../../utils/errors';
import type { TrialHmacKeyring } from '../../../utils/trialGrantHmac';
import {
  buildTransientClearCookieHeader,
  buildTransientSetCookieHeader,
  generateS256ChallengeBundle,
  isConstantTimeStringEqual,
  openCookieEnvelope,
  PKCE_FLOW_COOKIE_PATH,
  PKCE_FLOW_TTL_MS,
  sealCookieEnvelope,
} from '../../../utils/sealedSessionCookie';
import type { LocalEmulatorXOAuth2Adapter } from '../adapters/localEmulatorXOAuth2.adapter';
import type { ILoungeAuthUseCase } from '../usecases/loungeAuth.usecase';
import {
  parseAndValidateLoginRequest,
  parseAndValidatePkceAuthorizeRequest,
  parseAndValidatePkceExchangeRequest,
  parseAndValidateSignUpRequest,
} from '../validators/loungeAuth.validator';

const X_OAUTH2_AUTHORIZE_ENDPOINT = 'https://x.com/i/oauth2/authorize';
const X_OAUTH2_SCOPES = 'users.read tweet.read';

/** Server-side configuration enabling BFF-managed X OAuth 2.0 PKCE with `HttpOnly` sealed cookies. */
export interface LoungeXOAuth2PkceControllerConfig {
  readonly clientId: string;
  readonly authorizeEndpoint?: string;
  readonly keyring: TrialHmacKeyring;
  readonly isProduction: boolean;
  readonly geoPolicy: LoungeGeoCompliancePolicy;
}

/**
 * HTTP controller handling `/api/v1/lounge/auth/*` endpoints.
 */
export class LoungeAuthController {
  constructor(
    private readonly authUseCase: ILoungeAuthUseCase,
    private readonly defaultGeoCountryCode: string,
    private readonly trustedGeoHeader: TrustedGeoHeaderName,
    private readonly allowedOrigins: readonly string[] = [],
    private readonly localEmulatorOAuth2?: LocalEmulatorXOAuth2Adapter,
    private readonly pkceConfig?: LoungeXOAuth2PkceControllerConfig,
  ) {}

  /**
   * Handles `POST /api/v1/lounge/auth/x/authorize`: generates PKCE (`S256`) + CSRF `state`
   * server-side, seals them into an `HttpOnly; SameSite=Lax` `__session` cookie, and returns
   * only the X authorization redirect URL so browser JS/Web Storage never touches PKCE secrets.
   */
  public startXOAuth2Authorize(req: Request, res: Response): void {
    const traceHeader = extractTraceHeader(req);
    try {
      if (!this.pkceConfig) {
        throw new LoungeHttpError(503, 'X OAuth 2.0 is not configured');
      }
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      assertGeoEligibleForPhase(clientGeo, this.pkceConfig.geoPolicy);

      const allowEmulatorUser = Boolean(this.localEmulatorOAuth2);
      const parsed = parseAndValidatePkceAuthorizeRequest(
        req.body,
        this.allowedOrigins,
        allowEmulatorUser,
      );
      const { state, codeVerifier, codeChallenge } = generateS256ChallengeBundle();
      const sealed = sealCookieEnvelope(
        {
          state,
          codeVerifier,
          redirectUri: parsed.redirectUri,
          expMs: Date.now() + PKCE_FLOW_TTL_MS,
        },
        this.pkceConfig.keyring,
      );

      const endpoint =
        allowEmulatorUser && this.pkceConfig.authorizeEndpoint
          ? this.pkceConfig.authorizeEndpoint
          : X_OAUTH2_AUTHORIZE_ENDPOINT;
      const authorizeUrl = new URL(endpoint);
      authorizeUrl.searchParams.set('response_type', 'code');
      authorizeUrl.searchParams.set('client_id', this.pkceConfig.clientId);
      authorizeUrl.searchParams.set('redirect_uri', parsed.redirectUri);
      authorizeUrl.searchParams.set('scope', X_OAUTH2_SCOPES);
      authorizeUrl.searchParams.set('state', state);
      authorizeUrl.searchParams.set('code_challenge', codeChallenge);
      authorizeUrl.searchParams.set('code_challenge_method', 'S256');
      if (allowEmulatorUser && endpoint !== X_OAUTH2_AUTHORIZE_ENDPOINT && parsed.emuXUser) {
        authorizeUrl.searchParams.set('emu_x_user', parsed.emuXUser);
      }

      const secureCookie = this.pkceConfig.isProduction || req.secure;
      const maxAgeSeconds = Math.floor(PKCE_FLOW_TTL_MS / 1000);
      res.setHeader(
        'Set-Cookie',
        buildTransientSetCookieHeader(sealed, PKCE_FLOW_COOKIE_PATH, maxAgeSeconds, secureCookie),
      );
      res.status(200).json({ authorizeUrl: authorizeUrl.toString() });
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /auth/x/authorize', traceHeader);
    }
  }

  /** Handles `GET /api/v1/lounge/auth/x/emulator-authorize` (strictly local Auth Emulator only). */
  public authorizeLocalEmulatorXOAuth2(req: Request, res: Response): void {
    const traceHeader = extractTraceHeader(req);
    if (!this.localEmulatorOAuth2) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    try {
      const targetUrl = this.localEmulatorOAuth2.buildAuthorizationRedirectUrl(
        req.query as Readonly<Record<string, unknown>>,
        this.allowedOrigins,
      );
      res.redirect(302, targetUrl);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /auth/x/emulator-authorize', traceHeader);
    }
  }

  /**
   * Handles `POST /api/v1/lounge/auth/x/exchange`: opens and immediately clears the single-use
   * `HttpOnly` sealed PKCE cookie, validates CSRF `state` in constant time, and exchanges the
   * authorization code using the server-held `codeVerifier` and `redirectUri`.
   */
  public async exchangeXOAuth2Code(req: Request, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    const secureCookie = Boolean(this.pkceConfig?.isProduction || req.secure);
    res.setHeader(
      'Set-Cookie',
      buildTransientClearCookieHeader(PKCE_FLOW_COOKIE_PATH, secureCookie),
    );
    try {
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const payload = parseAndValidatePkceExchangeRequest(req.body);
      if (!this.pkceConfig) {
        throw new LoungeHttpError(503, 'X OAuth 2.0 is not configured');
      }
      const sealed = openCookieEnvelope(req.headers.cookie, this.pkceConfig.keyring);
      if (!sealed || !isConstantTimeStringEqual(payload.state, sealed.state)) {
        throw new LoungeAuthError(401, 'X OAuth 2.0 state verification failed');
      }
      const result = await this.authUseCase.exchangeXOAuth2Code(
        {
          code: payload.code,
          codeVerifier: sealed.codeVerifier,
          redirectUri: sealed.redirectUri,
        },
        clientGeo,
        traceHeader,
      );
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /auth/x/exchange', traceHeader);
    }
  }

  /** Handles `POST /api/v1/lounge/auth/signup`. */
  public async signUp(req: Request, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const payload = parseAndValidateSignUpRequest(req.body);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const session = await this.authUseCase.signUpWithX(payload, clientGeo, traceHeader);
      res.status(201).json(session);
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /auth/signup', traceHeader);
    }
  }

  /** Handles `POST /api/v1/lounge/auth/login`. */
  public async login(req: Request, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const payload = parseAndValidateLoginRequest(req.body);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const session = await this.authUseCase.loginWithX(payload, clientGeo, traceHeader);
      res.status(200).json(session);
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /auth/login', traceHeader);
    }
  }

  /** Handles `POST /api/v1/lounge/auth/logout`. */
  public async logout(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      await this.authUseCase.logout(uid, traceHeader);
      res.status(204).send();
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /auth/logout', traceHeader);
    }
  }
}
