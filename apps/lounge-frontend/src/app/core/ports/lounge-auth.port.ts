import type {
  LoungeAuthSessionDto,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2AuthorizeRequestDto,
  LoungeXOAuth2AuthorizeResponseDto,
  LoungeXOAuth2ExchangeRequestDto,
  LoungeXOAuth2ExchangeResponseDto,
} from '@rebecca/types';

/**
 * Hexagonal port abstracting X-linked Private Lounge authentication and disclaimer sign-up.
 */
export abstract class LoungeAuthPort {
  /** Restores the active authenticated Private Lounge session if present. */
  public abstract getCurrentSession(): Promise<LoungeAuthSessionDto | null>;
  /** Initiates BFF-managed X OAuth 2.0 PKCE authorization (server seals PKCE state in `HttpOnly` cookie). */
  public abstract startXOAuth2Authorize(
    request: LoungeXOAuth2AuthorizeRequestDto,
  ): Promise<LoungeXOAuth2AuthorizeResponseDto>;
  /** Exchanges an X OAuth 2.0 callback code and CSRF state paired with the `HttpOnly` PKCE cookie. */
  public abstract exchangeXOAuth2Code(
    request: LoungeXOAuth2ExchangeRequestDto,
  ): Promise<LoungeXOAuth2ExchangeResponseDto>;
  /** Signs in an existing Private Lounge user linked via X OAuth. */
  public abstract loginWithX(request: LoungeLoginRequestDto): Promise<LoungeAuthSessionDto>;
  /** Registers a new X-linked user after scroll-verified legal disclaimer acceptance. */
  public abstract signUpWithX(request: LoungeSignUpRequestDto): Promise<LoungeAuthSessionDto>;
  /** Terminates the active Private Lounge session. */
  public abstract logout(): Promise<void>;
}
