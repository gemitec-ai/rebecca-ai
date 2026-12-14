import type {
  LoungeAuthSessionDto,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2ExchangeResponseDto,
} from '@rebecca/types';
import { assertActiveLoungeUserStatus } from '../../../domain/loungeAccessPolicy';
import { toPublicLoungeUser } from '../../../domain/loungeUser.domain';
import {
  assertGeoEligibleForPhase,
  type LoungeGeoCompliancePolicy,
  type ResolvedClientGeo,
} from '../../../utils/clientGeo';
import {
  LoungeAuthError,
  LoungeForbiddenError,
  LoungeHttpError,
  LoungeQuotaExhaustedError,
  LoungeValidationError,
} from '../../../utils/errors';
import { loungeLogger } from '../../../utils/logger';
import type { IFirebaseIdentityClient } from '../ports/firebaseIdentity.port';
import type {
  ILoungeAuthVerifierPort,
  LoungeVerifiedIdentity,
} from '../ports/loungeAuthVerifier.port';
import type {
  ILoungeXOAuth2Port,
  LoungeXOAuth2CodeExchangeInput,
} from '../ports/loungeXOAuth2.port';
import type { ILoungeAuthRepository } from '../repositories/loungeAuth.repository';
import {
  parseAndValidateLoginRequest,
  parseAndValidateSignUpRequest,
} from '../validators/loungeAuth.validator';

/**
 * Use case contract for X-linked Private Lounge sign-up, login, and logout.
 */
