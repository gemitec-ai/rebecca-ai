import {
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  type LoungeInternalSuspendRequestDto,
  type LoungeInternalUnsuspendRequestDto,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSubscriptionAction,
} from '@rebecca/types';
import { LoungeValidationError } from '../../../utils/errors';

const SUSPENSION_CATEGORIES: readonly LoungeSuspensionCategory[] = [
  'TOS_VIOLATION',
  'DISPUTE_HOLD',
  'COMPLIANCE_INVESTIGATION',
];

const SUBSCRIPTION_ACTIONS: readonly LoungeSuspensionSubscriptionAction[] = [
  'cancel_at_period_end',
  'cancel_immediately',
];

const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function stripControlChars(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Validates a target Private Lounge UID path parameter strictly.
 *
 * @throws LoungeValidationError When `rawUid` is missing or contains invalid characters.
 */
export function parseAndValidateTargetUid(rawUid: unknown): string {
  if (typeof rawUid !== 'string') {
    throw new LoungeValidationError('Target user UID must be a string');
  }
  const trimmed = rawUid.trim();
  if (!UID_PATTERN.test(trimmed)) {
    throw new LoungeValidationError('Invalid target user UID format');
  }
  return trimmed;
}

/**
 * Validates and sanitizes `POST /internal/lounge/users/:uid/suspend` payloads.
 *
 * @throws LoungeValidationError When required fields are missing, invalid, or `reason` exceeds 300 chars.
 */
export function parseAndValidateInternalSuspendRequest(
  raw: unknown,
): LoungeInternalSuspendRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Request body must be an object');
  }
  const body = raw as Record<string, unknown>;
  const adminUid = typeof body['adminUid'] === 'string' ? stripControlChars(body['adminUid']) : '';
  if (!UID_PATTERN.test(adminUid)) {
    throw new LoungeValidationError('Field "adminUid" must be a valid identifier');
  }

  const rawCategory = body['suspensionCategory'];
  const suspensionCategory = SUSPENSION_CATEGORIES.find((cat) => cat === rawCategory);
  if (!suspensionCategory) {
    throw new LoungeValidationError(
      `Field "suspensionCategory" must be one of: ${SUSPENSION_CATEGORIES.join(', ')}`,
    );
  }

  const rawAction = body['subscriptionAction'];
  const subscriptionAction = SUBSCRIPTION_ACTIONS.find((act) => act === rawAction);
  if (!subscriptionAction) {
    throw new LoungeValidationError(
      `Field "subscriptionAction" must be one of: ${SUBSCRIPTION_ACTIONS.join(', ')}`,
    );
  }

  let reason: string | undefined;
  if (body['reason'] !== undefined && body['reason'] !== null) {
    if (typeof body['reason'] !== 'string') {
      throw new LoungeValidationError('Field "reason" must be a string');
    }
    const cleaned = stripControlChars(body['reason']);
    if (cleaned.length > LOUNGE_SUSPENSION_REASON_MAX_LENGTH) {
      throw new LoungeValidationError(
        `Field "reason" must not exceed ${LOUNGE_SUSPENSION_REASON_MAX_LENGTH} characters`,
      );
    }
    if (cleaned.length > 0) {
      reason = cleaned;
    }
  }

  return {
    adminUid,
    suspensionCategory,
    subscriptionAction,
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * Validates and sanitizes `POST /internal/lounge/users/:uid/unsuspend` payloads.
 *
 * @throws LoungeValidationError When `adminUid` or `confirmDisputeOverride` is invalid.
 */
export function parseAndValidateInternalUnsuspendRequest(
  raw: unknown,
): LoungeInternalUnsuspendRequestDto {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LoungeValidationError('Request body must be an object');
  }
  const body = raw as Record<string, unknown>;
  const adminUid = typeof body['adminUid'] === 'string' ? stripControlChars(body['adminUid']) : '';
  if (!UID_PATTERN.test(adminUid)) {
    throw new LoungeValidationError('Field "adminUid" must be a valid identifier');
  }
  const rawOverride = body['confirmDisputeOverride'];
  if (rawOverride !== undefined && typeof rawOverride !== 'boolean') {
    throw new LoungeValidationError('Field "confirmDisputeOverride" must be a boolean');
  }
  return {
    adminUid,
    ...(rawOverride !== undefined ? { confirmDisputeOverride: rawOverride } : {}),
  };
}
