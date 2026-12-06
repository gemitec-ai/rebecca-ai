import type { LoungeXOAuth2ExchangeRequestDto } from '@rebecca/types';
import { LoungeAuthError, LoungeHttpError } from '../../../utils/errors';
import type { ILoungeXOAuth2Port, LoungeXOAuth2Profile } from '../ports/loungeXOAuth2.port';

const X_OAUTH2_TOKEN_ENDPOINT = 'https://api.x.com/2/oauth2/token';
const X_USERS_ME_ENDPOINT = 'https://api.x.com/2/users/me?user.fields=profile_image_url,name,username';
const X_REQUEST_TIMEOUT_MS = 10_000;
const FALLBACK_AVATAR_PATH = 'assets/gemitec_icon.svg';
const X_USER_ID_PATTERN = /^[0-9]{1,32}$/;
const X_USERNAME_PATTERN = /^[A-Za-z0-9_]{1,30}$/;

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function sanitizeAvatarUrl(raw: unknown): string {
  const candidate = readNonEmptyString(raw);
  if (!candidate) {
    return FALLBACK_AVATAR_PATH;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed profile_image_url safely and fall back to default crest.
  }
  return FALLBACK_AVATAR_PATH;
}

/**
 * HTTP adapter implementing X OAuth 2.0 Confidential Client PKCE authorization code exchange
 * and read-only user identity lookup (`GET /2/users/me`) via Node native `fetch`.
 */
export class XOAuth2HttpAdapter implements ILoungeXOAuth2Port {
  private readonly basicAuthHeader: string;

  constructor(clientId: string, clientSecret: string) {
    const trimmedId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    if (!trimmedId || !trimmedSecret) {
      throw new Error('XOAuth2HttpAdapter requires non-empty clientId and clientSecret');
    }
    const encodedCredentials = Buffer.from(`${trimmedId}:${trimmedSecret}`, 'utf8').toString('base64');
    this.basicAuthHeader = `Basic ${encodedCredentials}`;
  }

  /** @inheritdoc */
  public async exchangeCodeForProfile(
    input: LoungeXOAuth2ExchangeRequestDto,
  ): Promise<LoungeXOAuth2Profile> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    });

    let tokenResponse: Response;
    try {
      tokenResponse = await fetch(X_OAUTH2_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: this.basicAuthHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(X_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new LoungeHttpError(502, 'Failed to exchange X OAuth 2.0 authorization code', {
        cause: err,
      });
    }

    if (tokenResponse.status === 400 || tokenResponse.status === 401) {
      throw new LoungeAuthError(401, 'X OAuth 2.0 authorization code exchange failed');
    }
    if (!tokenResponse.ok) {
      throw new LoungeHttpError(502, `X OAuth 2.0 token endpoint returned HTTP ${tokenResponse.status}`);
    }

    let tokenJson: unknown;
    try {
      tokenJson = await tokenResponse.json();
    } catch (err) {
      throw new LoungeHttpError(502, 'Malformed JSON response from X OAuth 2.0 token endpoint', {
        cause: err,
      });
    }

    const tokenRecord =
      typeof tokenJson === 'object' && tokenJson !== null ? (tokenJson as Record<string, unknown>) : null;
    const accessToken = tokenRecord ? readNonEmptyString(tokenRecord['access_token']) : undefined;
    if (!accessToken) {
      throw new LoungeHttpError(502, 'X OAuth 2.0 token response omitted access_token');
    }

    let profileResponse: Response;
    try {
      profileResponse = await fetch(X_USERS_ME_ENDPOINT, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(X_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new LoungeHttpError(502, 'Failed to verify X account profile', { cause: err });
    }

    if (profileResponse.status === 401) {
      throw new LoungeAuthError(401, 'X OAuth 2.0 access token rejected by user profile endpoint');
    }
    if (!profileResponse.ok) {
      throw new LoungeHttpError(502, 'Failed to verify X account profile');
    }

    let profileJson: unknown;
    try {
      profileJson = await profileResponse.json();
    } catch (err) {
      throw new LoungeHttpError(502, 'Failed to verify X account profile', { cause: err });
    }

    const rootRecord =
      typeof profileJson === 'object' && profileJson !== null
        ? (profileJson as Record<string, unknown>)
        : null;
    const rawData = rootRecord?.['data'];
    const dataRecord =
      typeof rawData === 'object' && rawData !== null ? (rawData as Record<string, unknown>) : null;
    const xUserId = dataRecord ? readNonEmptyString(dataRecord['id']) : undefined;
    const username = dataRecord ? readNonEmptyString(dataRecord['username']) : undefined;
    if (
      !xUserId ||
      !username ||
      !X_USER_ID_PATTERN.test(xUserId) ||
      !X_USERNAME_PATTERN.test(username)
    ) {
      throw new LoungeHttpError(502, 'Failed to verify X account profile');
    }

    const displayName = readNonEmptyString(dataRecord?.['name']) ?? username;
    const avatarUrl = sanitizeAvatarUrl(dataRecord?.['profile_image_url']);

    return {
      xUserId,
      username,
      name: displayName,
      avatarUrl,
    };
  }
}
