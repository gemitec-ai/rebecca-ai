import type { LoungeGalleryListResponseDto, LoungePaginationQueryDto } from '@rebecca/types';

/** Supported Bot gallery image resolution variants served via the authenticated BFF proxy. */
export type LoungeGalleryImageSize = 'thumbnail' | 'full';

/**
 * Hexagonal port abstracting the Private Lounge Bot illustration Gallery.
 */
export abstract class LoungeGalleryPort {
  /** Fetches paginated Bot illustrations unlocked during conversations for the current user. */
  public abstract listGallery(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeGalleryListResponseDto>;

  /** Streams an unlocked Bot illustration binary via the authenticated BFF proxy. */
  public abstract fetchGalleryImageBlob(
    assetId: string,
    size: LoungeGalleryImageSize,
  ): Promise<Blob>;
}
