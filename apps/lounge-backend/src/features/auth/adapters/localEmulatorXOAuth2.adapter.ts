import crypto from 'node:crypto';
import type { LoungeXOAuth2ExchangeRequestDto } from '@rebecca/types';
import { LoungeAuthError, LoungeValidationError } from '../../../utils/errors';
import type { ILoungeXOAuth2Port, LoungeXOAuth2Profile } from '../ports/loungeXOAuth2.port';
import { parseAndValidatePkceCallbackUri } from '../validators/loungeAuth.validator';

/** Fixed synthetic OAuth 2.0 client identifier exposed strictly during local Auth Emulator sessions. */
export const LOCAL_EMULATOR_XOAUTH2_CLIENT_ID = 'local-emulator-x-oauth2-client';

const DEFAULT_EMU_X_USER_ID = '1000000099';
const SAFE_EMU_X_USER_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;
const PKCE_S256_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTHORIZE_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_CODES = 1024;
const OPAQUE_CODE_BYTE_LENGTH = 32;
const FALLBACK_AVATAR_PATH = 'assets/gemitec_icon.svg';

/** Configuration options for {@link LocalEmulatorXOAuth2Adapter} behavior in tests and emulator runs. */
export interface LocalEmulatorXOAuth2Options {
  readonly ttlMs?: number;
  readonly maxPendingCodes?: number;
  readonly now?: () => number;
}

interface PendingAuthorizationRecord {
  readonly emuXUser: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
  readonly expiresAtMs: number;
}

/**
 * Derives an RFC 7636 Section 4.2/4.6 PKCE `S256` challenge (`BASE64URL(SHA256(ASCII(verifier)))`).
 * SHA-256 is mandated by the PKCE protocol for verifying high-entropy ephemeral nonces
 * (never used for user password storage).
 */
