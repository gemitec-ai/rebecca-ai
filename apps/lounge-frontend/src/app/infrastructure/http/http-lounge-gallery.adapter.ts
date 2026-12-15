import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  LoungeGalleryPort,
  type LoungeGalleryImageSize,
} from '../../core/ports/lounge-gallery.port';
import type { LoungeGalleryListResponseDto, LoungePaginationQueryDto } from '@rebecca/types';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

/**
 * Thin HTTP transport adapter implementing `LoungeGalleryPort`
 * (`Authorization: Bearer` is attached automatically by `loungeAuthInterceptor`).
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeGalleryAdapter extends LoungeGalleryPort {
  private readonly http = inject(HttpClient);
  private readonly httpHelper = inject(LoungeHttpClientHelper);
  private readonly apiBaseUrl = environment.apiBaseUrl;

  /** @inheritdoc */
  public listGallery(query?: LoungePaginationQueryDto): Promise<LoungeGalleryListResponseDto> {
    return this.httpHelper.get<LoungeGalleryListResponseDto>('/gallery', {
      params: this.httpHelper.buildPaginationParams(query),
    });
  }

  /** @inheritdoc */
  public async fetchGalleryImageBlob(
    assetId: string,
    size: LoungeGalleryImageSize,
  ): Promise<Blob> {
    const cleanId = assetId.trim();
    try {
      return await firstValueFrom(
        this.http.get(`${this.apiBaseUrl}/gallery/${encodeURIComponent(cleanId)}/image`, {
          params: { size },
          responseType: 'blob',
        }),
      );
    } catch (error) {
      throw this.httpHelper.mapHttpError(error);
    }
  }
}
