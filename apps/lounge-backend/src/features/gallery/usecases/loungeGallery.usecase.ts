import type {
  LoungeAttachmentAllowedMimeType,
  LoungeGalleryListResponseDto,
  LoungePaginationQueryDto,
} from '@rebecca/types';
import { requireRegisteredNonDeletingGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
import type {
  LoungeGeoCompliancePolicy,
  ResolvedClientGeo,
} from '../../../utils/clientGeo';
import { LoungeNotFoundError, normalizePaginationQuery } from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';
import { generateBotImageThumbnailWebp } from '../../../utils/loungeImage.utils';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import {
  LOUNGE_GALLERY_ASSET_ID_PATTERN,
  parseAllowedBotImageGsUri,
  resolveLoungeGalleryResponseUrl,
} from '../domain/loungeGalleryUrl.utils';
import type {
  IBotImageBinaryStoragePort,
  IBotImageThumbnailCachePort,
} from '../ports/botImageBinaryStorage.port';
import {
  DEFAULT_LOUNGE_GALLERY_LIMIT,
  type ILoungeGalleryRepository,
} from '../repositories/loungeGallery.repository';

/** Supported resolution variants streamed by `GET /api/v1/lounge/gallery/:assetId/image`. */
export type LoungeGalleryImageSize = 'thumbnail' | 'full';

/** Binary image response payload streamed from the authenticated Lounge BFF. */
export interface LoungeGalleryBinaryImage {
  readonly buffer: Buffer;
  readonly mimeType: LoungeAttachmentAllowedMimeType;
}

/** Mandatory GCS bucket isolation constraints enforced before streaming Bot catalog objects. */
export interface BotImageBucketPolicy {
  readonly allowedBucketName?: string;
  readonly forbiddenBucketName?: string;
  /** Must only be `true` in local emulator/unit-test environments without a GCS bucket binding. */
  readonly allowAnyBucketForLocalEmulator?: boolean;
}

const BOT_GALLERY_THUMBNAIL_MAX_EDGE = 400;

/**
 * Use case contract for retrieving unlocked Private Lounge Bot illustration gallery items
 * and streaming per-user authorized illustration binaries via the BFF.
 */
export interface ILoungeGalleryUseCase {
  /**
   * Lists paginated gallery items belonging to `uid`, converting persisted `gs://` URIs
   * into authenticated BFF proxy paths without exposing storage locations.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks EEA/UK/CH or Geo-IP is unavailable (`403`).
   * @throws LoungeValidationError When pagination bounds or cursor are invalid (`400`).
   */
  listGallery(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeGalleryListResponseDto>;
  /**
   * Streams an unlocked Bot illustration (`thumbnail` 400px WebP or `full` original raster binary)
   * strictly after verifying active user status, Geo-IP eligibility, per-user unlock ownership,
   * and `AssetStatus.SUCCESS` catalog state.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks EEA/UK/CH or Geo-IP is unavailable (`403`).
   * @throws LoungeNotFoundError When `assetId` is invalid, locked for `uid`, deleted, or fails bucket checks (`404`).
   */
  getGalleryImage(
    uid: string,
    assetId: string,
    size: LoungeGalleryImageSize,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeGalleryBinaryImage>;
}

/**
 * Orchestrates paginated retrieval of unlocked Bot illustrations and authenticated BFF binary
 * streaming with strict per-user unlock authorization.
 */
export class LoungeGalleryUseCase implements ILoungeGalleryUseCase {
  constructor(
    private readonly galleryRepository: ILoungeGalleryRepository,
    private readonly authRepository: ILoungeAuthRepository,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
    private readonly imageStorage: IBotImageBinaryStoragePort,
    private readonly thumbnailCache: IBotImageThumbnailCachePort,
    private readonly bucketPolicy: BotImageBucketPolicy,
  ) {
    if (!bucketPolicy.allowedBucketName && !bucketPolicy.allowAnyBucketForLocalEmulator) {
      throw new Error(
        'BotImageBucketPolicy requires allowedBucketName unless allowAnyBucketForLocalEmulator is true',
      );
    }
  }

  /** @inheritdoc */
  public async listGallery(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeGalleryListResponseDto> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    const safeQuery = normalizePaginationQuery(query, DEFAULT_LOUNGE_GALLERY_LIMIT);
    const page = await this.galleryRepository.listGalleryByUid(uid, safeQuery);

    const resolvedItems = page.data.map((item) => {
      if (!item.unlocked) {
        return item.imageUrl ? { ...item, imageUrl: '' } : item;
      }
      if (!item.imageUrl) {
        return item;
      }
      const proxyPath = resolveLoungeGalleryResponseUrl(item.imageUrl, item.assetId);
      return {
        ...item,
        imageUrl: proxyPath ?? '',
      };
    });

    return {
      ...page,
      data: resolvedItems,
    };
  }

  /** @inheritdoc */
  public async getGalleryImage(
    uid: string,
    assetId: string,
    size: LoungeGalleryImageSize,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeGalleryBinaryImage> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );

    const cleanId = assetId.trim();
    if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
      throw new LoungeNotFoundError('Gallery image not found');
    }

    const unlockedItem = await this.galleryRepository.findUnlockedGalleryItem(uid, cleanId);
    if (!unlockedItem) {
      throw new LoungeNotFoundError('Gallery image not found');
    }

    const catalogUrl = await this.galleryRepository.findReadyBotImageUrl(cleanId);
    if (!catalogUrl) {
      throw new LoungeNotFoundError('Gallery image not found');
    }

    const parsedUri = parseAllowedBotImageGsUri(
      catalogUrl,
      this.bucketPolicy.allowedBucketName,
      this.bucketPolicy.forbiddenBucketName,
    );
    if (!parsedUri) {
      loungeLogger.warn('Rejected invalid or disallowed Bot illustration URI during BFF streaming', {
        uid,
        assetId: toSingleLineLog(cleanId),
      });
      throw new LoungeNotFoundError('Gallery image not found');
    }

    if (size === 'thumbnail') {
      const strippedThumbId = cleanId.replace(/^img_/, '');
      const cleanThumbId = strippedThumbId.length > 0 ? strippedThumbId : cleanId;
      const cachedThumb = this.thumbnailCache.get(cleanThumbId);
      if (cachedThumb) {
        return { buffer: cachedThumb, mimeType: 'image/webp' };
      }

      const preCached = await this.imageStorage.readPreCachedThumbnail(cleanThumbId);
      if (preCached) {
        this.thumbnailCache.set(cleanThumbId, preCached);
        return { buffer: preCached, mimeType: 'image/webp' };
      }

      const originalForThumb = await this.imageStorage.readOriginalObject(parsedUri.objectPath);
      if (!originalForThumb) {
        throw new LoungeNotFoundError('Gallery image not found');
      }

      try {
        const generatedThumb = generateBotImageThumbnailWebp(
          originalForThumb.buffer,
          BOT_GALLERY_THUMBNAIL_MAX_EDGE,
        );
        this.thumbnailCache.set(cleanThumbId, generatedThumb);
        return { buffer: generatedThumb, mimeType: 'image/webp' };
      } catch (err) {
        loungeLogger.warn('Failed to generate Bot gallery thumbnail; falling back to original binary', {
          uid,
          assetId: toSingleLineLog(cleanId),
          reason: toSingleLineLog(err instanceof Error ? err.message : String(err)),
        });
        return { buffer: originalForThumb.buffer, mimeType: originalForThumb.contentType };
      }
    }

    const original = await this.imageStorage.readOriginalObject(parsedUri.objectPath);
    if (!original) {
      throw new LoungeNotFoundError('Gallery image not found');
    }
    return { buffer: original.buffer, mimeType: original.contentType };
  }
}
