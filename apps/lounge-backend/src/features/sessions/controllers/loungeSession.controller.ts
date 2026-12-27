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
  LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
} from '@rebecca/types';
import {
  LoungeValidationError,
  extractTraceHeader,
  handleLoungeControllerError,
  normalizePaginationQuery,
} from '../../../utils/errors';
import type { ILoungeSessionUseCase } from '../usecases/loungeSession.usecase';
import { parseAndValidateSendMessageRequest } from '../validators/loungeSession.validator';

/**
 * HTTP controller handling `/api/v1/lounge/session` and `/api/v1/lounge/session/messages`.
 */
export class LoungeSessionController {
  constructor(
    private readonly sessionUseCase: ILoungeSessionUseCase,
    private readonly defaultGeoCountryCode: string,
    private readonly trustedGeoHeader: TrustedGeoHeaderName,
  ) {}

  /** Handles `GET /api/v1/lounge/session`. */
  public async getSession(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const identity = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const session = await this.sessionUseCase.getSession(
        identity.uid,
        identity.xUserId,
        clientGeo,
        traceHeader,
      );
      res.status(200).json(session);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /session', traceHeader);
    }
  }

  /** Handles `GET /api/v1/lounge/session/messages`. */
  public async listMessages(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const query = normalizePaginationQuery({
        page: req.query['page'],
        limit: req.query['limit'],
        cursor: req.query['cursor'],
      });
      const result = await this.sessionUseCase.listMessages(uid, query, clientGeo);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(res, err, 'GET /session/messages', traceHeader);
    }
  }

  /** Handles `POST /api/v1/lounge/session/messages`. */
  public async sendMessage(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const identity = requireLoungeIdentity(req);
      const uploadedFiles = Array.isArray(req.files)
        ? req.files
        : req.file
          ? [req.file]
          : [];
      if (uploadedFiles.length > LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN) {
        throw new LoungeValidationError('Only one image attachment is permitted per message', {
          code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
        });
      }
      const rawFile = uploadedFiles[0];
      const attachment = rawFile ? { buffer: rawFile.buffer } : undefined;
      const parsedBody = parseAndValidateSendMessageRequest(req.body, Boolean(attachment));
      const clientGeo = resolveClientGeo(req.headers as Readonly<Record<string, unknown>>, {
        trustedGeoHeader: this.trustedGeoHeader,
        defaultCountryCode: this.defaultGeoCountryCode,
      });
      const result = await this.sessionUseCase.sendMessage(
        identity.uid,
        identity.xUserId,
        parsedBody,
        clientGeo,
        traceHeader,
        attachment,
      );
      res.status(201).json(result);
    } catch (err) {
      handleLoungeControllerError(res, err, 'POST /session/messages', traceHeader);
    }
  }

  /** Handles `DELETE /api/v1/lounge/session/messages/:messageId`. */
  public async deleteMessage(req: LoungeAuthenticatedRequest, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const { uid } = requireLoungeIdentity(req);
      const rawMessageId = req.params['messageId'];
      const messageId = typeof rawMessageId === 'string' ? rawMessageId : '';
      const tombstone = await this.sessionUseCase.deleteMessage(uid, messageId, traceHeader);
      res.status(200).json(tombstone);
    } catch (err) {
      handleLoungeControllerError(res, err, 'DELETE /session/messages/:messageId', traceHeader);
    }
  }
}
