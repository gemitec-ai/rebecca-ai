import type { Response } from 'express';
import type {
  LoungeAdminSuspendRequestDto,
  LoungeAdminUnsuspendRequestDto,
  LoungeAdminUserStatusFilter,
  LoungeAdminUserTierFilter,
} from '@rebecca/types';
import type { AuthenticatedRequest } from '../../types/auth';
import { getTraceHeader, handleControllerError } from '../../utils/httpError';
import { LoungeAdminHttpError, type LoungeAdminUseCase } from './usecase';

const ALLOWED_STATUS_FILTERS: readonly LoungeAdminUserStatusFilter[] = [
  'ALL',
  'ACTIVE',
  'SUSPENDED',
  'DELETING',
];
const ALLOWED_TIER_FILTERS: readonly LoungeAdminUserTierFilter[] = ['ALL', 'FREE', 'STANDARD'];
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function parsePositiveInt(raw: unknown, fallback: number, max?: number): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const num = typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(num) || num < 1) {
    throw new LoungeAdminHttpError(400, 'Pagination query parameters must be positive integers');
  }
  return max !== undefined ? Math.min(num, max) : num;
}

function handleError(
  res: Response,
  err: unknown,
  operation: string,
  traceHeader?: string,
): void {
  handleControllerError(res, err, operation, undefined, traceHeader);
}

/**
 * Express 5 controller for Admin Dashboard Private Lounge accounts and announcements.
 */
export class LoungeAdminController {
  constructor(private readonly useCase: LoungeAdminUseCase) {}

  private requireAdminUid(req: AuthenticatedRequest): string {
    const uid = req.user?.uid;
    if (!uid) {
      throw new LoungeAdminHttpError(401, 'Unauthorized: Missing administrator identity');
    }
    return uid;
  }

  private parseIdParam(raw: unknown, label: string): string {
    if (typeof raw !== 'string' || !ID_PATTERN.test(raw.trim())) {
      throw new LoungeAdminHttpError(400, `Invalid ${label}`);
    }
    return raw.trim();
  }

