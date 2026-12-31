import crypto from 'node:crypto';
import { LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED } from '@rebecca/types';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { extractTraceHeader } from '../utils/errors';
import { loungeLogger, toSingleLineLog } from '../utils/logger';

/** Default HTTP header name carrying the shared origin-authentication secret from the reverse proxy / CDN edge. */
export const DEFAULT_LOUNGE_EDGE_SECRET_HEADER = 'x-lounge-edge-secret';

const MIN_EDGE_SECRET_LENGTH = 32;
const EDGE_SECRET_HEADER_PATTERN = /^[a-z0-9-]{4,64}$/;

/** Options configuring the opt-in edge shared-secret verification middleware. */
export interface LoungeEdgeSecretMiddlewareOptions {
  /** Active shared secret expected on client-facing requests; when `undefined`, middleware is a no-op. */
  readonly secret?: string;
  /** Optional previous shared secret accepted during zero-downtime key rotation. */
  readonly previousSecret?: string;
  /** Optional HTTP header name carrying the shared secret (defaults to `x-lounge-edge-secret`). */
  readonly headerName?: string;
}

function normalizeHeaderName(raw: string | undefined): string {
  if (raw === undefined) {
    return DEFAULT_LOUNGE_EDGE_SECRET_HEADER;
  }
  const normalized = raw.trim().toLowerCase();
  if (!EDGE_SECRET_HEADER_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid edge secret header name "${raw}"; expected 4-64 lowercase letters, digits, or hyphens`,
    );
  }
  return normalized;
}

function validateEdgeSecret(value: string, label: string): void {
  if (/\s/.test(value)) {
    throw new Error(`${label} must not contain whitespace or control line breaks`);
  }
  if (value.length < MIN_EDGE_SECRET_LENGTH) {
    throw new Error(`${label} must be at least ${MIN_EDGE_SECRET_LENGTH} characters long`);
  }
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Creates an opt-in Express middleware that rejects direct origin requests missing a valid shared
 * edge secret header (HTTP `403 EDGE_AUTH_REQUIRED`, logged at `WARN` without ever logging secrets).
 *
 * When `options.secret` is `undefined`, returns a no-op middleware so local/non-edge deployments
 * continue without requiring edge headers.
 *
 * @throws Error When `headerName` is malformed or a supplied secret is shorter than 32 chars / contains whitespace.
 */
export function createLoungeEdgeSecretMiddleware(
  options: LoungeEdgeSecretMiddlewareOptions,
): RequestHandler {
  const headerName = normalizeHeaderName(options.headerName);
  if (options.secret === undefined) {
    return function loungeEdgeSecretMiddleware(
      _req: Request,
      _res: Response,
      next: NextFunction,
    ): void {
      next();
    };
  }

  validateEdgeSecret(options.secret, 'secret');
  const primaryDigest = sha256Digest(options.secret);

  let previousDigest: Buffer | undefined;
  if (options.previousSecret !== undefined) {
    validateEdgeSecret(options.previousSecret, 'previousSecret');
    previousDigest = sha256Digest(options.previousSecret);
  }

  return function loungeEdgeSecretMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const rawHeader = req.headers[headerName];
    if (typeof rawHeader === 'string' && rawHeader.length > 0 && !/\s/.test(rawHeader)) {
      const candidateDigest = sha256Digest(rawHeader);
      const matchesPrimary = crypto.timingSafeEqual(candidateDigest, primaryDigest);
      const matchesPrevious =
        previousDigest !== undefined && crypto.timingSafeEqual(candidateDigest, previousDigest);
      if (matchesPrimary || matchesPrevious) {
        next();
        return;
      }
    }

    loungeLogger.warn(
      'Rejected direct origin request missing valid edge secret',
      {
        method: toSingleLineLog(req.method),
        path: toSingleLineLog(req.path),
        headerName,
      },
      extractTraceHeader(req),
    );
    res.status(403).json({
      error: 'Direct origin access is forbidden',
      code: LOUNGE_ERROR_CODE_EDGE_AUTH_REQUIRED,
    });
  };
}