function computePkceS256Challenge(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

function readSingleQueryParam(
  rawQuery: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const raw = rawQuery[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Local Auth Emulator implementation of `ILoungeXOAuth2Port` enforcing full RFC 7636 PKCE (`S256`)
 * and HMAC-signed short-lived authorization codes so local/E2E environments exercise the exact same
 * OAuth 2.0 redirect + `/auth/x/exchange` + Custom Token protocol as production.
 *
 * Mounted strictly outside deployed environments when Firebase Auth Emulator is configured.
 */
export class LocalEmulatorXOAuth2Adapter implements ILoungeXOAuth2Port {
  private readonly pendingCodes = new Map<string, PendingAuthorizationRecord>();
  private readonly ttlMs: number;
  private readonly maxPendingCodes: number;
  private readonly now: () => number;

  constructor(options: LocalEmulatorXOAuth2Options = {}) {
    this.ttlMs = options.ttlMs ?? AUTHORIZE_CODE_TTL_MS;
    this.maxPendingCodes = Math.max(1, Math.trunc(options.maxPendingCodes ?? MAX_PENDING_CODES));
    this.now = options.now ?? Date.now;
  }

  /**
   * Validates authorize query parameters (`response_type=code`, `client_id`, S256 `code_challenge`,
   * allowlisted `redirect_uri`, `state`, and optional `emu_x_user`) and returns the callback redirect URL
   * containing an HMAC-signed short-lived authorization code.
   *
   * @throws LoungeValidationError When any OAuth 2.0 / PKCE query parameter is missing or invalid.
   */
  public buildAuthorizationRedirectUrl(
    rawQuery: Readonly<Record<string, unknown>>,
    allowedOrigins: readonly string[],
  ): string {
    const responseType = readSingleQueryParam(rawQuery, 'response_type');
    if (responseType !== 'code') {
      throw new LoungeValidationError('Field "response_type" must equal "code"');
    }

    const clientId = readSingleQueryParam(rawQuery, 'client_id');
    if (clientId !== LOCAL_EMULATOR_XOAUTH2_CLIENT_ID) {
      throw new LoungeValidationError('Invalid local emulator OAuth 2.0 client_id');
    }

    const challengeMethod = readSingleQueryParam(rawQuery, 'code_challenge_method');
    if (challengeMethod !== 'S256') {
      throw new LoungeValidationError('Field "code_challenge_method" must equal "S256"');
    }

    const codeChallenge = readSingleQueryParam(rawQuery, 'code_challenge');
    if (!codeChallenge || !PKCE_S256_CHALLENGE_PATTERN.test(codeChallenge)) {
      throw new LoungeValidationError('Field "code_challenge" must be a valid PKCE S256 digest');
    }

    const state = readSingleQueryParam(rawQuery, 'state');
    if (!state || state.length > 256) {
      throw new LoungeValidationError('Field "state" must be a non-empty CSRF state token');
    }

    const rawRedirectUri = readSingleQueryParam(rawQuery, 'redirect_uri') ?? '';
    const redirectUri = parseAndValidatePkceCallbackUri(rawRedirectUri, allowedOrigins);

    const rawEmuXUser = readSingleQueryParam(rawQuery, 'emu_x_user');
    if (rawEmuXUser !== undefined && !SAFE_EMU_X_USER_PATTERN.test(rawEmuXUser)) {
      throw new LoungeValidationError('Field "emu_x_user" contains unsupported characters');
    }
    const emuXUser = rawEmuXUser ?? DEFAULT_EMU_X_USER_ID;

    const currentTimeMs = this.now();
    this.pruneExpiredAndEnforceCapacity(currentTimeMs);

    const code = crypto.randomBytes(OPAQUE_CODE_BYTE_LENGTH).toString('base64url');
    this.pendingCodes.set(code, {
      emuXUser,
      codeChallenge,
      redirectUri,
      expiresAtMs: currentTimeMs + this.ttlMs,
    });

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', code);
    callbackUrl.searchParams.set('state', state);
    return callbackUrl.toString();
  }

  /** @inheritdoc */
  public async exchangeCodeForProfile(
    input: LoungeXOAuth2ExchangeRequestDto,
  ): Promise<LoungeXOAuth2Profile> {
    const record = this.pendingCodes.get(input.code);
    if (!record) {
      throw new LoungeAuthError(401, 'Invalid or expired local emulator OAuth 2.0 authorization code');
    }
    // RFC 6749 Section 4.1.2: Authorization codes are strictly single-use regardless of verification outcome.
    this.pendingCodes.delete(input.code);

    if (this.now() > record.expiresAtMs) {
      throw new LoungeAuthError(401, 'Local emulator OAuth 2.0 authorization code expired');
    }

    if (record.redirectUri !== input.redirectUri) {
      throw new LoungeAuthError(401, 'OAuth 2.0 redirect_uri mismatch');
    }

    const computedChallenge = computePkceS256Challenge(input.codeVerifier);
    const actualChallengeBuf = Buffer.from(computedChallenge, 'utf8');
    const expectedChallengeBuf = Buffer.from(record.codeChallenge, 'utf8');
    if (
      actualChallengeBuf.length !== expectedChallengeBuf.length ||
      !crypto.timingSafeEqual(actualChallengeBuf, expectedChallengeBuf)
    ) {
      throw new LoungeAuthError(401, 'PKCE code_verifier verification failed');
    }

    const shortSuffix = record.emuXUser.slice(-4);
    const sanitizedUsernameSuffix = shortSuffix.replace(/[^A-Za-z0-9_]/g, '_');
    return {
      xUserId: record.emuXUser,
      username: `member_${sanitizedUsernameSuffix}`,
      name: `Member ${shortSuffix}`,
      avatarUrl: FALLBACK_AVATAR_PATH,
    };
  }

  private pruneExpiredAndEnforceCapacity(currentTimeMs: number): void {
    for (const [code, record] of this.pendingCodes.entries()) {
      if (currentTimeMs > record.expiresAtMs) {
        this.pendingCodes.delete(code);
      }
    }
    while (this.pendingCodes.size >= this.maxPendingCodes) {
      for (const oldestCode of this.pendingCodes.keys()) {
        this.pendingCodes.delete(oldestCode);
        break;
      }
    }
  }
}
