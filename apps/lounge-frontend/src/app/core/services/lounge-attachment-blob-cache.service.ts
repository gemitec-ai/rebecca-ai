import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import { LoungeAttachmentPort } from '../ports/lounge-attachment.port';

const DEFAULT_MAX_CACHED_ATTACHMENT_BLOBS = 64;

/**
 * Session-scoped bounded LRU memory cache managing `URL.createObjectURL` handles for authenticated
 * BFF attachment blobs, deduplicating concurrent fetches, invalidating in-flight requests across
 * session resets, and revoking all object URLs on sign-out/withdrawal.
 */
@Injectable({ providedIn: 'root' })
export class LoungeAttachmentBlobCacheService implements OnDestroy {
  private readonly attachmentPort = inject(LoungeAttachmentPort);
  private readonly maxEntries = DEFAULT_MAX_CACHED_ATTACHMENT_BLOBS;
  private readonly urlByAttachmentId = new Map<string, string>();
  private readonly inFlightById = new Map<string, Promise<string>>();
  private readonly generationById = new Map<string, number>();
  private readonly generation = signal(0);

  /** Returns the monotonic cache session generation incremented on every `revokeAll()`. */
  public currentGeneration(): number {
    return this.generation();
  }

  /**
   * Resolves a session-scoped `blob:` ObjectURL for `attachmentId`, fetching via the BFF port
   * on cache miss and coalescing duplicate concurrent lookups.
   */
  public getOrFetchObjectUrl(attachmentId: string): Promise<string> {
    const cleanId = attachmentId.trim();
    const cached = this.urlByAttachmentId.get(cleanId);
    if (cached) {
      this.urlByAttachmentId.delete(cleanId);
      this.urlByAttachmentId.set(cleanId, cached);
      return Promise.resolve(cached);
    }

    const pending = this.inFlightById.get(cleanId);
    if (pending) {
      return pending;
    }

    const capturedGeneration = this.generation();
    const capturedEntryGeneration = this.generationById.get(cleanId) ?? 0;
    const requestPromise = this.attachmentPort
      .fetchAttachmentBlob(cleanId)
      .then((blob) => {
        if (
          this.generation() !== capturedGeneration ||
          (this.generationById.get(cleanId) ?? 0) !== capturedEntryGeneration
        ) {
          throw new Error('Attachment blob cache was invalidated before fetch completed');
        }
        const objectUrl = URL.createObjectURL(blob);
        const existing = this.urlByAttachmentId.get(cleanId);
        if (existing) {
          URL.revokeObjectURL(existing);
          this.urlByAttachmentId.delete(cleanId);
        }
        this.urlByAttachmentId.set(cleanId, objectUrl);
        this.evictIfNeeded();
        return objectUrl;
      })
      .finally(() => {
        if (this.inFlightById.get(cleanId) === requestPromise) {
          this.inFlightById.delete(cleanId);
        }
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
      this.urlByAttachmentId.delete(cleanId);
    }
    const objectUrl = URL.createObjectURL(blob);
    this.urlByAttachmentId.set(cleanId, objectUrl);
    this.evictIfNeeded();
    return objectUrl;
  }

  /**
   * Revokes and evicts a single cached `ObjectURL` entry and bumps its per-ID generation counter
   * so any in-flight download for `attachmentId` cannot repopulate the cache after invalidation.
   */
  public invalidate(attachmentId: string): void {
    const cleanId = attachmentId.trim();
    if (!cleanId) {
      return;
    }
    this.generationById.set(cleanId, (this.generationById.get(cleanId) ?? 0) + 1);
    this.inFlightById.delete(cleanId);
    const existing = this.urlByAttachmentId.get(cleanId);
    if (!existing) {
      return;
    }
    URL.revokeObjectURL(existing);
    this.urlByAttachmentId.delete(cleanId);
  }

  /** Revokes all cached `ObjectURL` handles and invalidates in-flight fetches on logout/withdrawal. */
  public revokeAll(): void {
    this.generation.update((n) => n + 1);
    for (const objectUrl of this.urlByAttachmentId.values()) {
      URL.revokeObjectURL(objectUrl);
    }
    this.urlByAttachmentId.clear();
    this.inFlightById.clear();
    this.generationById.clear();
  }

  public ngOnDestroy(): void {
    this.revokeAll();
  }

  private evictIfNeeded(): void {
    while (this.urlByAttachmentId.size > this.maxEntries) {
      const oldest = this.urlByAttachmentId.entries().next().value;
      if (!oldest) {
        break;
      }
      const [oldestKey, oldestUrl] = oldest;
      this.urlByAttachmentId.delete(oldestKey);
      URL.revokeObjectURL(oldestUrl);
    }
  }
}
