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
} from '../../../utils/errors';
import type { ILoungeAttachmentUseCase } from '../usecases/loungeAttachment.usecase';

/**
 * HTTP controller handling authenticated BFF delivery of user-uploaded chat thumbnails.
 */
export class LoungeAttachmentController {
  constructor(
    private readonly attachmentUseCase: ILoungeAttachmentUseCase,
    private readonly defaultGeoCountryCode: string,
    private readonly trustedGeoHeader: TrustedGeoHeaderName,
  ) {}

  /** Handles `GET /api/v1/lounge/attachments/:attachmentId/image`. */
  public async getAttachmentImage(
    req: LoungeAuthenticatedRequest,
    res: Response,
  ): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const rawParam = req.params['attachmentId'];
      if (typeof rawParam !== 'string') {
        throw new LoungeValidationError('attachmentId path parameter is required');
      }
      const attachmentId = rawParam;
      const { buffer, mimeType } = await this.attachmentUseCase.getAttachmentImage(
        uid,
        attachmentId,
        clientGeo,
      );

      res.status(200);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Vary', 'Authorization');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.send(buffer);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /attachments/:attachmentId/image', traceHeader);
    }
  }
}
