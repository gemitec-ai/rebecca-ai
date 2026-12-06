import crypto from 'node:crypto';
import type { LoungeXOAuth2ExchangeRequestDto } from '@rebecca/types';
import { LoungeAuthError, LoungeValidationError } from '../../../utils/errors';
import type { ILoungeXOAuth2Port, LoungeXOAuth2Profile } from '../ports/loungeXOAuth2.port';
import { parseAndValidateXOAuth2CallbackUri } from '../validators/loungeAuth.validator';

/** Fixed synthetic OAuth 2.0 client identifier exposed strictly during local Auth Emulator sessions. */
export const LOCAL_EMULATOR_XOAUTH2_CLIENT_ID = 'local-emulator-x-oauth2-client';

const DEFAULT_EMU_X_USER_ID = '1000000099';
const SAFE_EMU_X_USER_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;
const PKCE_S256_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTHORIZE_CODE_TTL_MS = 5 * 60 * 1000;
const FALLBACK_AVATAR_PATH = 'assets/gemitec_icon.svg';

function readSingleQueryParam(
  rawQuery: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const raw = rawQuery[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Local Auth Emulator implementation of `ILoungeXOAuth2Port` enforcing full RFC 7636 PKCE (`S256`)
 * and HMAC-signed short-lived authorization codes so local/E2E environments exercise the exact same
 * OAuth 2.0 redirect + `/auth/x/exchange` + Custom Token protocol as production.
 *
 * Mounted strictly outside deployed environments when Firebase Auth Emulator is configured.
 */
export class LocalEmulatorXOAuth2Adapter implements ILoungeXOAuth2Port {
  private readonly signingKey: Buffer = crypto.randomBytes(32);

  /**
   * Validates authorize query parameters (`response_type=code`, `client_id`, S256 `code_challenge`,
   * allowlisted `redirect_uri`, `state`, and optional `emu_x_user`) and returns the callback redirect URL
   * containing an HMAC-signed short-lived authorization code.
   *
   * @throws LoungeValidationError When any OAuth 2.0 / PKCE query parameter is missing or invalid.
   */
  public buildAuthorizationRedirectUrl(
    rawQuery: Readonly<Record<string, unknown>>,
    allowedOrigins: readonly string[],
  ): string {
    const responseType = readSingleQueryParam(rawQuery, 'response_type');
    if (responseType !== 'code') {
      throw new LoungeValidationError('Field "response_type" must equal "code"');
    }

    const clientId = readSingleQueryParam(rawQuery, 'client_id');
    if (clientId !== LOCAL_EMULATOR_XOAUTH2_CLIENT_ID) {
      throw new LoungeValidationError('Invalid local emulator OAuth 2.0 client_id');
    }

    const challengeMethod = readSingleQueryParam(rawQuery, 'code_challenge_method');
    if (challengeMethod !== 'S256') {
      throw new LoungeValidationError('Field "code_challenge_method" must equal "S256"');
    }

    const codeChallenge = readSingleQueryParam(rawQuery, 'code_challenge');
    if (!codeChallenge || !PKCE_S256_CHALLENGE_PATTERN.test(codeChallenge)) {
      throw new LoungeValidationError('Field "code_challenge" must be a valid PKCE S256 digest');
    }

    const state = readSingleQueryParam(rawQuery, 'state');
    if (!state || state.length > 256) {
      throw new LoungeValidationError('Field "state" must be a non-empty CSRF state token');
    }

    const rawRedirectUri = readSingleQueryParam(rawQuery, 'redirect_uri') ?? '';
    const redirectUri = parseAndValidateXOAuth2CallbackUri(rawRedirectUri, allowedOrigins);

    const rawEmuXUser = readSingleQueryParam(rawQuery, 'emu_x_user');
    if (rawEmuXUser !== undefined && !SAFE_EMU_X_USER_PATTERN.test(rawEmuXUser)) {
      throw new LoungeValidationError('Field "emu_x_user" contains unsupported characters');
    }
    const emuXUser = rawEmuXUser ?? DEFAULT_EMU_X_USER_ID;

    const expiresAtMs = Date.now() + AUTHORIZE_CODE_TTL_MS;
    const encodedRedirect = Buffer.from(redirectUri, 'utf8').toString('base64url');
    const payload = `${emuXUser}.${codeChallenge}.${expiresAtMs}.${encodedRedirect}`;
    const signature = crypto.createHmac('sha256', this.signingKey).update(payload).digest('base64url');
    const code = `${payload}.${signature}`;

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', code);
    callbackUrl.searchParams.set('state', state);
    return callbackUrl.toString();
  }

  /** @inheritdoc */
  public async exchangeCodeForProfile(
    input: LoungeXOAuth2ExchangeRequestDto,
  ): Promise<LoungeXOAuth2Profile> {
    const segments = input.code.split('.');
    if (segments.length !== 5) {
      throw new LoungeAuthError(401, 'Invalid local emulator OAuth 2.0 authorization code');
    }
    const [emuXUser, codeChallenge, expiresAtStr, encodedRedirect, providedSig] = segments;
    if (
      !emuXUser ||
      !SAFE_EMU_X_USER_PATTERN.test(emuXUser) ||
      !codeChallenge ||
      !PKCE_S256_CHALLENGE_PATTERN.test(codeChallenge) ||
      !/^\d+$/.test(expiresAtStr ?? '') ||
      !encodedRedirect ||
      !providedSig
    ) {
      throw new LoungeAuthError(401, 'Invalid local emulator OAuth 2.0 authorization code');
    }

    const payload = `${emuXUser}.${codeChallenge}.${expiresAtStr}.${encodedRedirect}`;
    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(payload)
      .digest('base64url');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new LoungeAuthError(401, 'Local emulator OAuth 2.0 code signature mismatch');
    }

    const expiresAtMs = Number.parseInt(expiresAtStr, 10);
    if (!Number.isSafeInteger(expiresAtMs) || Date.now() > expiresAtMs) {
      throw new LoungeAuthError(401, 'Local emulator OAuth 2.0 authorization code expired');
    }

    const signedRedirectUri = Buffer.from(encodedRedirect, 'base64url').toString('utf8');
    if (signedRedirectUri !== input.redirectUri) {
      throw new LoungeAuthError(401, 'OAuth 2.0 redirect_uri mismatch');
    }

    const computedChallenge = crypto
      .createHash('sha256')
      .update(input.codeVerifier, 'ascii')
      .digest('base64url');
    const actualChallengeBuf = Buffer.from(computedChallenge, 'utf8');
    const expectedChallengeBuf = Buffer.from(codeChallenge, 'utf8');
    if (
      actualChallengeBuf.length !== expectedChallengeBuf.length ||
      !crypto.timingSafeEqual(actualChallengeBuf, expectedChallengeBuf)
    ) {
      throw new LoungeAuthError(401, 'PKCE code_verifier verification failed');
    }

    const shortSuffix = emuXUser.slice(-4);
    const sanitizedUsernameSuffix = shortSuffix.replace(/[^A-Za-z0-9_]/g, '_');
    return {
      xUserId: emuXUser,
      username: `member_${sanitizedUsernameSuffix}`,
      name: `Member ${shortSuffix}`,
      avatarUrl: FALLBACK_AVATAR_PATH,
    };
  }
}
