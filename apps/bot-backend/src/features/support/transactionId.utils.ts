/**
 * @fileoverview Non-reversible transaction ID derivation for Stripe Checkout supporter transactions.
 * Re-exports shared log-redaction helpers from `@rebecca/types` for a single source of truth.
 */

import crypto from 'node:crypto';

export { maskSessionId, sanitizeTransactionIdForLog } from '@rebecca/types';

const SUPPORT_TX_DOMAIN_PREFIX = 'rebecca:support-tx:v1:';

/**
 * Derives a deterministic, non-reversible Firestore document ID from a Stripe Checkout Session ID.
 *
 * Preserves atomic `doc(id).create()` idempotency between concurrent Stripe webhook delivery and
 * `verify-session` auto-sync while preventing log readers from reconstructing the bearer session ID.
 *
 * @throws Error When `sessionId` is empty or whitespace-only.
 */
export function deriveSupportTransactionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!trimmed) {
    throw new Error('Stripe Checkout Session ID must not be empty when deriving transactionId');
  }
  const digest = crypto
    .createHash('sha256')
    .update(SUPPORT_TX_DOMAIN_PREFIX + trimmed, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `tx_${digest}`;
}
