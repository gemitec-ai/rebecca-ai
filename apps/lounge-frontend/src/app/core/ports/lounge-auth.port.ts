import type {
  LoungeAuthSessionDto,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2ExchangeRequestDto,
  LoungeXOAuth2ExchangeResponseDto,
} from '@rebecca/types';

/**
 * Hexagonal port abstracting X-linked Private Lounge authentication and disclaimer sign-up.
 */
export abstract class LoungeAuthPort {
  /** Restores the active authenticated Private Lounge session if present. */
  public abstract getCurrentSession(): Promise<LoungeAuthSessionDto | null>;
  /** Exchanges an X OAuth 2.0 PKCE authorization code for a Firebase Custom Token. */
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
