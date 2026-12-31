import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { firstValueFrom, type Observable } from 'rxjs';
import type {
  LoungeAdminAnnouncementItemDto,
  LoungeAdminAnnouncementListResponseDto,
  LoungeAdminSignupCapSettingsDto,
  LoungeAdminSuspendRequestDto,
  LoungeAdminUnsuspendRequestDto,
  LoungeAdminUserDetailDto,
  LoungeAdminUserListResponseDto,
  LoungeCreateAnnouncementRequestDto,
  LoungeTranslateAnnouncementRequestDto,
  LoungeTranslateAnnouncementResponseDto,
  LoungeUpdateAnnouncementRequestDto,
  UpdateLoungeAdminSignupCapRequestDto,
} from '@rebecca/types';
import { environment } from '../../../environments/environment';
import {
  LoungeAdminError,
  type LoungeAdminErrorCode,
  type LoungeAdminRepository,
  type LoungeAdminUserQuery,
} from '../../core/ports/lounge-admin.repository';

function mapHttpStatusToErrorCode(status: number): LoungeAdminErrorCode {
  if (status === 429) {
    return 'RATE_LIMITED';
  }
  if (status === 503) {
    return 'SERVICE_UNAVAILABLE';
  }
  if (status === 504) {
    return 'TIMEOUT';
  }
  return 'UNKNOWN';
}

/**
 * HTTP adapter implementing `LoungeAdminRepository` against `/api/v1/lounge/*`.
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeAdminRepository implements LoungeAdminRepository {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${environment.apiUrl}/lounge`;

  private async executeRequest<T>(obs$: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(obs$);
    } catch (err) {
      if (err instanceof HttpErrorResponse) {
        const code = mapHttpStatusToErrorCode(err.status);
        throw new LoungeAdminError(
          `Lounge admin request failed with status ${err.status}`,
          err.status,
          code,
          { cause: err },
        );
      }
      throw err;
    }
  }

  /** @inheritdoc */
  public getSignupCapSettings(): Promise<LoungeAdminSignupCapSettingsDto> {
    return this.executeRequest(
      this.http.get<LoungeAdminSignupCapSettingsDto>(`${this.baseUrl}/settings/signup-cap`),
    );
  }

  /** @inheritdoc */
  public updateSignupCapSettings(
    payload: UpdateLoungeAdminSignupCapRequestDto,
  ): Promise<LoungeAdminSignupCapSettingsDto> {
    return this.executeRequest(
      this.http.patch<LoungeAdminSignupCapSettingsDto>(
        `${this.baseUrl}/settings/signup-cap`,
        payload,
      ),
    );
  }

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
    return this.executeRequest(
      this.http.get<LoungeAdminUserListResponseDto>(`${this.baseUrl}/users`, { params }),
    );
  }

  /** @inheritdoc */
  public getUserDetail(uid: string): Promise<LoungeAdminUserDetailDto> {
    return this.executeRequest(
      this.http.get<LoungeAdminUserDetailDto>(`${this.baseUrl}/users/${encodeURIComponent(uid)}`),
    );
  }

  /** @inheritdoc */
  public suspendUser(
    uid: string,
    payload: LoungeAdminSuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto> {
    return this.executeRequest(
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
    return this.executeRequest(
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
    return this.executeRequest(
      this.http.get<LoungeAdminAnnouncementListResponseDto>(`${this.baseUrl}/announcements`, {
        params,
      }),
    );
  }

  /** @inheritdoc */
  public createAnnouncement(
    payload: LoungeCreateAnnouncementRequestDto,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    return this.executeRequest(
      this.http.post<LoungeAdminAnnouncementItemDto>(`${this.baseUrl}/announcements`, payload),
    );
  }

  /** @inheritdoc */
  public translateAnnouncement(
    payload: LoungeTranslateAnnouncementRequestDto,
  ): Promise<LoungeTranslateAnnouncementResponseDto> {
    return this.executeRequest(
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
    return this.executeRequest(
      this.http.patch<LoungeAdminAnnouncementItemDto>(
        `${this.baseUrl}/announcements/${encodeURIComponent(id)}`,
        payload,
      ),
    );
  }

  /** @inheritdoc */
  public async deleteAnnouncement(id: string): Promise<void> {
    await this.executeRequest(
      this.http.delete(`${this.baseUrl}/announcements/${encodeURIComponent(id)}`),
    );
  }
}
