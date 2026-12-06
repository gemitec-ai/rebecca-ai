import type { LoungeGalleryListResponseDto, LoungePaginationQueryDto } from '@rebecca/types';
import { requireActiveGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
import type {
  LoungeGeoCompliancePolicy,
  ResolvedClientGeo,
} from '../../../utils/clientGeo';
import { normalizePaginationQuery } from '../../../utils/errors';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import {
  DEFAULT_LOUNGE_GALLERY_LIMIT,
  type ILoungeGalleryRepository,
} from '../repositories/loungeGallery.repository';

/**
 * Use case contract for retrieving unlocked Private Lounge Bot illustration gallery items.
 */
export interface ILoungeGalleryUseCase {
  /**
   * Lists paginated gallery items belonging to `uid`.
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
}

/**
 * Orchestrates paginated retrieval of active persona Bot illustrations saved to a user's Gallery.
 */
export class LoungeGalleryUseCase implements ILoungeGalleryUseCase {
  constructor(
    private readonly galleryRepository: ILoungeGalleryRepository,
    private readonly authRepository: ILoungeAuthRepository,
    private readonly geoPolicy: LoungeGeoCompliancePolicy = {
      phase2EeaEnabled: false,
      allowDefaultGeoFallback: true,
    },
  ) {}

  /**
   * Retrieves paginated gallery items using unified `page`, `[1, 100]` `limit` (default `12`),
   * and optional Firestore document `cursor` validation after verifying active account status
   * and Phase 1/2 Geo-IP eligibility.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks EEA/UK/CH or Geo-IP is unavailable (`403`).
   * @throws LoungeValidationError When cursor validation fails (`400`).
   */
  public async listGallery(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeGalleryListResponseDto> {
    await requireActiveGeoEligibleUser(this.authRepository, uid, clientGeo, this.geoPolicy);
    const safeQuery = normalizePaginationQuery(query, DEFAULT_LOUNGE_GALLERY_LIMIT);
    return this.galleryRepository.listGalleryByUid(uid, safeQuery);
  }
}
