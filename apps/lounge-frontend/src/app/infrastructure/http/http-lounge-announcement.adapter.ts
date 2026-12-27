import { Injectable, inject } from '@angular/core';
import type {
  LoungeAnnouncementListResponseDto,
  LoungePaginationQueryDto,
  LoungeUnreadAnnouncementsResponseDto,
} from '@rebecca/types';
import { LoungeAnnouncementPort } from '../../core/ports/lounge-announcement.port';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

/**
 * Thin HTTP transport adapter implementing `LoungeAnnouncementPort`.
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeAnnouncementAdapter extends LoungeAnnouncementPort {
  private readonly httpHelper = inject(LoungeHttpClientHelper);

  /** @inheritdoc */
  public listAnnouncements(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeAnnouncementListResponseDto> {
    return this.httpHelper.get<LoungeAnnouncementListResponseDto>('/announcements', {
      params: this.httpHelper.buildPaginationParams(query),
    });
  }

  /** @inheritdoc */
  public listUnreadAnnouncements(): Promise<LoungeUnreadAnnouncementsResponseDto> {
    return this.httpHelper.get<LoungeUnreadAnnouncementsResponseDto>('/announcements/unread');
  }

  /** @inheritdoc */
  public markRead(announcementId: string): Promise<{ readonly readAt: string }> {
    return this.httpHelper.post<{ readonly readAt: string }>(
      `/announcements/${encodeURIComponent(announcementId.trim())}/read`,
      {},
    );
  }
}