export interface ILoungeAuthUseCase {
  /** Registers a new 1:1 X-linked Private Lounge user after Geo-IP and scroll-gated disclaimer checks. */
  signUpWithX(
    request: LoungeSignUpRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeAuthSessionDto>;
  /** Authenticates an existing Private Lounge user after verifying token, Geo-IP policy, and account status. */
  loginWithX(
    request: LoungeLoginRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeAuthSessionDto>;
  /**
   * Revokes active Firebase Auth session credentials for `uid`.
   *
   * @throws LoungeValidationError When `uid` is empty or whitespace.
   */
  logout(uid: string, traceHeader?: string): Promise<void>;
  /**
   * Exchanges an X OAuth 2.0 PKCE authorization code for a Firebase Custom Token carrying
   * verified X identity claims.
   *
   * @throws LoungeHttpError When X OAuth 2.0 is unconfigured (`503`) or upstream X APIs fail (`502`).
   * @throws LoungeAuthError When X rejects the authorization code (`401`).
   */
  exchangeXOAuth2Code(
    request: LoungeXOAuth2CodeExchangeInput,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeXOAuth2ExchangeResponseDto>;
}

/**
 * Orchestrates X-linked authentication, Phase 1/2 Geo-IP compliance, and scroll-gated disclaimer validation.
 */
export class LoungeAuthUseCase implements ILoungeAuthUseCase {
  private dailySignupUtcDate = new Date().toISOString().slice(0, 10);
  private dailySignupCount = 0;

  constructor(
    private readonly authRepository: ILoungeAuthRepository,
    private readonly authVerifier: ILoungeAuthVerifierPort,
    private readonly appVersion: string,
    private readonly disclaimerVersion: number,
    private readonly globalDailySignupCap: number,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
    private readonly xOAuth2Port?: ILoungeXOAuth2Port,
    private readonly firebaseIdentityClient?: IFirebaseIdentityClient,
    private readonly allowedXUserIds?: ReadonlySet<string>,
  ) {}

  /**
   * Enforces regional Phase 1 EEA/UK/CH block, validates scroll-gated consent (including non-EEA eligibility
   * during Phase 1), and registers 1:1 X-linked user state.
   *
   * @throws LoungeForbiddenError When EEA/UK/CH is blocked in Phase 1 (`403 GEO_BLOCKED`) or Geo-IP is unavailable (`403 GEO_UNAVAILABLE`).
   * @throws LoungeValidationError When disclaimer version is invalid/outdated, timestamps are invalid, or Phase 1 non-EEA clause is unchecked.
   * @throws LoungeConflictError When UID or X user ID already owns a registered `lounge_users` account (`409`).
   * @throws LoungeQuotaExhaustedError When the global daily sign-up circuit breaker is reached (`429`).
   */
  public async signUpWithX(
    request: LoungeSignUpRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeAuthSessionDto> {
    assertGeoEligibleForPhase(clientGeo, this.geoPolicy);

    const todayUtc = new Date().toISOString().slice(0, 10);
    if (todayUtc !== this.dailySignupUtcDate) {
      this.dailySignupUtcDate = todayUtc;
      this.dailySignupCount = 0;
    }
    if (this.dailySignupCount >= this.globalDailySignupCap) {
      throw new LoungeQuotaExhaustedError(
        'Daily registration capacity reached; please try again later',
      );
    }

    this.dailySignupCount += 1;
    try {
      const sanitized = parseAndValidateSignUpRequest(request, this.disclaimerVersion, {
        requireNonEeaEligibility: !this.geoPolicy.phase2EeaEnabled,
      });
      const identity = await this.verifyIdentityToken(sanitized.idToken);
      this.assertAllowedXUserId(identity.xUserId, traceHeader);
      const isEeaResident = clientGeo?.isEeaResident ?? false;
      const user = await this.authRepository.createUserWithConsent({
        uid: identity.uid,
        xUserId: identity.xUserId,
        xHandle: identity.xHandle,
        displayName: identity.displayName,
        avatarUrl: identity.avatarUrl,
        disclaimerConsent: sanitized.disclaimerConsent,
        onboardingCompleted: false,
        language: sanitized.language,
        timezone: sanitized.timezone,
        ...(clientGeo
          ? {
              countryCode: clientGeo.countryCode,
              isEeaResident: clientGeo.isEeaResident,
              preferredCurrency: clientGeo.currency,
            }
          : {}),
      });

      loungeLogger.info(
        'Completed Private Lounge X-linked user registration',
        {
          uid: user.uid,
          countryCode: clientGeo?.countryCode ?? 'UNKNOWN',
          isEeaResident,
        },
        traceHeader,
      );

      return {
        user: toPublicLoungeUser(user),
        appVersion: this.appVersion,
        issuedAt: new Date().toISOString(),
      };
    } catch (err) {
      this.dailySignupCount = Math.max(0, this.dailySignupCount - 1);
      throw err;
    }
  }

  /**
   * Authenticates an existing Private Lounge user linked to X OAuth after verifying regional compliance.
   *
   * @throws LoungeForbiddenError When EEA/UK/CH is blocked in Phase 1 (`403 GEO_BLOCKED`) or Geo-IP is unavailable (`403 GEO_UNAVAILABLE`).
   * @throws LoungeValidationError When `idToken` is missing/blank.
   * @throws LoungeAuthError When Firebase token is invalid (`401`) or account is unregistered (`401`) or suspended (`403`).
   */
  public async loginWithX(
    request: LoungeLoginRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeAuthSessionDto> {
    assertGeoEligibleForPhase(clientGeo, this.geoPolicy);

    const sanitized = parseAndValidateLoginRequest(request);
    const identity = await this.verifyIdentityToken(sanitized.idToken);
    this.assertAllowedXUserId(identity.xUserId, traceHeader);
    const user = await this.authRepository.findUserByUid(identity.uid);
    if (!user) {
      throw new LoungeAuthError(401, 'Private Lounge user not registered');
    }
    if (user.xUserId !== identity.xUserId) {
      throw new LoungeAuthError(403, 'Authenticated X identity does not match registered account');
    }
    assertGeoEligibleForPhase(clientGeo, this.geoPolicy, user.isEeaResident);
    assertActiveLoungeUserStatus(user);

    const nowIso = new Date().toISOString();
    await this.authRepository.recordLoginTimestamp(user.uid, nowIso);

    loungeLogger.info(
      'Authenticated Private Lounge X-linked session',
      { uid: user.uid },
      traceHeader,
    );

    return {
      user: toPublicLoungeUser({ ...user, lastLoginAt: nowIso }),
      appVersion: this.appVersion,
      issuedAt: nowIso,
    };
  }

  /**
   * Revokes active session credentials for the authenticated user.
   *
   * @throws LoungeValidationError When `uid` is empty or whitespace.
   */
  public async logout(uid: string, traceHeader?: string): Promise<void> {
    if (!uid.trim()) {
      throw new LoungeValidationError('Authenticated UID is required');
    }
    await this.authRepository.revokeSession(uid);
    loungeLogger.info('Revoked Private Lounge session credentials', { uid }, traceHeader);
  }

  /**
   * Exchanges a validated X OAuth 2.0 PKCE code against X's read-only user lookup and mints
   * a deterministic Firebase Custom Token (`uid = "x_" + xUserId`) with X identity claims.
   *
   * @throws LoungeHttpError When X OAuth 2.0 credentials or custom-token signer are unconfigured (`503`).
   */
  public async exchangeXOAuth2Code(
    request: LoungeXOAuth2CodeExchangeInput,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeXOAuth2ExchangeResponseDto> {
    assertGeoEligibleForPhase(clientGeo, this.geoPolicy);
    if (!this.xOAuth2Port || !this.firebaseIdentityClient) {
      throw new LoungeHttpError(503, 'X OAuth 2.0 is not configured');
    }
    const profile = await this.xOAuth2Port.exchangeCodeForProfile(request);
    this.assertAllowedXUserId(profile.xUserId, traceHeader);
    const uid = `x_${profile.xUserId}`;
    const claims = {
      xUserId: profile.xUserId,
      xHandle: `@${profile.username}`,
      name: profile.name,
      picture: profile.avatarUrl,
    };

    let customToken: string;
    try {
      customToken = await this.firebaseIdentityClient.createCustomToken(uid, claims);
    } catch (err) {
      throw new LoungeHttpError(500, 'Failed to mint authentication session token', {
        cause: err,
      });
    }

    loungeLogger.info('Exchanged X OAuth 2.0 code for Firebase custom token', { uid }, traceHeader);
    return { customToken };
  }

  private assertAllowedXUserId(xUserId: string, traceHeader?: string): void {
    // TODO(#540): Replace env allowlist check with Firestore-backed dynamic Beta invite lookup when scaling beyond alpha.
    if (!this.allowedXUserIds || this.allowedXUserIds.size === 0) {
      return;
    }
    if (!this.allowedXUserIds.has(xUserId)) {
      loungeLogger.warn(
        'Rejected Private Lounge authentication for non-allowlisted X user',
        { xUserId },
        traceHeader,
      );
      throw new LoungeForbiddenError(
        'Private Lounge is currently limited to invited alpha testers',
        { code: 'ALPHA_ACCESS_RESTRICTED' },
      );
    }
  }

  private async verifyIdentityToken(idToken: string): Promise<LoungeVerifiedIdentity> {
    try {
      return await this.authVerifier.verifyBearerToken(idToken);
    } catch (err) {
      if (err instanceof LoungeHttpError) {
        throw err;
      }
      throw new LoungeAuthError(401, 'Invalid or expired authentication token', { cause: err });
    }
  }
}
