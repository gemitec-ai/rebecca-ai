import crypto from 'node:crypto';
import type { TrialHmacKeyring } from './trialGrantHmac';

/**
 * Standard Firebase Hosting / Cloud Run forwarded cookie name (`__session`).
 * Always transmitted strictly with `HttpOnly; SameSite=Lax` (and `Secure` on HTTPS/prod)
 * holding only AES-256-GCM authenticated ciphertext.
 */
export const SEALED_COOKIE_NAME = '__session';

/** Path scoping the transient OAuth PKCE envelope strictly to `/api/v1/lounge/auth/x/*`. */
export const PKCE_FLOW_COOKIE_PATH = '/api/v1/lounge/auth/x';

/** Maximum lifetime of a single-use PKCE redirect round-trip (10 minutes). */
export const PKCE_FLOW_TTL_MS = 10 * 60 * 1000;

const HKDF_SALT = 'rebecca-lounge-sealed-cookie-v1';
const HKDF_INFO = 'aes-256-gcm-envelope-key';
const AES_256_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;
const NONCE_BYTES = 32;

/** Server-sealed transient PKCE payload persisted inside the `__session` envelope. */
export interface SealedPkceEnvelope {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expMs: number;
}

/** Generated RFC 7636 `S256` challenge bundle and CSRF nonce. */
export interface S256ChallengeBundle {
  readonly state: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

function deriveEnvelopeKey(masterMaterial: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', masterMaterial, HKDF_SALT, HKDF_INFO, AES_256_KEY_BYTES),
  );
}

/**
 * Generates high-entropy CSRF state, RFC 7636 verifier, and SHA-256 `S256` challenge
 * server-side using `node:crypto`.
 */
export function generateS256ChallengeBundle(): S256ChallengeBundle {
  const state = crypto.randomBytes(NONCE_BYTES).toString('base64url');
  const codeVerifier = crypto.randomBytes(NONCE_BYTES).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

/** Constant-time UTF-8 string comparison preventing timing side-channels on state verification. */
export function isConstantTimeStringEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

/**
 * Encrypts and authenticates a transient envelope payload using AES-256-GCM keyed via HKDF from
 * the active version of `keyring`.
 *
 * @throws Error When the active key version is missing from `keyring`.
 */
export function sealCookieEnvelope(
  payload: SealedPkceEnvelope,
  keyring: TrialHmacKeyring,
): string {
  const material = keyring.keys.get(keyring.activeVersion);
  if (!material) {
    throw new Error(`Missing HMAC secret for active key version ${keyring.activeVersion}`);
  }
  const key = deriveEnvelopeKey(material);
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

/** Extracts the named cookie value from an HTTP `Cookie` header per RFC 6265. */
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
 * Decrypts, authenticates, and validates expiration of the `HttpOnly` `__session` envelope.
 * Returns `null` on missing, tampered, unknown-key-version, malformed, or expired cookies.
 */
export function openCookieEnvelope(
  cookieHeader: string | undefined,
  keyring: TrialHmacKeyring,
  nowMs: number = Date.now(),
): SealedPkceEnvelope | null {
  const rawEnvelope = readCookieFromHeader(cookieHeader, SEALED_COOKIE_NAME);
  if (!rawEnvelope) {
    return null;
  }
  const parts = rawEnvelope.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const [versionTag, ivB64, tagB64, ciphertextB64] = parts;
  if (!/^v[1-9][0-9]*$/.test(versionTag)) {
    return null;
  }
  const keyVersion = Number.parseInt(versionTag.slice(1), 10);
  const material = keyring.keys.get(keyVersion);
  if (!material) {
    return null;
  }

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(ciphertextB64, 'base64url');
    if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_AUTH_TAG_BYTES) {
      return null;
    }
    const key = deriveEnvelopeKey(material);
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

/** Builds a hardened `Set-Cookie` header storing the sealed transient envelope. */
export function buildTransientSetCookieHeader(
  envelopeValue: string,
  cookiePath: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const attrs = [
    `${SEALED_COOKIE_NAME}=${envelopeValue}`,
    `Path=${cookiePath}`,
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

/** Builds a hardened `Set-Cookie` header immediately clearing the transient envelope cookie. */
export function buildTransientClearCookieHeader(cookiePath: string, secure: boolean): string {
  const attrs = [
    `${SEALED_COOKIE_NAME}=`,
    `Path=${cookiePath}`,
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}
