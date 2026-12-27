import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type {
  LoungeAdminAnnouncementItemDto,
  LoungeAdminAnnouncementListResponseDto,
  LoungeAdminSuspendRequestDto,
  LoungeAdminUnsuspendRequestDto,
  LoungeAdminUserDetailDto,
  LoungeAdminUserListResponseDto,
  LoungeCreateAnnouncementRequestDto,
  LoungeTranslateAnnouncementRequestDto,
  LoungeTranslateAnnouncementResponseDto,
  LoungeUpdateAnnouncementRequestDto,
} from '@rebecca/types';
import { environment } from '../../../environments/environment';
import type {
  LoungeAdminRepository,
  LoungeAdminUserQuery,
} from '../../core/ports/lounge-admin.repository';

/**
 * HTTP adapter implementing `LoungeAdminRepository` against `/api/v1/lounge/*`.
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeAdminRepository implements LoungeAdminRepository {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${environment.apiUrl}/lounge`;

  /** @inheritdoc */
  public listUsers(query: LoungeAdminUserQuery): Promise<LoungeAdminUserListResponseDto> {
    let params = new HttpParams()
      .set('page', String(query.page))
      .set('limit', String(query.limit))
      .set('status', query.status)
      .set('tier', query.tier);
    if (query.search?.trim()) {
      params = params.set('search', query.search.trim());
    }
    return firstValueFrom(
      this.http.get<LoungeAdminUserListResponseDto>(`${this.baseUrl}/users`, { params }),
    );
  }

  /** @inheritdoc */
  public getUserDetail(uid: string): Promise<LoungeAdminUserDetailDto> {
    return firstValueFrom(
      this.http.get<LoungeAdminUserDetailDto>(`${this.baseUrl}/users/${encodeURIComponent(uid)}`),
    );
  }

  /** @inheritdoc */
  public suspendUser(
    uid: string,
    payload: LoungeAdminSuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto> {
    return firstValueFrom(
      this.http.post<LoungeAdminUserDetailDto>(
        `${this.baseUrl}/users/${encodeURIComponent(uid)}/suspend`,
        payload,
      ),
    );
  }

  /** @inheritdoc */
  public unsuspendUser(
    uid: string,
    payload: LoungeAdminUnsuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto> {
    return firstValueFrom(
      this.http.post<LoungeAdminUserDetailDto>(
        `${this.baseUrl}/users/${encodeURIComponent(uid)}/unsuspend`,
        payload,
      ),
    );
  }

  /** @inheritdoc */
  public listAnnouncements(
    page: number,
    limit: number,
  ): Promise<LoungeAdminAnnouncementListResponseDto> {
    const params = new HttpParams().set('page', String(page)).set('limit', String(limit));
    return firstValueFrom(
      this.http.get<LoungeAdminAnnouncementListResponseDto>(`${this.baseUrl}/announcements`, {
        params,
      }),
    );
  }

  /** @inheritdoc */
  public createAnnouncement(
    payload: LoungeCreateAnnouncementRequestDto,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    return firstValueFrom(
      this.http.post<LoungeAdminAnnouncementItemDto>(`${this.baseUrl}/announcements`, payload),
    );
  }

  /** @inheritdoc */
  public translateAnnouncement(
    payload: LoungeTranslateAnnouncementRequestDto,
  ): Promise<LoungeTranslateAnnouncementResponseDto> {
    return firstValueFrom(
      this.http.post<LoungeTranslateAnnouncementResponseDto>(
        `${this.baseUrl}/announcements/translate`,
        payload,
      ),
    );
  }

  /** @inheritdoc */
  public updateAnnouncement(
    id: string,
    payload: LoungeUpdateAnnouncementRequestDto,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    return firstValueFrom(
      this.http.patch<LoungeAdminAnnouncementItemDto>(
        `${this.baseUrl}/announcements/${encodeURIComponent(id)}`,
        payload,
      ),
    );
  }

  /** @inheritdoc */
  public async deleteAnnouncement(id: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${this.baseUrl}/announcements/${encodeURIComponent(id)}`),
    );
  }
}
