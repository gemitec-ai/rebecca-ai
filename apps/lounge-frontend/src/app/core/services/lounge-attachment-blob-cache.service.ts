import { Injectable, OnDestroy, inject } from '@angular/core';
import { LoungeAttachmentPort } from '../ports/lounge-attachment.port';

/**
 * Session-scoped memory cache managing `URL.createObjectURL` handles for authenticated BFF
 * attachment blobs, deduplicating concurrent fetches and revoking object URLs on sign-out/withdrawal.
 */
@Injectable({ providedIn: 'root' })
export class LoungeAttachmentBlobCacheService implements OnDestroy {
  private readonly attachmentPort = inject(LoungeAttachmentPort);
  private readonly urlByAttachmentId = new Map<string, string>();
  private readonly inFlightById = new Map<string, Promise<string>>();

  /**
   * Resolves a session-scoped `blob:` ObjectURL for `attachmentId`, fetching via the BFF port
   * on cache miss and coalescing duplicate concurrent lookups.
   */
  public getOrFetchObjectUrl(attachmentId: string): Promise<string> {
    const cleanId = attachmentId.trim();
    const cached = this.urlByAttachmentId.get(cleanId);
    if (cached) {
      return Promise.resolve(cached);
    }

    const pending = this.inFlightById.get(cleanId);
    if (pending) {
      return pending;
    }

    const requestPromise = this.attachmentPort
      .fetchAttachmentBlob(cleanId)
      .then((blob) => {
        const objectUrl = URL.createObjectURL(blob);
        const existing = this.urlByAttachmentId.get(cleanId);
        if (existing) {
          URL.revokeObjectURL(existing);
        }
        this.urlByAttachmentId.set(cleanId, objectUrl);
        return objectUrl;
      })
      .finally(() => {
        this.inFlightById.delete(cleanId);
      });

    this.inFlightById.set(cleanId, requestPromise);
    return requestPromise;
  }

  /** Stores an immediately available locally selected `Blob`/`File` as a cached `ObjectURL`. */
  public prime(attachmentId: string, blob: Blob): string {
    const cleanId = attachmentId.trim();
    const prev = this.urlByAttachmentId.get(cleanId);
    if (prev) {
      URL.revokeObjectURL(prev);
    }
    const objectUrl = URL.createObjectURL(blob);
    this.urlByAttachmentId.set(cleanId, objectUrl);
    return objectUrl;
  }

  /** Revokes all cached `ObjectURL` handles to prevent memory leaks and stale cross-account renders. */
  public revokeAll(): void {
    for (const objectUrl of this.urlByAttachmentId.values()) {
      URL.revokeObjectURL(objectUrl);
    }
    this.urlByAttachmentId.clear();
    this.inFlightById.clear();
  }

  public ngOnDestroy(): void {
    this.revokeAll();
  }
}
