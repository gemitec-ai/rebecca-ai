import { beforeUserSignedIn, HttpsError } from 'firebase-functions/v2/identity';
import { getFirestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';

/**
 * Blocking Function that executes before a user is signed in via Firebase Authentication.
 *
 * Verifies that the attempting user's email is present in the `admin_users` Firestore collection
 * with status === 'ACTIVE' and role === 'ADMIN'. If not authorized, it throws an HttpsError to immediately abort
 * the sign-in process, ensuring zero tokens and zero sessions are established for unauthorized accounts.
 *
 * Identity Platform Invariant: Lounge user tenants MUST keep `inheritance.blockingFunctions = false`
 * so this project-level trigger only runs for root admin dashboard sign-ins; the `user?.tenantId`
 * rejection below serves as defense-in-depth in case inheritance is misconfigured.
 */
export const beforeAdminSignIn = beforeUserSignedIn(async (event) => {
  const user = event.data;
  if (user?.tenantId) {
    logger.warn('[Security Alert] Blocked tenant-scoped sign-in attempt', { uid: user.uid });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Tenant accounts are not permitted to access the admin dashboard.'
    );
  }

  const email = user?.email?.toLowerCase().trim();

  if (!email) {
    throw new HttpsError(
      'invalid-argument',
      'An authenticated email address is required to access the admin dashboard.'
    );
  }

  if (user?.emailVerified !== true) {
    logger.warn('[Security Alert] Blocked sign-in attempt with unverified email', { uid: user?.uid });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: A verified email address is required to access the admin dashboard.'
    );
  }

  if (!user?.uid) {
    logger.warn('[Security Alert] Blocked sign-in attempt missing UID');
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Administrator identity is required.'
    );
  }

  const db = getFirestore();
  const adminSnapshot = await db
    .collection('admin_users')
    .where('uid', '==', user.uid)
    .where('email', '==', email)
    .where('status', '==', 'ACTIVE')
    .limit(2)
    .get();

  if (adminSnapshot.empty) {
    logger.warn('[Security Alert] Blocked unauthorized sign-in attempt', { uid: user?.uid });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Your account is not registered as an authorized administrator.'
    );
  }

  if (adminSnapshot.size > 1) {
    logger.warn('[Security Alert] Duplicate active admin_users records detected; failing closed', {
      uid: user?.uid,
    });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Ambiguous administrator record configuration.'
    );
  }

  const adminDoc = adminSnapshot.docs[0].data();
  if (!adminDoc.uid || adminDoc.uid !== user?.uid) {
    logger.warn('[Security Alert] Blocked sign-in attempt with mismatched UID', {
      uid: user?.uid,
      expectedUid: adminDoc.uid,
    });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Administrator identity mismatch.'
    );
  }

  if (adminDoc.role !== 'ADMIN') {
    logger.warn('[Security Alert] Blocked sign-in attempt with non-ADMIN role', {
      uid: user?.uid,
      role: adminDoc.role,
    });
    throw new HttpsError(
      'permission-denied',
      'Access Denied: Insufficient role privileges.'
    );
  }

  // Issue custom claims embedded into the cryptographically signed JWT
  return {
    customClaims: {
      role: 'ADMIN',
      admin: true,
    },
  };
});
