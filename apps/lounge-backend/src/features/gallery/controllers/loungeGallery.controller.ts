import type { Response } from 'express';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../../middleware/loungeAuth';
import {
  DEFAULT_TRUSTED_GEO_HEADER,
  resolveClientGeo,
  type TrustedGeoHeaderName,
} from '../../../utils/clientGeo';
import {
  extractTraceHeader,
  handleLoungeControllerError,
  normalizePaginationQuery,
} from '../../../utils/errors';
import { DEFAULT_LOUNGE_GALLERY_LIMIT } from '../repositories/loungeGallery.repository';
import type { ILoungeGalleryUseCase } from '../usecases/loungeGallery.usecase';

/**
 * HTTP controller handling `GET /api/v1/lounge/gallery`.
 */
export class LoungeGalleryController {
  constructor(
    private readonly galleryUseCase: ILoungeGalleryUseCase,
    private readonly defaultGeoCountryCode: string = 'JP',
    private readonly trustedGeoHeader: TrustedGeoHeaderName = DEFAULT_TRUSTED_GEO_HEADER,
  ) {}

  /** Handles `GET /api/v1/lounge/gallery`. */
  public async listGallery(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const query = normalizePaginationQuery(
        {
          page: req.query['page'],
          limit: req.query['limit'],
          cursor: req.query['cursor'],
        },
        DEFAULT_LOUNGE_GALLERY_LIMIT,
      );
      const result = await this.galleryUseCase.listGallery(uid, query, clientGeo);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /gallery', traceHeader);
    }
  }
}
