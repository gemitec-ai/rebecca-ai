import type { Response } from 'express';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../../middleware/loungeAuth';
import {
  resolveClientGeo,
  type TrustedGeoHeaderName,
} from '../../../utils/clientGeo';
import {
  LoungeValidationError,
  extractTraceHeader,
  handleLoungeControllerError,
  normalizePaginationQuery,
} from '../../../utils/errors';
import { DEFAULT_LOUNGE_GALLERY_LIMIT } from '../repositories/loungeGallery.repository';
import type {
  ILoungeGalleryUseCase,
  LoungeGalleryImageSize,
} from '../usecases/loungeGallery.usecase';

function parseRequestedImageSize(rawSize: unknown): LoungeGalleryImageSize {
  if (rawSize === undefined || rawSize === '') {
    return 'full';
  }
  if (rawSize === 'thumbnail' || rawSize === 'full') {
    return rawSize;
  }
  throw new LoungeValidationError('Query parameter "size" must be "thumbnail" or "full"');
}

/**
 * HTTP controller handling `GET /api/v1/lounge/gallery` and authenticated binary streaming
 * via `GET /api/v1/lounge/gallery/:assetId/image`.
 */
export class LoungeGalleryController {
  constructor(
    private readonly galleryUseCase: ILoungeGalleryUseCase,
    private readonly defaultGeoCountryCode: string,
    private readonly trustedGeoHeader: TrustedGeoHeaderName,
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

  /** Handles `GET /api/v1/lounge/gallery/:assetId/image`. */
  public async getGalleryImage(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const rawParam = req.params['assetId'];
      if (typeof rawParam !== 'string' || !rawParam.trim()) {
        throw new LoungeValidationError('assetId path parameter is required');
      }
      const size = parseRequestedImageSize(req.query['size']);
      const { buffer, mimeType } = await this.galleryUseCase.getGalleryImage(
        uid,
        rawParam,
        size,
        clientGeo,
      );

      res.status(200);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Vary', 'Authorization');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.send(buffer);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /gallery/:assetId/image', traceHeader);
    }
  }
}
