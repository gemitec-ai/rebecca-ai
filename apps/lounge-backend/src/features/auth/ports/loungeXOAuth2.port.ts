/**
 * Internal server-side PKCE code exchange parameters resolved from the sealed `HttpOnly` PKCE cookie.
 */
export interface LoungeXOAuth2CodeExchangeInput {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

/**
 * Verified public X account profile resolved via OAuth 2.0 `GET /2/users/me`.
 */
export interface LoungeXOAuth2Profile {
  readonly xUserId: string;
  readonly username: string;
  readonly name: string;
  readonly avatarUrl: string;
}

/**
 * Hexagonal port for exchanging an X OAuth 2.0 PKCE authorization code for verified user identity.
 */
export interface ILoungeXOAuth2Port {
  /**
   * Exchanges an authorization `code` and PKCE `codeVerifier` against X OAuth 2.0 token
   * and user profile endpoints and returns the verified user profile.
   *
   * @throws LoungeAuthError When X rejects the authorization code or credentials (`401`).
   * @throws LoungeHttpError When upstream X HTTP requests fail or return malformed responses (`502`).
   */
  exchangeCodeForProfile(input: LoungeXOAuth2CodeExchangeInput): Promise<LoungeXOAuth2Profile>;
}
