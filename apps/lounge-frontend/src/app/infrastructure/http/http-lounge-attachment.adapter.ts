import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { LoungeAttachmentPort } from '../../core/ports/lounge-attachment.port';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

/**
 * HTTP adapter streaming private user attachment thumbnails via authenticated BFF requests
 * (`Authorization: Bearer` is automatically attached by `loungeAuthInterceptor`).
 */
@Injectable({ providedIn: 'root' })
export class HttpLoungeAttachmentAdapter extends LoungeAttachmentPort {
  private readonly http = inject(HttpClient);
  private readonly loungeHttp = inject(LoungeHttpClientHelper);
  private readonly apiBaseUrl = environment.apiBaseUrl;

  public async fetchAttachmentBlob(attachmentId: string): Promise<Blob> {
    const cleanId = attachmentId.trim();
    try {
      return await firstValueFrom(
        this.http.get(`${this.apiBaseUrl}/attachments/${encodeURIComponent(cleanId)}/image`, {
          responseType: 'blob',
        }),
      );
    } catch (error) {
      throw this.loungeHttp.mapHttpError(error);
    }
  }
}
