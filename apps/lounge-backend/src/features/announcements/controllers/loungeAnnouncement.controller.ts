import type { Response } from 'express';
import {
  requireLoungeIdentity,
  type LoungeAuthenticatedRequest,
} from '../../../middleware/loungeAuth';
import { resolveClientGeo, type TrustedGeoHeaderName } from '../../../utils/clientGeo';
import {
  extractTraceHeader,
  handleLoungeControllerError,
  normalizePaginationQuery,
} from '../../../utils/errors';
import type { ILoungeAnnouncementUseCase } from '../usecases/loungeAnnouncement.usecase';

/**
 * Express 5 controller exposing Private Lounge announcement history, unread list, and mark-read routes.
 */
export class LoungeAnnouncementController {
  constructor(
    private readonly announcementUseCase: ILoungeAnnouncementUseCase,
    private readonly defaultGeoCountryCode: string,
    private readonly trustedGeoHeader: TrustedGeoHeaderName,
  ) {}

  /** Handles `GET /api/v1/lounge/announcements?page=&limit=`. */
  public async listAnnouncements(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const query = normalizePaginationQuery(req.query, 20);
      const result = await this.announcementUseCase.listAnnouncements(uid, query, clientGeo);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /api/v1/lounge/announcements', traceHeader);
    }
  }

  /** Handles `GET /api/v1/lounge/announcements/unread`. */
  public async listUnreadAnnouncements(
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
      const result = await this.announcementUseCase.listUnreadAnnouncements(uid, clientGeo);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(
        res,
        err,
        'GET /api/v1/lounge/announcements/unread',
        traceHeader,
      );
    }
  }

  /** Handles `POST /api/v1/lounge/announcements/:id/read`. */
  public async markAnnouncementRead(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const id = typeof req.params['id'] === 'string' ? req.params['id'] : '';
      const result = await this.announcementUseCase.markAnnouncementRead(uid, id, clientGeo);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(
        res,
        err,
        'POST /api/v1/lounge/announcements/:id/read',
        traceHeader,
      );
    }
  }

  /** Handles `POST /api/v1/lounge/announcements/read` (bounded batch mark-read). */
  public async markAnnouncementsReadBatch(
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
      const body =
        typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await this.announcementUseCase.markAnnouncementsReadBatch(
        uid,
        body['announcementIds'],
        clientGeo,
      );
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(
        res,
        err,
        'POST /api/v1/lounge/announcements/read',
        traceHeader,
      );
    }
  }
}
