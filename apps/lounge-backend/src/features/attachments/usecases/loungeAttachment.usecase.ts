import {
  LOUNGE_ATTACHMENT_RETENTION_DAYS,
  LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
  type LoungeAttachmentDoc,
} from '@rebecca/types';
import { requireActiveGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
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
    await requireActiveGeoEligibleUser(this.authRepository, uid, clientGeo, this.geoPolicy);

    const trimmedId = attachmentId.trim();
    if (!ATTACHMENT_ID_PATTERN.test(trimmedId)) {
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    const cached = this.memoryCache.get(uid, trimmedId);
    if (cached) {
      return { buffer: cached, mimeType: 'image/webp' };
    }

    const doc = await this.attachmentRepository.getOwnedAttachment(uid, trimmedId);
    const expireMs = doc ? Date.parse(doc.expireAt) : Number.NaN;
    const expectedGcsPath = `lounge-attachments/${uid}/${trimmedId}.webp`;
    if (
      !doc ||
      doc.gcsPath !== expectedGcsPath ||
      Number.isNaN(expireMs) ||
      expireMs <= Date.now()
    ) {
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    const buffer = await this.storagePort.readWebpObject(doc.gcsPath);
    if (!buffer) {
      throw new LoungeNotFoundError('Attachment not found', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
    }

    this.memoryCache.set(uid, trimmedId, buffer, expireMs);
    return { buffer, mimeType: 'image/webp' };
  }

  public async storeProcessedAttachment(
    input: StoreProcessedAttachmentInput,
  ): Promise<LoungeAttachmentDoc> {
    const cleanUid = input.uid.trim();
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

  public async rollbackAttachment(
    uid: string,
    attachmentId: string,
    gcsPath: string,
  ): Promise<void> {
    this.memoryCache.delete(uid, attachmentId);
    await Promise.all([
      this.attachmentRepository.deleteAttachmentMetadata(uid, attachmentId).catch((err) => {
        loungeLogger.warn('Best-effort attachment metadata rollback failed', {
          uid,
          attachmentId,
          reason: toSingleLineLog(err instanceof Error ? err.message : String(err)),
        });
      }),
      this.storagePort.deleteObject(gcsPath).catch((err) => {
        loungeLogger.warn('Best-effort GCS attachment rollback failed', {
          uid,
          attachmentId,
          reason: toSingleLineLog(err instanceof Error ? err.message : String(err)),
        });
      }),
    ]);
  }

  public async deleteAllUserAttachments(uid: string): Promise<void> {
    this.memoryCache.clearForUid(uid);
    const removedDocs = await this.attachmentRepository.deleteAllUserAttachments(uid);
    if (this.storagePort.deletePrefix) {
      await this.storagePort.deletePrefix(`lounge-attachments/${uid}/`);
      return;
    }
    await Promise.all(removedDocs.map((doc) => this.storagePort.deleteObject(doc.gcsPath)));
  }
}
