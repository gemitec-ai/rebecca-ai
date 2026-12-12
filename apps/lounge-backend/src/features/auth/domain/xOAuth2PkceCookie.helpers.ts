import crypto from 'node:crypto';
import type { TrialHmacKeyring } from '../../../utils/trialGrantHmac';

/**
 * Cookie name forwarded cleanly by Firebase Hosting Cloud Run rewrites (`__session`).
 * Scoped strictly to `/api/v1/lounge/auth/x` with `HttpOnly; SameSite=Lax` so browser JS never
 * touches PKCE `code_verifier` or CSRF `state` secrets.
 */
export const XOAUTH2_PKCE_COOKIE_NAME = '__session';

/** Strict cookie path limiting transmission solely to X OAuth 2.0 BFF endpoints. */
export const XOAUTH2_PKCE_COOKIE_PATH = '/api/v1/lounge/auth/x';

/** Maximum lifetime of a single-use PKCE authorization transaction (10 minutes). */
export const XOAUTH2_PKCE_TTL_MS = 10 * 60 * 1000;

const HKDF_SALT = 'rebecca-lounge-x-oauth2-pkce-v1';
const HKDF_INFO = 'aes-256-gcm-pkce-cookie-key';
const AES_256_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;
const PKCE_RANDOM_BYTES = 32;

/** Server-sealed OAuth 2.0 PKCE state payload persisted strictly in an `HttpOnly` cookie. */
export interface SealedXOAuth2PkceState {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expMs: number;
}

/** Generated cryptographic OAuth 2.0 PKCE (`S256`) parameters. */
export interface GeneratedXOAuth2PkcePair {
  readonly state: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

function deriveAes256GcmKey(secret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, AES_256_KEY_BYTES),
  );
}

/**
 * Generates high-entropy CSRF `state`, RFC 7636 `codeVerifier`, and SHA-256 `codeChallenge`
 * server-side using `node:crypto`.
 */
export function generateXOAuth2PkcePair(): GeneratedXOAuth2PkcePair {
  const state = crypto.randomBytes(PKCE_RANDOM_BYTES).toString('base64url');
  const codeVerifier = crypto.randomBytes(PKCE_RANDOM_BYTES).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

/**
 * Constant-time UTF-8 string comparison preventing timing side-channels on CSRF `state` checks.
 */
export function isConstantTimeStringEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

/**
 * Encrypts and authenticates a PKCE transaction payload using AES-256-GCM keyed via HKDF from
 * the active version of `keyring`.
 *
 * @throws Error When the active key version is missing from `keyring`.
 */
export function sealXOAuth2PkceCookie(
  payload: SealedXOAuth2PkceState,
  keyring: TrialHmacKeyring,
): string {
  const secret = keyring.keys.get(keyring.activeVersion);
  if (!secret) {
    throw new Error(`Missing secret for active key version ${keyring.activeVersion}`);
  }
  const key = deriveAes256GcmKey(secret);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: GCM_AUTH_TAG_BYTES,
  });
  const aad = Buffer.from(`v${keyring.activeVersion}`, 'utf8');
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v${keyring.activeVersion}.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

/**
 * Extracts the named cookie value from an HTTP `Cookie` header per RFC 6265.
 */
export function readCookieFromHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const segments = cookieHeader.split(';');
  for (const segment of segments) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = segment.slice(0, eqIndex).trim();
    if (name === cookieName) {
      const value = segment.slice(eqIndex + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/**
 * Decrypts, authenticates, and validates expiration of the `HttpOnly` PKCE `__session` cookie.
 * Returns `null` on missing, tampered, unknown-key-version, malformed, or expired cookies.
 */
export function openXOAuth2PkceCookie(
  cookieHeader: string | undefined,
  keyring: TrialHmacKeyring,
  nowMs: number = Date.now(),
): SealedXOAuth2PkceState | null {
  const rawToken = readCookieFromHeader(cookieHeader, XOAUTH2_PKCE_COOKIE_NAME);
  if (!rawToken) {
    return null;
  }
  const parts = rawToken.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const [versionTag, ivB64, tagB64, ciphertextB64] = parts;
  if (!/^v[1-9][0-9]*$/.test(versionTag)) {
    return null;
  }
  const keyVersion = Number.parseInt(versionTag.slice(1), 10);
  const secret = keyring.keys.get(keyVersion);
  if (!secret) {
    return null;
  }

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(ciphertextB64, 'base64url');
    if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_AUTH_TAG_BYTES) {
      return null;
    }
    const key = deriveAes256GcmKey(secret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: GCM_AUTH_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(versionTag, 'utf8'));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(decrypted);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate['state'] !== 'string' ||
      candidate['state'].length === 0 ||
      typeof candidate['codeVerifier'] !== 'string' ||
      candidate['codeVerifier'].length === 0 ||
      typeof candidate['redirectUri'] !== 'string' ||
      candidate['redirectUri'].length === 0 ||
      typeof candidate['expMs'] !== 'number' ||
      !Number.isFinite(candidate['expMs']) ||
      nowMs > candidate['expMs']
    ) {
      return null;
    }
    return {
      state: candidate['state'],
      codeVerifier: candidate['codeVerifier'],
      redirectUri: candidate['redirectUri'],
      expMs: candidate['expMs'],
    };
  } catch {
    return null;
  }
}

/** Builds the `Set-Cookie` header storing the sealed PKCE transaction strictly in an `HttpOnly` cookie. */
export function buildXOAuth2PkceSetCookieHeader(sealedValue: string, secure: boolean): string {
  const maxAgeSeconds = Math.floor(XOAUTH2_PKCE_TTL_MS / 1000);
  const attrs = [
    `${XOAUTH2_PKCE_COOKIE_NAME}=${sealedValue}`,
    `Path=${XOAUTH2_PKCE_COOKIE_PATH}`,
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

/** Builds the `Set-Cookie` header clearing the single-use PKCE cookie immediately after exchange. */
export function buildXOAuth2PkceClearCookieHeader(secure: boolean): string {
  const attrs = [
    `${XOAUTH2_PKCE_COOKIE_NAME}=`,
    `Path=${XOAUTH2_PKCE_COOKIE_PATH}`,
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}
