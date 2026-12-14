import type {
  LoungeLanguage,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2AuthorizeRequestDto,
  LoungeXOAuth2ExchangeRequestDto,
} from '@rebecca/types';
import { parseAndValidateSignUpConsent } from '../../../domain/loungeUser.domain';
import { LoungeValidationError } from '../../../utils/errors';
import { parseSupportedLoungeLanguage, parseValidIanaTimezone } from '../../../utils/locale';

const MAX_OAUTH2_CODE_LENGTH = 512;
const MAX_OAUTH2_STATE_LENGTH = 256;
const SAFE_EMU_X_USER_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;
const EXPECTED_XOAUTH2_CALLBACK_PATH = '/auth/x/callback';

/**
 * Validates that a candidate PKCE `redirectUri` points strictly to `/auth/x/callback` on an
 * allowlisted origin without query parameters, hash fragments, or embedded URL credentials.
 *
 * @throws LoungeValidationError When `redirectUri` violates callback origin/path constraints.
 */
export function parseAndValidatePkceCallbackUri(
  rawRedirectUri: string,
  allowedOrigins: readonly string[],
): string {
  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(rawRedirectUri);
  } catch {
    throw new LoungeValidationError('Field "redirectUri" must be a valid URL');
  }
  if (
    (parsedRedirect.protocol !== 'https:' && parsedRedirect.protocol !== 'http:') ||
    parsedRedirect.pathname !== EXPECTED_XOAUTH2_CALLBACK_PATH ||
    parsedRedirect.search !== '' ||
    parsedRedirect.hash !== '' ||
    parsedRedirect.username !== '' ||
    parsedRedirect.password !== '' ||
    !allowedOrigins.includes(parsedRedirect.origin)
  ) {
    throw new LoungeValidationError('Field "redirectUri" is not an allowed OAuth 2.0 callback URI');
  }
  return `${parsedRedirect.origin}${EXPECTED_XOAUTH2_CALLBACK_PATH}`;
}

/**
 * Parses and validates an incoming BFF PKCE authorization initiation request at the trust boundary.
 * Only honors synthetic `emuXUser` strictly when local Auth Emulator mode is enabled.
 *
 * @throws LoungeValidationError When `redirectUri` is disallowed or `emuXUser` is malformed.
 */
export function parseAndValidatePkceAuthorizeRequest(
  raw: unknown,
  allowedOrigins: readonly string[],
  allowEmulatorUser: boolean,
): LoungeXOAuth2AuthorizeRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Invalid X OAuth 2.0 authorize payload');
  }
  const candidate = raw as Record<string, unknown>;
  const rawRedirectUri =
    typeof candidate['redirectUri'] === 'string' ? candidate['redirectUri'].trim() : '';
  const redirectUri = parseAndValidatePkceCallbackUri(rawRedirectUri, allowedOrigins);

  let emuXUser: string | undefined;
  if (allowEmulatorUser && candidate['emuXUser'] !== undefined) {
    if (typeof candidate['emuXUser'] !== 'string') {
      throw new LoungeValidationError('Field "emuXUser" must be a string when provided');
    }
    const trimmed = candidate['emuXUser'].trim();
    if (trimmed.length > 0) {
      if (!SAFE_EMU_X_USER_PATTERN.test(trimmed)) {
        throw new LoungeValidationError('Field "emuXUser" contains unsupported characters');
      }
      emuXUser = trimmed;
    }
  }

  return {
    redirectUri,
    ...(emuXUser ? { emuXUser } : {}),
  };
}

/**
 * Parses and validates a PKCE callback exchange request (`code` + CSRF `state`) at the trust boundary.
 * PKCE `codeVerifier` and `redirectUri` are never accepted from client payloads; they are restored
 * strictly from the server-sealed `HttpOnly` cookie.
 *
 * @throws LoungeValidationError When `code` or `state` is missing or exceeds maximum bounds.
 */
export function parseAndValidatePkceExchangeRequest(raw: unknown): LoungeXOAuth2ExchangeRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Invalid X OAuth 2.0 exchange payload');
  }
  const candidate = raw as Record<string, unknown>;
  const code = typeof candidate['code'] === 'string' ? candidate['code'].trim() : '';
  if (!code || code.length > MAX_OAUTH2_CODE_LENGTH) {
    throw new LoungeValidationError('Field "code" must be a non-empty authorization code');
  }
  const state = typeof candidate['state'] === 'string' ? candidate['state'].trim() : '';
  if (!state || state.length > MAX_OAUTH2_STATE_LENGTH) {
    throw new LoungeValidationError('Field "state" must be a non-empty CSRF state token');
  }

  return { code, state };
}

/**
 * Parses and validates an incoming X-linked login payload at the trust boundary.
 *
 * @throws LoungeValidationError When payload is non-object or missing a non-empty `idToken`.
 */
export function parseAndValidateLoginRequest(raw: unknown): LoungeLoginRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Invalid login request payload');
  }
  const candidate = raw as Record<string, unknown>;
  const idToken = typeof candidate['idToken'] === 'string' ? candidate['idToken'].trim() : '';
  if (!idToken) {
    throw new LoungeValidationError('Invalid login request payload');
  }
  const rawOAuth = candidate['xOAuthCode'];
  if (rawOAuth !== undefined && typeof rawOAuth !== 'string') {
    throw new LoungeValidationError('Field "xOAuthCode" must be a string when provided');
  }
  const xOAuthCode = typeof rawOAuth === 'string' && rawOAuth.trim() ? rawOAuth.trim() : undefined;
  return {
    idToken,
    ...(xOAuthCode ? { xOAuthCode } : {}),
  };
}

/**
 * Parses and validates an incoming X-linked sign-up payload at the trust boundary.
 *
 * @throws LoungeValidationError When payload tokens or scroll-gated consent terms are invalid.
 */
export function parseAndValidateSignUpRequest(
  raw: unknown,
  requiredVersion?: number,
  options: { readonly requireNonEeaEligibility?: boolean } = {},
): LoungeSignUpRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Invalid sign-up request payload');
  }
  const candidate = raw as Record<string, unknown>;
  const idToken = typeof candidate['idToken'] === 'string' ? candidate['idToken'].trim() : '';
  if (!idToken) {
    throw new LoungeValidationError('Field "idToken" is required');
  }
  const rawOAuth = candidate['xOAuthCode'];
  if (rawOAuth !== undefined && typeof rawOAuth !== 'string') {
    throw new LoungeValidationError('Field "xOAuthCode" must be a string when provided');
  }
  const xOAuthCode = typeof rawOAuth === 'string' && rawOAuth.trim() ? rawOAuth.trim() : undefined;
  const disclaimerConsent = parseAndValidateSignUpConsent(
    candidate['disclaimerConsent'],
    requiredVersion,
    options,
  );
  const language: LoungeLanguage | undefined =
    candidate['language'] !== undefined
      ? parseSupportedLoungeLanguage(candidate['language'])
      : undefined;
  const timezone: string | undefined =
    candidate['timezone'] !== undefined
      ? parseValidIanaTimezone(candidate['timezone'])
      : undefined;

  return {
    idToken,
    ...(xOAuthCode ? { xOAuthCode } : {}),
    disclaimerConsent,
    ...(language ? { language } : {}),
    ...(timezone ? { timezone } : {}),
  };
}
