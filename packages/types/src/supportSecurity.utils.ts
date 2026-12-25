/**
 * Pure, browser-safe log-redaction helpers for Stripe Checkout supporter identifiers.
 * Shared across `bot-backend` and `dashboard-backend` so legacy reversible transaction IDs
 * (`tx_live_...` / `tx_test_...`) cannot leak bearer session suffixes in logs.
 */

const HASHED_TX_ID_PATTERN = /^tx_[0-9a-f]{32}$/;

/** Strips CR/LF characters before writing untrusted or externally-derived identifiers to logs. */
function stripCrlf(value: string): string {
  return value.replace(/[\r\n]/g, '');
}

/**
 * Redacts a Stripe Checkout Session ID before writing to application logs
 * so bearer download tokens cannot be reconstructed by log readers.
 */
export function maskSessionId(sessionId: string): string {
  const clean = stripCrlf(sessionId);
  if (!clean || clean.length <= 10) {
    return '***';
  }
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

/**
 * Returns a log-safe representation of a support transaction ID.
 *
 * Non-reversible hashed IDs (`tx_<32-hex>`) are emitted verbatim for correlation; legacy IDs
 * derived from raw Stripe session suffixes (e.g. `tx_live_...`) or malformed values are masked
 * so secrets cannot be reconstructed from historical records, error messages, or retry logs.
 */
export function sanitizeTransactionIdForLog(transactionId: string): string {
  const clean = stripCrlf(transactionId);
  if (HASHED_TX_ID_PATTERN.test(clean)) {
    return clean;
  }
  if (clean.length > 14) {
    if (clean.startsWith('tx_live_') || clean.startsWith('tx_test_')) {
      return `${clean.slice(0, 8)}...${clean.slice(-4)}`;
    }
    return `tx_***...${clean.slice(-4)}`;
  }
  return 'tx_***';
}
