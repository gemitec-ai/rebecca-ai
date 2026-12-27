import {
  LOUNGE_ATTACHMENT_RETENTION_DAYS,
  LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
  type LoungeAttachmentDoc,
} from '@rebecca/types';
import { requireRegisteredNonDeletingGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
import type {
  LoungeGeoCompliancePolicy,
  ResolvedClientGeo,
} from '../../../utils/clientGeo';
import { LoungeNotFoundError } from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';
import type { ProcessedLoungeAttachment } from '../../../utils/loungeImage.utils';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import type { LoungeAttachmentMemoryCache } from '../adapters/gcsLoungeAttachmentStorage.adapter';
import type { ILoungeAttachmentStoragePort } from '../ports/loungeAttachmentStorage.port';
import type { ILoungeAttachmentRepository } from '../repositories/loungeAttachment.repository';

const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_UID_PATTERN = /[/\\\s\u0000-\u001f\u007f]/;

/**
 * Trims `uid` and returns it only when it is safe to embed in a `lounge-attachments/<uid>/...`
 * object path (non-empty, at most 128 chars, no separators, whitespace, control chars, or `..`).
 * Returns `null` otherwise so callers can fail closed instead of building an unsafe path.
 */
function normalizeSafeAttachmentUid(uid: string): string | null {
  const cleanUid = uid.trim();
  if (!cleanUid || cleanUid.length > 128 || cleanUid.includes('..') || UNSAFE_UID_PATTERN.test(cleanUid)) {
    return null;
  }
  return cleanUid;
}

/** Input parameters for persisting a processed WebP thumbnail and ownership record. */
export interface StoreProcessedAttachmentInput {
  readonly uid: string;
  readonly sessionId: string;
  readonly messageId: string;
  readonly attachmentId: string;
  readonly processed: ProcessedLoungeAttachment;
  readonly nowIso: string;
}

/**
 * Use case contract governing authenticated BFF attachment delivery, persistence, and cascade cleanup.
 */
export interface ILoungeAttachmentUseCase {
  /**
   * Streams WebP thumbnail bytes after verifying active user status, Geo-IP compliance,
   * and strict `uid === attachment.uid` ownership (returning uniform `404` otherwise).
   */
  getAttachmentImage(
    uid: string,
    attachmentId: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<{ readonly buffer: Buffer; readonly mimeType: 'image/webp' }>;
  /** Saves WebP object to GCS, writes 180d-TTL Firestore ownership doc, and primes `(uid, id)` cache. */
  storeProcessedAttachment(input: StoreProcessedAttachmentInput): Promise<LoungeAttachmentDoc>;
  /**
   * Deletes the private GCS WebP object (`ignoreNotFound: true`) and evicts process-local cache
   * without mutating Firestore so message deletion can fail closed prior to committing tombstones.
   */
  deleteAttachmentObject(uid: string, attachmentId: string): Promise<void>;
  /** Best-effort rollback of GCS blob, metadata doc, and cache entry after an interrupted turn. */
  rollbackAttachment(uid: string, attachmentId: string, gcsPath: string): Promise<void>;
  /** Cascades permanent withdrawal deletion across cache, Firestore metadata, and GCS objects. */
  deleteAllUserAttachments(uid: string): Promise<void>;
}

/**
 * Orchestrates 5-layer multi-tenant isolated user image thumbnail storage and BFF proxy delivery.
 */
export class LoungeAttachmentUseCase implements ILoungeAttachmentUseCase {
  constructor(
    private readonly attachmentRepository: ILoungeAttachmentRepository,
    private readonly storagePort: ILoungeAttachmentStoragePort,
    private readonly authRepository: ILoungeAuthRepository,
    private readonly memoryCache: LoungeAttachmentMemoryCache,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
  ) {}

  public async getAttachmentImage(
    uid: string,
    attachmentId: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<{ readonly buffer: Buffer; readonly mimeType: 'image/webp' }> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );

    const cleanUid = normalizeSafeAttachmentUid(uid);
    const trimmedId = attachmentId.trim();
    if (!cleanUid || !ATTACHMENT_ID_PATTERN.test(trimmedId)) {
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    // Always validate Firestore ownership and expiry before consulting process-local cache
    // so deletions performed on another Cloud Run instance invalidate this instance immediately.
    const doc = await this.attachmentRepository.getOwnedAttachment(cleanUid, trimmedId);
    const expireMs = doc ? Date.parse(doc.expireAt) : Number.NaN;
    const expectedGcsPath = `lounge-attachments/${cleanUid}/${trimmedId}.webp`;
    if (
      !doc ||
      doc.gcsPath !== expectedGcsPath ||
      Number.isNaN(expireMs) ||
      expireMs <= Date.now()
    ) {
      this.memoryCache.delete(cleanUid, trimmedId);
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    const cached = this.memoryCache.get(cleanUid, trimmedId);
    if (cached) {
      return { buffer: cached, mimeType: 'image/webp' };
    }

    const buffer = await this.storagePort.readWebpObject(doc.gcsPath);
    if (!buffer) {
      this.memoryCache.delete(cleanUid, trimmedId);
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    this.memoryCache.set(cleanUid, trimmedId, buffer, expireMs);
    return { buffer, mimeType: 'image/webp' };
  }

  public async storeProcessedAttachment(
    input: StoreProcessedAttachmentInput,
  ): Promise<LoungeAttachmentDoc> {
    const cleanUid = normalizeSafeAttachmentUid(input.uid);
    const cleanId = input.attachmentId.trim();
    if (!cleanUid || !ATTACHMENT_ID_PATTERN.test(cleanId)) {
      throw new Error('Invalid uid or attachmentId for attachment persistence');
    }

    const createdMs = Date.parse(input.nowIso);
    const expireMs = createdMs + LOUNGE_ATTACHMENT_RETENTION_DAYS * 86_400_000;
    const gcsPath = `lounge-attachments/${cleanUid}/${cleanId}.webp`;

    const doc: LoungeAttachmentDoc = {
      id: cleanId,
      uid: cleanUid,
      sessionId: input.sessionId,
      messageId: input.messageId,
      gcsPath,
      mimeType: 'image/webp',
      width: input.processed.width,
      height: input.processed.height,
      byteSize: input.processed.byteSize,
      createdAt: input.nowIso,
      expireAt: new Date(expireMs).toISOString(),
    };

    await this.storagePort.saveWebpObject(gcsPath, input.processed.webpBuffer);
    try {
      await this.attachmentRepository.saveAttachmentMetadata(doc);
    } catch (err) {
      await this.storagePort.deleteObject(gcsPath).catch((cleanupErr) => {
        loungeLogger.warn('Failed to clean up orphaned GCS attachment after metadata write failure', {
          uid: cleanUid,
          attachmentId: cleanId,
          reason: toSingleLineLog(cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)),
        });
      });
      throw new Error('Failed to persist Lounge attachment metadata', { cause: err });
    }

    this.memoryCache.set(cleanUid, cleanId, input.processed.webpBuffer, expireMs);
    return doc;
  }

  public async deleteAttachmentObject(uid: string, attachmentId: string): Promise<void> {
    const cleanUid = normalizeSafeAttachmentUid(uid);
    const cleanId = attachmentId.trim();
    if (!cleanUid || !ATTACHMENT_ID_PATTERN.test(cleanId)) {
      throw new Error('Invalid uid or attachmentId for attachment object deletion');
    }
    const expectedGcsPath = `lounge-attachments/${cleanUid}/${cleanId}.webp`;
    await this.storagePort.deleteObject(expectedGcsPath);
    this.memoryCache.delete(cleanUid, cleanId);
  }

  public async rollbackAttachment(
    uid: string,
    attachmentId: string,
    gcsPath: string,
  ): Promise<void> {
    const cleanUid = normalizeSafeAttachmentUid(uid);
    if (!cleanUid) {
      throw new Error('Invalid uid for attachment rollback');
    }
    const cleanId = attachmentId.trim();
    this.memoryCache.delete(cleanUid, cleanId);
    await Promise.all([
      this.attachmentRepository.deleteAttachmentMetadata(cleanUid, cleanId).catch((err) => {
        loungeLogger.warn('Best-effort attachment metadata rollback failed', {
          uid: cleanUid,
          attachmentId: cleanId,
          reason: toSingleLineLog(err instanceof Error ? err.message : String(err)),
        });
      }),
      this.storagePort.deleteObject(gcsPath).catch((err) => {
        loungeLogger.warn('Best-effort GCS attachment rollback failed', {
          uid: cleanUid,
          attachmentId: cleanId,
          reason: toSingleLineLog(err instanceof Error ? err.message : String(err)),
        });
      }),
    ]);
  }

  public async deleteAllUserAttachments(uid: string): Promise<void> {
    const cleanUid = normalizeSafeAttachmentUid(uid);
    if (!cleanUid) {
      throw new Error('Invalid uid for attachment cleanup');
    }
    this.memoryCache.clearForUid(cleanUid);
    const removedDocs = await this.attachmentRepository.deleteAllUserAttachments(cleanUid);
    if (this.storagePort.deletePrefix) {
      await this.storagePort.deletePrefix(`lounge-attachments/${cleanUid}/`);
      return;
    }
    await Promise.all(removedDocs.map((doc) => this.storagePort.deleteObject(doc.gcsPath)));
  }
}
