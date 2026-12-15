import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import type {
  ILoungeAuthVerifierPort,
  LoungeVerifiedIdentity,
} from '../ports/loungeAuthVerifier.port';
import { LoungeAuthError, LoungeHttpError } from '../../../utils/errors';
import type { IFirebaseIdentityClient } from '../ports/firebaseIdentity.port';

/** Ensures a named or default Firebase identity app exists and returns a tenant-aware client. */
export function createFirebaseIdentityClient(
  projectId: string,
  tenantId?: string,
  appName = 'lounge-bff-auth',
  serviceAccountId?: string,
): IFirebaseIdentityClient {
  let app: App;
  const existing = getApps().find((candidate) => candidate.name === appName);
  if (existing) {
    app = existing;
  } else {
    const appOptions: { projectId?: string; serviceAccountId?: string } = {};
    if (projectId) {
      appOptions.projectId = projectId;
    }
    if (serviceAccountId) {
      appOptions.serviceAccountId = serviceAccountId;
    }
    app =
      getApps().length > 0 && !projectId && !serviceAccountId
        ? getApp()
        : initializeApp(Object.keys(appOptions).length > 0 ? appOptions : undefined, appName);
  }
  const baseAuth: Auth = getAuth(app);
  return tenantId ? baseAuth.tenantManager().authForTenant(tenantId) : baseAuth;
}

const PRODUCTION_X_USER_ID_PATTERN = /^[0-9]{1,32}$/;
const EMULATOR_X_USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FALLBACK_AVATAR_PATH = 'assets/gemitec_icon.svg';

const CLIENT_TOKEN_ERROR_CODES = new Set<string>([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/invalid-id-token',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/mismatching-tenant-id',
]);

function extractFirebaseErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const rawCode = (err as { readonly code?: unknown }).code;
    if (typeof rawCode === 'string' && rawCode.trim().length > 0) {
      return rawCode.trim();
    }
  }
  return undefined;
}

function readStringClaim(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function sanitizeHttpsAvatarUrl(raw: string | undefined): string {
  if (!raw) {
    return FALLBACK_AVATAR_PATH;
  }
  if (raw === FALLBACK_AVATAR_PATH) {
    return FALLBACK_AVATAR_PATH;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Reject non-URL / non-HTTPS picture claims safely to default crest.
  }
  return FALLBACK_AVATAR_PATH;
}

function extractTwitterProviderId(decoded: DecodedIdToken, isEmulator: boolean): string | undefined {
  const idPattern = isEmulator ? EMULATOR_X_USER_ID_PATTERN : PRODUCTION_X_USER_ID_PATTERN;
  const firebaseMeta = decoded.firebase as
    | {
        readonly identities?: Readonly<Record<string, unknown>>;
        readonly sign_in_provider?: unknown;
      }
    | undefined;
  const identities = firebaseMeta?.identities;
  if (identities && Array.isArray(identities['twitter.com'])) {
    const first = identities['twitter.com'][0];
    if (typeof first === 'string') {
      const trimmed = first.trim();
      if (trimmed.length > 0 && idPattern.test(trimmed)) {
        return trimmed;
      }
    }
  }
  if (firebaseMeta?.sign_in_provider === 'custom') {
    const claims = decoded as Readonly<Record<string, unknown>>;
    const customXUserId = readStringClaim(claims, 'xUserId');
    if (
      customXUserId &&
      idPattern.test(customXUserId) &&
      decoded.uid === `x_${customXUserId}`
    ) {
      return customXUserId;
    }
  }
  return undefined;
}

function normalizeHandle(raw: string | undefined, fallbackUid: string): string {
  const cleaned = raw?.replace(/^@+/, '').trim();
  const base = cleaned && cleaned.length > 0 ? cleaned : `member_${fallbackUid.slice(0, 8)}`;
  return `@${base}`;
}

/**
 * Firebase Authentication verifier validating RS256 / Auth Emulator JWTs
 * and extracting mandatory 1:1 X (`twitter.com`) identity metadata.
 */
export class FirebaseLoungeAuthVerifier implements ILoungeAuthVerifierPort {
  constructor(
    private readonly authClient: IFirebaseIdentityClient,
    private readonly isEmulator: boolean = false,
  ) {}

  /**
   * Verifies an incoming Firebase ID token (with revocation check outside Auth Emulator)
   * and maps it to a typed `LoungeVerifiedIdentity`. Distinguishes client token rejections (`401`)
   * from Identity Platform / IAM / network outages (`503`).
   *
   * @throws LoungeAuthError When token is invalid, expired, revoked, mismatched tenant (`401`), or lacks X linkage (`403`).
   * @throws LoungeHttpError Status `503` when Firebase Auth verification fails due to infrastructure/IAM error.
   */
  public async verifyBearerToken(idToken: string): Promise<LoungeVerifiedIdentity> {
    let decoded: DecodedIdToken;
    try {
      decoded = await this.authClient.verifyIdToken(idToken, !this.isEmulator);
    } catch (err) {
      const code = extractFirebaseErrorCode(err);
      if (code && CLIENT_TOKEN_ERROR_CODES.has(code)) {
        throw new LoungeAuthError(401, 'Invalid or expired authentication token', { cause: err });
      }
      throw new LoungeHttpError(503, 'Authentication service temporarily unavailable', {
        code: 'AUTH_SERVICE_UNAVAILABLE',
        cause: err,
      });
    }

    const claims = decoded as Readonly<Record<string, unknown>>;
    const xUserId =
      extractTwitterProviderId(decoded, this.isEmulator) ??
      (this.isEmulator ? readStringClaim(claims, 'x_user_id') ?? `emu_${decoded.uid}` : undefined);

    if (!xUserId) {
      throw new LoungeAuthError(403, 'Firebase account must be linked to an X (Twitter) provider');
    }

    const rawHandle = readStringClaim(claims, 'xHandle') ?? readStringClaim(claims, 'screen_name');
    const displayName =
      readStringClaim(claims, 'name') ??
      readStringClaim(claims, 'xHandle') ??
      `Member ${decoded.uid.slice(0, 6)}`;
    const avatarUrl = sanitizeHttpsAvatarUrl(readStringClaim(claims, 'picture'));

    return {
      uid: decoded.uid,
      xUserId,
      xHandle: normalizeHandle(rawHandle, decoded.uid),
      displayName,
      avatarUrl,
    };
  }
}
