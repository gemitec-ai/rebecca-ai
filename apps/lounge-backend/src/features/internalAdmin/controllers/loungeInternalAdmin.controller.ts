import type { Request, Response } from 'express';
import { extractTraceHeader, handleLoungeControllerError } from '../../../utils/errors';
import type { ILoungeInternalAdminUseCase } from '../usecases/loungeInternalAdmin.usecase';
import {
  parseAndValidateInternalSuspendRequest,
  parseAndValidateInternalUnsuspendRequest,
  parseAndValidateTargetUid,
} from '../validators/loungeInternalAdmin.validator';

/**
 * Express 5 controller exposing OIDC-protected internal suspension controls for `dashboard-backend`.
 */
export class LoungeInternalAdminController {
  constructor(private readonly internalAdminUseCase: ILoungeInternalAdminUseCase) {}

  /** Handles `POST /internal/lounge/users/:uid/suspend`. */
  public async suspendUser(req: Request, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const uid = parseAndValidateTargetUid(req.params['uid']);
      const payload = parseAndValidateInternalSuspendRequest(req.body);
      const result = await this.internalAdminUseCase.suspendUser(uid, payload, traceHeader);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(
        res,
        err,
        'POST /internal/lounge/users/:uid/suspend',
        traceHeader,
      );
    }
  }

  /** Handles `POST /internal/lounge/users/:uid/unsuspend`. */
  public async unsuspendUser(req: Request, res: Response): Promise<void> {
    const traceHeader = extractTraceHeader(req);
    try {
      const uid = parseAndValidateTargetUid(req.params['uid']);
      const payload = parseAndValidateInternalUnsuspendRequest(req.body);
      const result = await this.internalAdminUseCase.unsuspendUser(uid, payload, traceHeader);
      res.status(200).json(result);
    } catch (err) {
      handleLoungeControllerError(
        res,
        err,
        'POST /internal/lounge/users/:uid/unsuspend',
        traceHeader,
      );
    }
  }
}
