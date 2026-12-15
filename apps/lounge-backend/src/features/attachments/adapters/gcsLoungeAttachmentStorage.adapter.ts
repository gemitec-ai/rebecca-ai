import { Storage, type Bucket } from '@google-cloud/storage';
import type { ILoungeAttachmentStoragePort } from '../ports/loungeAttachmentStorage.port';

interface CachedAttachmentEntry {
  readonly buffer: Buffer;
  readonly expireAtMs: number;
}

/**
 * Bounded per-process LRU memory cache partitioning cached WebP bytes strictly by `${uid}:${attachmentId}`
 * with explicit expiration enforcement (`expireAtMs`) so cache hits never leak objects across tenants
 * or survive past retention expiry.
 */
export class LoungeAttachmentMemoryCache {
  private readonly entries = new Map<string, CachedAttachmentEntry>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number = 128,
    private readonly maxTotalBytes: number = 12 * 1024 * 1024,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private buildCompositeKey(uid: string, attachmentId: string): string {
    const cleanUid = uid.trim();
    const cleanId = attachmentId.trim();
    if (!cleanUid || !cleanId) {
      throw new Error('Attachment cache key requires non-empty uid and attachmentId');
    }
    return `${cleanUid}:${cleanId}`;
  }

  /**
   * Retrieves unexpired cached bytes for `(uid, attachmentId)` while refreshing LRU recency,
   * evicting and returning `null` if missing or expired.
   */
  public get(uid: string, attachmentId: string): Buffer | null {
    const key = this.buildCompositeKey(uid, attachmentId);
    const hit = this.entries.get(key);
    if (!hit) {
      return null;
    }
    if (this.now() >= hit.expireAtMs) {
      this.totalBytes -= hit.buffer.length;
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.buffer;
  }

  /**
   * Inserts or replaces cached bytes under `(uid, attachmentId)` with explicit `expireAtMs` TTL,
   * skipping already-expired entries and evicting oldest entries above limits.
   */
  public set(uid: string, attachmentId: string, buffer: Buffer, expireAtMs: number): void {
    const key = this.buildCompositeKey(uid, attachmentId);
    if (!Number.isFinite(expireAtMs) || expireAtMs <= this.now()) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.buffer.length;
      this.entries.delete(key);
    }
    if (buffer.length > this.maxTotalBytes) {
      return;
    }
    this.entries.set(key, { buffer, expireAtMs });
    this.totalBytes += buffer.length;
    this.evictIfNeeded();
  }

  /** Evicts a single cached `(uid, attachmentId)` entry. */
  public delete(uid: string, attachmentId: string): void {
    const key = this.buildCompositeKey(uid, attachmentId);
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.buffer.length;
      this.entries.delete(key);
    }
  }

  /** Purges all cached attachments belonging to `uid` (used during account deletion). */
  public clearForUid(uid: string): void {
    const prefix = `${uid.trim()}:`;
    if (prefix === ':') {
      return;
    }
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        this.totalBytes -= entry.buffer.length;
        this.entries.delete(key);
      }
    }
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxTotalBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) {
        break;
      }
      const oldestEntry = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldestEntry) {
        this.totalBytes -= oldestEntry.buffer.length;
      }
    }
  }
}

/**
 * Private Google Cloud Storage adapter for normalized user attachment WebP thumbnails.
 * Objects inherit Uniform Bucket-Level Access and `no-store` metadata without signed/public URLs.
 */
export class GcsLoungeAttachmentStorageAdapter implements ILoungeAttachmentStoragePort {
  private readonly bucket: Bucket;

  constructor(
    bucketName: string,
    storageClient: Storage = new Storage(),
  ) {
    const normalized = bucketName.trim();
    if (!normalized) {
      throw new Error('GCS attachment bucket name must not be empty');
    }
    this.bucket = storageClient.bucket(normalized);
  }

  /** Saves WebP object bytes into private GCS storage. */
  public async saveWebpObject(gcsPath: string, buffer: Buffer): Promise<void> {
    try {
      await this.bucket.file(gcsPath).save(buffer, {
        resumable: false,
        metadata: {
          contentType: 'image/webp',
          cacheControl: 'private, no-store',
        },
      });
    } catch (err) {
      throw new Error(`Failed to save Lounge attachment object "${gcsPath}" to GCS`, {
        cause: err,
      });
    }
  }

  /** Downloads WebP object bytes from private GCS storage, or returns `null` on HTTP 404. */
  public async readWebpObject(gcsPath: string): Promise<Buffer | null> {
    try {
      const [contents] = await this.bucket.file(gcsPath).download();
      return contents;
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 404) {
        return null;
      }
      throw new Error(`Failed to read Lounge attachment object "${gcsPath}" from GCS`, {
        cause: err,
      });
    }
  }

  /** Deletes an attachment object idempotently, ignoring missing objects. */
  public async deleteObject(gcsPath: string): Promise<void> {
    try {
      await this.bucket.file(gcsPath).delete({ ignoreNotFound: true });
    } catch (err) {
      throw new Error(`Failed to delete Lounge attachment object "${gcsPath}" from GCS`, {
        cause: err,
      });
    }
  }

  /** Deletes all GCS objects matching a user prefix during account deletion. */
  public async deletePrefix(prefix: string): Promise<void> {
    try {
      await this.bucket.deleteFiles({ prefix, force: true });
    } catch (err) {
      throw new Error(`Failed to purge Lounge attachment prefix "${prefix}" from GCS`, {
        cause: err,
      });
    }
  }
}

/**
 * In-memory attachment object store for local emulator development and unit tests without GCS credentials.
 */
export class InMemoryLoungeAttachmentStorageAdapter implements ILoungeAttachmentStoragePort {
  private readonly store = new Map<string, Buffer>();

  public async saveWebpObject(gcsPath: string, buffer: Buffer): Promise<void> {
    this.store.set(gcsPath, Buffer.from(buffer));
  }

  public async readWebpObject(gcsPath: string): Promise<Buffer | null> {
    const found = this.store.get(gcsPath);
    return found ? Buffer.from(found) : null;
  }

  public async deleteObject(gcsPath: string): Promise<void> {
    this.store.delete(gcsPath);
  }

  public async deletePrefix(prefix: string): Promise<void> {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }
}
