import {
  LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  type LoungeUserDoc,
} from '@rebecca/types';
import type { ILoungeAuthRepository } from '../features/auth/repositories/loungeAuth.repository';
import {
  assertGeoEligibleForPhase,
  type LoungeGeoCompliancePolicy,
  type ResolvedClientGeo,
} from '../utils/clientGeo';
import { LoungeAuthError } from '../utils/errors';

/** Optional localized/endpoint-specific error strings for active-user access guards. */
export interface LoungeUserGuardMessages {
  readonly notFoundMessage?: string;
  readonly inactiveMessage?: string;
  readonly deletingMessage?: string;
}

/**
 * Tier 1 guard: verifies that `user` exists and is NOT currently `DELETING`.
 * Explicitly permits both `ACTIVE` and `SUSPENDED` users so suspended users can view
 * status notices, chat/gallery history, receipts, cancellation portals, and announcements.
 *
 * @throws LoungeAuthError `401` when `user` is missing, or `403 ACCOUNT_DELETING` when `user.status === 'DELETING'`.
 */
export function assertRegisteredNonDeletingUserStatus(
  user: LoungeUserDoc | null | undefined,
  messages: LoungeUserGuardMessages = {},
): LoungeUserDoc {
  if (!user) {
    throw new LoungeAuthError(401, messages.notFoundMessage ?? 'Private Lounge user profile not found');
  }
  if (user.status === 'DELETING') {
    throw new LoungeAuthError(
      403,
      messages.deletingMessage ?? 'Private Lounge account is currently being deleted',
      { code: LOUNGE_ERROR_CODE_ACCOUNT_DELETING },
    );
  }
  return user;
}

/**
 * Tier 2 guard: verifies that `user` exists and has `status === 'ACTIVE'`.
 *
 * @throws LoungeAuthError `401` when `user` is missing, `403 ACCOUNT_DELETING` when deleting,
 *   or `403 ACCOUNT_SUSPENDED` when suspended.
 */
export function assertActiveLoungeUserStatus(
  user: LoungeUserDoc | null | undefined,
  messages: LoungeUserGuardMessages = {},
): LoungeUserDoc {
  const registered = assertRegisteredNonDeletingUserStatus(user, messages);
  if (registered.status !== 'ACTIVE') {
    throw new LoungeAuthError(
      403,
      messages.inactiveMessage ?? 'Private Lounge account is suspended',
      { code: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED },
    );
  }
  return registered;
}

/**
 * Loads `lounge_users/{uid}` and enforces existence + non-`DELETING` status (`ACTIVE` or `SUSPENDED`).
 *
 * @throws LoungeAuthError `401` when profile is missing, or `403 ACCOUNT_DELETING` when deleting.
 */
export async function requireRegisteredNonDeletingUser(
  userReader: Pick<ILoungeAuthRepository, 'findUserByUid'>,
  uid: string,
  messages?: LoungeUserGuardMessages,
): Promise<LoungeUserDoc> {
  const user = await userReader.findUserByUid(uid);
  return assertRegisteredNonDeletingUserStatus(user, messages);
}

/**
 * Loads a registered non-deleting Private Lounge user profile (`ACTIVE` or `SUSPENDED`) and enforces
 * Phase 1/2 Geo-IP eligibility against both the request's trusted Geo-IP origin and stored `isEeaResident`.
 *
 * @throws LoungeAuthError `401` when profile is missing, or `403 ACCOUNT_DELETING` when deleting.
 * @throws LoungeForbiddenError `403` when Geo-IP fails Phase 1/2 regional eligibility (`GEO_BLOCKED` / `GEO_UNAVAILABLE`).
 */
export async function requireRegisteredNonDeletingGeoEligibleUser(
  userReader: Pick<ILoungeAuthRepository, 'findUserByUid'>,
  uid: string,
  clientGeo: ResolvedClientGeo | undefined,
  geoPolicy: LoungeGeoCompliancePolicy,
  messages?: LoungeUserGuardMessages,
): Promise<LoungeUserDoc> {
  const user = await requireRegisteredNonDeletingUser(userReader, uid, messages);
  assertGeoEligibleForPhase(clientGeo, geoPolicy, user.isEeaResident);
  return user;
}

/**
 * Loads `lounge_users/{uid}` and enforces existence + `status === 'ACTIVE'`.
 *
 * @throws LoungeAuthError `401` when profile is missing, or `403` when inactive/suspended/deleting.
 */
export async function requireActiveLoungeUser(
  userReader: Pick<ILoungeAuthRepository, 'findUserByUid'>,
  uid: string,
  messages?: LoungeUserGuardMessages,
): Promise<LoungeUserDoc> {
  const user = await userReader.findUserByUid(uid);
  return assertActiveLoungeUserStatus(user, messages);
}

/**
 * Loads an active Private Lounge user profile and enforces Phase 1/2 Geo-IP eligibility
 * against both the request's trusted Geo-IP origin and the stored `isEeaResident` flag.
 *
 * @throws LoungeAuthError `401` when profile is missing, or `403` when inactive/suspended/deleting.
 * @throws LoungeForbiddenError `403` when Geo-IP fails Phase 1/2 regional eligibility (`GEO_BLOCKED` / `GEO_UNAVAILABLE`).
 */
export async function requireActiveGeoEligibleUser(
  userReader: Pick<ILoungeAuthRepository, 'findUserByUid'>,
  uid: string,
  clientGeo: ResolvedClientGeo | undefined,
  geoPolicy: LoungeGeoCompliancePolicy,
  messages?: LoungeUserGuardMessages,
): Promise<LoungeUserDoc> {
  const user = await requireActiveLoungeUser(userReader, uid, messages);
  assertGeoEligibleForPhase(clientGeo, geoPolicy, user.isEeaResident);
  return user;
}
