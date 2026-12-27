import { GoogleAuth } from 'google-auth-library';
import type {
  LoungeInternalSuspendRequestDto,
  LoungeInternalSuspensionActionResponseDto,
  LoungeInternalUnsuspendRequestDto,
} from '@rebecca/types';
import { config } from '../config';
import { logger } from '../utils/logger';

const googleAuth = new GoogleAuth();

/** Result envelope returned by internal `lounge-backend` suspension API delegation. */
export interface LoungeInternalCallResult<T> {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly data?: T;
  readonly error?: string;
  readonly code?: string;
}

/**
 * Builds headers for authenticated OIDC server-to-server calls to `lounge-backend` internal routes.
 * Uses Google OIDC ID Tokens in cloud environments and `x-batch-secret` strictly on local loopback.
 */
export async function getLoungeServiceHeaders(loungeUrl: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const targetAudience = loungeUrl.replace(/\/+$/, '');
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(targetAudience);

  if (!isLocalhost) {
    try {
      const client = await googleAuth.getIdTokenClient(targetAudience);
      const authHeaders = await client.getRequestHeaders();
      const authHeader =
        authHeaders instanceof Headers
          ? (authHeaders.get('Authorization') ?? authHeaders.get('authorization'))
          : ((authHeaders as Record<string, string>)['Authorization'] ??
            (authHeaders as Record<string, string>)['authorization']);
      if (authHeader) {
        headers['Authorization'] = authHeader;
        return headers;
      }
    } catch (err) {
      logger.warn('Failed to acquire OIDC ID token for lounge-backend', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (config.services.batchSecret && process.env.NODE_ENV !== 'production' && isLocalhost) {
    headers['x-batch-secret'] = config.services.batchSecret;
  }
  return headers;
}

async function callLoungeInternalPost<TResponse>(
  path: string,
  body: unknown,
): Promise<LoungeInternalCallResult<TResponse>> {
  const baseUrl = config.services.loungeBackendUrl.trim();
  if (!baseUrl) {
    logger.warn('LOUNGE_BACKEND_URL is not configured; refusing internal suspension action', {
      path,
    });
    return {
      ok: false,
      statusCode: 503,
      error: 'LOUNGE_BACKEND_URL is not configured',
    };
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const endpoint = `${normalizedBase}${path}`;
  const headers = await getLoungeServiceHeaders(normalizedBase);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errorMsg =
        typeof payload['error'] === 'string' && payload['error'].trim().length > 0
          ? payload['error'].trim()
          : `HTTP ${res.status}`;
      const code =
        typeof payload['code'] === 'string' && payload['code'].trim().length > 0
          ? payload['code'].trim()
          : undefined;
      if (res.status >= 400 && res.status < 500) {
        logger.warn('Internal lounge-backend request rejected', {
          path,
          status: res.status,
          code,
        });
      } else {
        logger.error('Internal lounge-backend request failed', new Error(errorMsg), {
          path,
          status: res.status,
          code,
        });
      }
      return {
        ok: false,
        statusCode: res.status,
        error: errorMsg,
        ...(code ? { code } : {}),
      };
    }

    return {
      ok: true,
      statusCode: res.status,
      data: payload as unknown as TResponse,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown upstream error';
    logger.error('Failed to reach lounge-backend internal endpoint', err, { path });
    return {
      ok: false,
      statusCode: 502,
      error: message,
    };
  }
}

/**
 * Delegates fail-closed Private Lounge account suspension to `lounge-backend` via OIDC.
 */
export async function suspendLoungeUserViaService(
  uid: string,
  payload: LoungeInternalSuspendRequestDto,
): Promise<LoungeInternalCallResult<LoungeInternalSuspensionActionResponseDto>> {
  return callLoungeInternalPost<LoungeInternalSuspensionActionResponseDto>(
    `/internal/lounge/users/${encodeURIComponent(uid)}/suspend`,
    payload,
  );
}

/**
 * Delegates Private Lounge account unsuspension to `lounge-backend` via OIDC.
 */
export async function unsuspendLoungeUserViaService(
  uid: string,
  payload: LoungeInternalUnsuspendRequestDto,
): Promise<LoungeInternalCallResult<LoungeInternalSuspensionActionResponseDto>> {
  return callLoungeInternalPost<LoungeInternalSuspensionActionResponseDto>(
    `/internal/lounge/users/${encodeURIComponent(uid)}/unsuspend`,
    payload,
  );
}
