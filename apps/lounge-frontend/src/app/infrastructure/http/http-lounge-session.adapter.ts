import { Injectable, inject } from '@angular/core';
import type {
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungePaginationQueryDto,
  LoungeSendMessageRequestDto,
  LoungeSendMessageResponseDto,
  LoungeSession,
} from '@rebecca/types';
import { LoungeSessionPort } from '../../core/ports/lounge-session.port';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

/**
 * Thin HTTP transport adapter implementing `LoungeSessionPort`.
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeSessionAdapter extends LoungeSessionPort {
  private readonly httpHelper = inject(LoungeHttpClientHelper);

  /** @inheritdoc */
  public getSession(): Promise<LoungeSession> {
    return this.httpHelper.get<LoungeSession>('/session');
  }

  /** @inheritdoc */
  public listMessages(query?: LoungePaginationQueryDto): Promise<LoungeMessageListResponseDto> {
    return this.httpHelper.get<LoungeMessageListResponseDto>('/session/messages', {
      params: this.httpHelper.buildPaginationParams(query),
    });
  }

  /** @inheritdoc */
  public sendMessage(
    request: LoungeSendMessageRequestDto,
    attachmentFile?: File,
  ): Promise<LoungeSendMessageResponseDto> {
    if (attachmentFile) {
      const formData = new FormData();
      formData.append('content', request.content);
      formData.append('image', attachmentFile, attachmentFile.name);
      return this.httpHelper.post<LoungeSendMessageResponseDto>('/session/messages', formData);
    }
    return this.httpHelper.post<LoungeSendMessageResponseDto>('/session/messages', {
      content: request.content,
    });
  }

  /** @inheritdoc */
  public deleteMessage(messageId: string): Promise<LoungeMessage> {
    return this.httpHelper.delete<LoungeMessage>(
      `/session/messages/${encodeURIComponent(messageId)}`,
    );
  }
}