  /** Handles `GET /api/v1/lounge/settings/signup-cap`. */
  public async getSignupCapSettings(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const settings = await this.useCase.getSignupCapSettings();
      res.status(200).json(settings);
    } catch (err) {
      handleError(res, err, 'GET /api/v1/lounge/settings/signup-cap', getTraceHeader(req));
    }
  }

  /** Handles `PATCH /api/v1/lounge/settings/signup-cap`. */
  public async updateSignupCapSettings(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const adminUid = this.requireAdminUid(req);
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new LoungeAdminHttpError(400, 'Request body must be a JSON object');
      }
      const updated = await this.useCase.updateSignupCapSettings(
        adminUid,
        req.body as Record<string, unknown>,
      );
      res.status(200).json(updated);
    } catch (err) {
      handleError(res, err, 'PATCH /api/v1/lounge/settings/signup-cap', getTraceHeader(req));
    }
  }

  /** Handles `GET /api/v1/lounge/users`. */
  public async listUsers(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const page = parsePositiveInt(req.query['page'], 1);
      const limit = parsePositiveInt(req.query['limit'], 20, 100);
      const rawStatus =
        typeof req.query['status'] === 'string' ? req.query['status'].toUpperCase() : 'ALL';
      const status = ALLOWED_STATUS_FILTERS.find((s) => s === rawStatus);
      if (!status) {
        throw new LoungeAdminHttpError(400, 'Invalid status filter');
      }
      const rawTier =
        typeof req.query['tier'] === 'string' ? req.query['tier'].toUpperCase() : 'ALL';
      const tier = ALLOWED_TIER_FILTERS.find((t) => t === rawTier);
      if (!tier) {
        throw new LoungeAdminHttpError(400, 'Invalid tier filter');
      }
      const rawSearch =
        typeof req.query['search'] === 'string' ? req.query['search'].trim() : undefined;
      if (rawSearch && rawSearch.length > 128) {
        throw new LoungeAdminHttpError(400, 'Search query must not exceed 128 characters');
      }
      const search = rawSearch && rawSearch.length > 0 ? rawSearch : undefined;
      const result = await this.useCase.listUsers({
        page,
        limit,
        status,
        tier,
        ...(search ? { search } : {}),
      });
      res.status(200).json(result);
    } catch (err) {
      handleError(res, err, 'GET /api/v1/lounge/users', getTraceHeader(req));
    }
  }

  /** Handles `GET /api/v1/lounge/users/:uid`. */
  public async getUserDetail(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const uid = this.parseIdParam(req.params['uid'], 'user UID');
      const detail = await this.useCase.getUserDetail(uid);
      res.status(200).json(detail);
    } catch (err) {
      handleError(res, err, 'GET /api/v1/lounge/users/:uid', getTraceHeader(req));
    }
  }

  /** Handles `POST /api/v1/lounge/users/:uid/suspend`. */
  public async suspendUser(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const adminUid = this.requireAdminUid(req);
      const uid = this.parseIdParam(req.params['uid'], 'user UID');
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new LoungeAdminHttpError(400, 'Request body must be a JSON object');
      }
      const detail = await this.useCase.suspendUser(
        uid,
        adminUid,
        req.body as LoungeAdminSuspendRequestDto,
      );
      res.status(200).json(detail);
    } catch (err) {
      handleError(res, err, 'POST /api/v1/lounge/users/:uid/suspend', getTraceHeader(req));
    }
  }

  /** Handles `POST /api/v1/lounge/users/:uid/unsuspend`. */
  public async unsuspendUser(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const adminUid = this.requireAdminUid(req);
      const uid = this.parseIdParam(req.params['uid'], 'user UID');
      const body =
        typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
          ? (req.body as LoungeAdminUnsuspendRequestDto)
          : {};
      const detail = await this.useCase.unsuspendUser(uid, adminUid, body);
      res.status(200).json(detail);
    } catch (err) {
      handleError(res, err, 'POST /api/v1/lounge/users/:uid/unsuspend', getTraceHeader(req));
    }
  }

  /** Handles `GET /api/v1/lounge/announcements`. */
  public async listAnnouncements(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const page = parsePositiveInt(req.query['page'], 1);
      const limit = parsePositiveInt(req.query['limit'], 20, 100);
      const result = await this.useCase.listAnnouncements({ page, limit });
      res.status(200).json(result);
    } catch (err) {
      handleError(res, err, 'GET /api/v1/lounge/announcements', getTraceHeader(req));
    }
  }

  /** Handles `POST /api/v1/lounge/announcements`. */
  public async createAnnouncement(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const adminUid = this.requireAdminUid(req);
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new LoungeAdminHttpError(400, 'Request body must be a JSON object');
      }
      const created = await this.useCase.createAnnouncement(
        adminUid,
        req.body as Record<string, unknown>,
      );
      res.status(201).json(created);
    } catch (err) {
      handleError(res, err, 'POST /api/v1/lounge/announcements', getTraceHeader(req));
    }
  }

  /** Handles `POST /api/v1/lounge/announcements/translate`. */
  public async translateAnnouncement(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      this.requireAdminUid(req);
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new LoungeAdminHttpError(400, 'Request body must be a JSON object');
      }
      const translated = await this.useCase.translateAnnouncement(
        req.body as Record<string, unknown>,
      );
      res.status(200).json(translated);
    } catch (err) {
      handleError(res, err, 'POST /api/v1/lounge/announcements/translate', getTraceHeader(req));
    }
  }

  /** Handles `PATCH /api/v1/lounge/announcements/:id`. */
  public async updateAnnouncement(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const id = this.parseIdParam(req.params['id'], 'announcement ID');
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new LoungeAdminHttpError(400, 'Request body must be a JSON object');
      }
      const updated = await this.useCase.updateAnnouncement(
        id,
        req.body as Record<string, unknown>,
      );
      res.status(200).json(updated);
    } catch (err) {
      handleError(res, err, 'PATCH /api/v1/lounge/announcements/:id', getTraceHeader(req));
    }
  }

  /** Handles `DELETE /api/v1/lounge/announcements/:id`. */
  public async deleteAnnouncement(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const id = this.parseIdParam(req.params['id'], 'announcement ID');
      await this.useCase.deleteAnnouncement(id);
      res.status(204).send();
    } catch (err) {
      handleError(res, err, 'DELETE /api/v1/lounge/announcements/:id', getTraceHeader(req));
    }
  }
}
