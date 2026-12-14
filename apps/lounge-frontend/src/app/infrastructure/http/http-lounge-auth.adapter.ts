import { Injectable, inject } from '@angular/core';
import type {
  LoungeAuthSessionDto,
  LoungeLoginRequestDto,
  LoungeSignUpRequestDto,
  LoungeXOAuth2AuthorizeRequestDto,
  LoungeXOAuth2AuthorizeResponseDto,
  LoungeXOAuth2ExchangeRequestDto,
  LoungeXOAuth2ExchangeResponseDto,
} from '@rebecca/types';
import { LoungeClientApiError } from '../../core/errors/lounge-client.errors';
import { LoungeAuthPort } from '../../core/ports/lounge-auth.port';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

/**
 * Thin HTTP transport adapter implementing `LoungeAuthPort` without Firebase SDK orchestration
 * or business disclaimer validation (handled in `core/`).
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeAuthAdapter extends LoungeAuthPort {
  private readonly httpHelper = inject(LoungeHttpClientHelper);

  /** @inheritdoc */
  public async getCurrentSession(): Promise<LoungeAuthSessionDto | null> {
    return null;
  }

  /** @inheritdoc */
  public async startXOAuth2Authorize(
    request: LoungeXOAuth2AuthorizeRequestDto,
  ): Promise<LoungeXOAuth2AuthorizeResponseDto> {
    const trimmedEmuUser = request.emuXUser?.trim();
    return this.httpHelper.post<LoungeXOAuth2AuthorizeResponseDto>('/auth/x/authorize', {
      redirectUri: request.redirectUri.trim(),
      ...(trimmedEmuUser ? { emuXUser: trimmedEmuUser } : {}),
    });
  }

  /** @inheritdoc */
  public async exchangeXOAuth2Code(
    request: LoungeXOAuth2ExchangeRequestDto,
  ): Promise<LoungeXOAuth2ExchangeResponseDto> {
    return this.httpHelper.post<LoungeXOAuth2ExchangeResponseDto>('/auth/x/exchange', {
      code: request.code.trim(),
      state: request.state.trim(),
    });
  }

  /** @inheritdoc */
  public async loginWithX(request: LoungeLoginRequestDto): Promise<LoungeAuthSessionDto> {
    const idToken = request.idToken.trim();
    if (!idToken) {
      throw new LoungeClientApiError(401, 'Authentication token is required');
    }
    const trimmedOAuth = request.xOAuthCode?.trim();
    return this.httpHelper.post<LoungeAuthSessionDto>('/auth/login', {
      idToken,
      ...(trimmedOAuth ? { xOAuthCode: trimmedOAuth } : {}),
    });
  }

  /** @inheritdoc */
  public async signUpWithX(request: LoungeSignUpRequestDto): Promise<LoungeAuthSessionDto> {
    const idToken = request.idToken.trim();
    if (!idToken) {
      throw new LoungeClientApiError(401, 'Authentication token is required');
    }
    const trimmedOAuth = request.xOAuthCode?.trim();
    return this.httpHelper.post<LoungeAuthSessionDto>('/auth/signup', {
      ...request,
      idToken,
      ...(trimmedOAuth ? { xOAuthCode: trimmedOAuth } : {}),
    });
  }

  /** @inheritdoc */
  public async logout(): Promise<void> {
    await this.httpHelper.post<unknown>('/auth/logout', {});
  }
}
