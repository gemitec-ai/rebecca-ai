import { Response, NextFunction } from 'express';
import { type DecodedIdToken } from 'firebase-admin/auth';
import { COLLECTIONS } from '@rebecca/db/schema';
import { isDeployedCloudRuntime, type AdminRole } from '@rebecca/types';
import { AuthenticatedRequest, AuthenticatedUser } from '../types/auth';
import { getAdminAuth, getAdminFirestore } from '../lib/firebase';
import { logger } from '../utils/logger';

export { AuthenticatedRequest, AuthenticatedUser };

const FIREBASE_CLIENT_AUTH_ERROR_CODES = new Set<string>([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/invalid-id-token',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/mismatching-tenant-id',
]);

function extractFirebaseAuthCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const rawCode = (error as { readonly code?: unknown }).code;
    if (typeof rawCode === 'string' && rawCode.trim().length > 0) {
      return rawCode.trim();
    }
  }
  return undefined;
}

/**
 * Resolves the administrator authorization and role directly from the Firestore `admin_users` collection
 * (Single Source of Truth) without in-memory caching to guarantee immediate revocation, UID binding, and role enforcement.
 */
async function resolveAdminAuthorization(uid: string, email: string): Promise<{
  authorized: boolean;
  role?: AdminRole;
  revoked?: boolean;
  insufficientRole?: boolean;
  uidMismatch?: boolean;
  duplicateRecord?: boolean;
}> {
  const snapshot = await getAdminFirestore()
    .collection(COLLECTIONS.ADMIN_USERS)
    .where('uid', '==', uid)
    .where('email', '==', email)
    .limit(2)
    .get();

  if (snapshot.empty) {
    return { authorized: false };
  }

  if (snapshot.size > 1) {
    return { authorized: false, duplicateRecord: true };
  }

  const data = snapshot.docs[0].data();
  if (data.status === 'REVOKED' || data.status !== 'ACTIVE') {
    return { authorized: false, revoked: true };
  }

  if (!data.uid || data.uid !== uid) {
    return { authorized: false, uidMismatch: true };
  }

  if (data.role !== 'ADMIN') {
    return { authorized: false, insufficientRole: true };
  }

  return { authorized: true, role: 'ADMIN' };
}

/**
 * Middleware that verifies Firebase Authentication JWT tokens and enforces Role-Based Access Control (RBAC).
 *
 * Ensures that dashboard endpoints are protected from unauthorized access by:
 * 1. Validating the Bearer token signature and revocation state (`checkRevoked = true`) with Firebase Admin SDK
 *    while distinguishing client token failures (`401`) from IAM/infrastructure outages (`503`).
 * 2. Explicitly rejecting Identity Platform multi-tenant tokens (`firebase.tenant`).
 * 3. Requiring `email_verified === true` on the decoded token to prevent unverified account spoofing.
 * 4. Verifying against the `admin_users` Firestore collection (Single Source of Truth) on every request
 *    that the account exists, matches the immutable Firebase Auth `uid`, has `status === 'ACTIVE'`,
 *    and holds `role === 'ADMIN'`.
 *
 * @param req - The Express Request object.
 * @param res - The Express Response object.
 * @param next - The Express NextFunction callback to pass control to the next middleware.
 * @returns A promise that resolves when the verification process is complete.
 */
export const verifyAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  // Allow OPTIONS requests for CORS
  if (req.method === 'OPTIONS') {
    next();
    return;
  }

  // Bypass auth for local development ONLY outside deployed cloud runtimes,
  // against a local emulator, AND with NO_AUTH=true explicitly set.
  if (
    !isDeployedCloudRuntime(process.env) &&
    process.env.NO_AUTH === 'true' &&
    Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST?.trim())
  ) {
    req.user = { uid: 'local-dev-admin', email: 'admin@example.com', email_verified: true, role: 'ADMIN' };
    next();
    return;
  }

  let token: string | undefined;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split('Bearer ')[1]?.trim();
  }

  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header' });
    return;
  }

  let decodedToken: DecodedIdToken;
  try {
    // Pass checkRevoked = true so tokens from revoked sessions are immediately rejected
    decodedToken = await getAdminAuth().verifyIdToken(token, true);
  } catch (error) {
    const code = extractFirebaseAuthCode(error);
    if (code && FIREBASE_CLIENT_AUTH_ERROR_CODES.has(code)) {
      logger.warn('Firebase Auth Verification Error', {
        code,
        error: error instanceof Error ? error.message : String(error),
      });
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }

    const normalized =
      error instanceof Error ? error : new Error('Firebase Auth infrastructure verification failure');
    logger.error('Firebase Auth infrastructure verification failure', normalized, {
      ...(code ? { code } : {}),
    });
    res.status(503).json({ error: 'Service Unavailable: Authentication service error' });
    return;
  }

  const tenantClaim = decodedToken.firebase?.tenant;
  if (typeof tenantClaim === 'string' && tenantClaim.trim().length > 0) {
    logger.warn('[Security Alert] Tenant-scoped token rejected on admin dashboard', { uid: decodedToken.uid });
    res.status(403).json({ error: 'Forbidden: Tenant accounts are not permitted.' });
    return;
  }

  const email = decodedToken.email?.toLowerCase().trim();
  if (decodedToken.email_verified !== true) {
    logger.warn('[Security Alert] Unverified email attempted admin access', { uid: decodedToken.uid });
    res.status(403).json({ error: 'Forbidden: Verified email address is required.' });
    return;
  }

  if (email && decodedToken.uid) {
    let authResult: Awaited<ReturnType<typeof resolveAdminAuthorization>>;
    try {
      authResult = await resolveAdminAuthorization(decodedToken.uid, email);
    } catch (error) {
      const normalized =
        error instanceof Error ? error : new Error('Failed to query admin_users authorization in Firestore');
      logger.error('Failed to query admin_users authorization in Firestore', normalized, {
        uid: decodedToken.uid,
      });
      res.status(503).json({ error: 'Service Unavailable: Authorization lookup failed' });
      return;
    }

    const { authorized, role, revoked, insufficientRole, uidMismatch, duplicateRecord } = authResult;
    if (duplicateRecord) {
      logger.warn('[Security Alert] Duplicate admin_users records detected; failing closed', {
        uid: decodedToken.uid,
      });
      res.status(403).json({ error: 'Forbidden: Ambiguous administrator record configuration.' });
      return;
    }
    if (revoked) {
      logger.warn('[Security Alert] Revoked admin attempted access', { uid: decodedToken.uid });
      res.status(403).json({ error: 'Forbidden: Your admin access has been revoked.' });
      return;
    }
    if (uidMismatch) {
      logger.warn('[Security Alert] Admin UID mismatch detected', { uid: decodedToken.uid });
      res.status(403).json({ error: 'Forbidden: Administrator identity mismatch.' });
      return;
    }
    if (insufficientRole) {
      logger.warn('[Security Alert] Insufficient role privileges for user', { uid: decodedToken.uid });
      res.status(403).json({ error: 'Forbidden: Insufficient role privileges.' });
      return;
    }
    if (authorized && role === 'ADMIN') {
      req.user = { ...decodedToken, role };
      next();
      return;
    }
  }

  logger.warn('[Security Alert] Access denied for user', { uid: decodedToken.uid });
  res.status(403).json({ error: 'Forbidden: Access denied. You do not have administrative privileges.' });
};
