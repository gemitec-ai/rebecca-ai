import { Router, type NextFunction, type Response } from 'express';
import multer from 'multer';
import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
} from '@rebecca/types';
import type { LoungeAuthenticatedRequest } from '../../../middleware/loungeAuth';
import {
  LoungeHttpError,
  LoungeValidationError,
  extractTraceHeader,
  handleLoungeControllerError,
} from '../../../utils/errors';
import { LoungeSessionController } from '../controllers/loungeSession.controller';

const multipartAttachmentParser = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LOUNGE_ATTACHMENT_MAX_BYTES,
    files: LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN,
    fields: 10,
    fieldSize: 32 * 1024,
  },
}).array('image', LOUNGE_ATTACHMENT_MAX_FILES_PER_TURN + 1);

function mapMulterAttachmentError(err: unknown): LoungeHttpError {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return new LoungeHttpError(413, 'Uploaded image exceeds the 5 MB size limit', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
        cause: err,
      });
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return new LoungeValidationError('Only one image attachment is permitted per message', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
        cause: err,
      });
    }
  }
  return new LoungeValidationError('Invalid multipart attachment payload', {
    code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    cause: err,
  });
}

function optionalMultipartAttachmentMiddleware(
  req: LoungeAuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }
  multipartAttachmentParser(req, res, (err) => {
    if (err) {
      handleLoungeControllerError(
        res,
        mapMulterAttachmentError(err),
        'POST /session/messages',
        extractTraceHeader(req),
      );
      return;
    }
    next();
  });
}

/**
 * Registers single-session routes (`/session` and `/session/messages`).
 * Caller must mount this router inside an authenticated Security Zone.
 */
export function createLoungeSessionRouter(controller: LoungeSessionController): Router {
  const router = Router();
  router.get('/', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.getSession(req, res),
  );
  router.get('/messages', (req: LoungeAuthenticatedRequest, res: Response) =>
    controller.listMessages(req, res),
  );
  router.post(
    '/messages',
    optionalMultipartAttachmentMiddleware,
    (req: LoungeAuthenticatedRequest, res: Response) => controller.sendMessage(req, res),
  );
  router.delete(
    '/messages/:messageId',
    (req: LoungeAuthenticatedRequest, res: Response) => controller.deleteMessage(req, res),
  );
  return router;
}
