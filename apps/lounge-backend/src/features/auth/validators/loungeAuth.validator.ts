import type {
  LoungeLanguage,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2ExchangeRequestDto,
} from '@rebecca/types';
import { parseAndValidateSignUpConsent } from '../../../domain/loungeUser.domain';
import { LoungeValidationError } from '../../../utils/errors';
import { parseSupportedLoungeLanguage, parseValidIanaTimezone } from '../../../utils/locale';

const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_OAUTH2_CODE_LENGTH = 512;
const EXPECTED_XOAUTH2_CALLBACK_PATH = '/auth/x/callback';

/**
 * Validates that a candidate OAuth 2.0 `redirectUri` points strictly to `/auth/x/callback` on an
 * allowlisted origin without query parameters, hash fragments, or embedded URL credentials.
 *
 * @throws LoungeValidationError When `redirectUri` violates OAuth 2.0 callback origin/path constraints.
 */
export function parseAndValidateXOAuth2CallbackUri(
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
 * Parses and validates an X OAuth 2.0 PKCE code exchange request at the trust boundary.
 * Enforces RFC 7636 `code_verifier` format and strict allowlist verification on `redirectUri`
 * (`origin` must be in `allowedOrigins` and `pathname === '/auth/x/callback'`).
 *
 * @throws LoungeValidationError When code, PKCE verifier, or redirectUri fails validation.
 */
export function parseAndValidateXOAuth2ExchangeRequest(
  raw: unknown,
  allowedOrigins: readonly string[],
): LoungeXOAuth2ExchangeRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Invalid X OAuth 2.0 exchange payload');
  }
  const candidate = raw as Record<string, unknown>;
  const code = typeof candidate['code'] === 'string' ? candidate['code'].trim() : '';
  if (!code || code.length > MAX_OAUTH2_CODE_LENGTH) {
    throw new LoungeValidationError('Field "code" must be a non-empty authorization code');
  }
  const codeVerifier =
    typeof candidate['codeVerifier'] === 'string' ? candidate['codeVerifier'].trim() : '';
  if (!PKCE_VERIFIER_PATTERN.test(codeVerifier)) {
    throw new LoungeValidationError('Field "codeVerifier" does not satisfy PKCE RFC 7636 requirements');
  }
  const rawRedirectUri =
    typeof candidate['redirectUri'] === 'string' ? candidate['redirectUri'].trim() : '';
  const redirectUri = parseAndValidateXOAuth2CallbackUri(rawRedirectUri, allowedOrigins);

  return {
    code,
    codeVerifier,
    redirectUri,
  };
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
