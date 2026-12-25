import { isDeployedCloudRuntime } from '@rebecca/types';
import {
  deriveSupportTransactionId,
  maskSessionId,
  sanitizeTransactionIdForLog,
} from '../../src/features/support/transactionId.utils';

describe('transactionId.utils', () => {
  describe('deriveSupportTransactionId', () => {
    it('derives a deterministic, fixed-length SHA-256 tx_ ID without exposing the session suffix', () => {
      const sampleSuffix = 'sample_session_suffix_0001';
      const sessionId = `cs_live_${sampleSuffix}`;

      const first = deriveSupportTransactionId(sessionId);
      const second = deriveSupportTransactionId(`  ${sessionId}  `);

      expect(first).toMatch(/^tx_[0-9a-f]{32}$/);
      expect(second).toBe(first);
      expect(first).not.toContain(sampleSuffix);
      expect(first).not.toContain('live_');
    });

    it('produces distinct IDs for different Stripe Checkout Session IDs', () => {
      const idA = deriveSupportTransactionId('cs_test_session_alpha');
      const idB = deriveSupportTransactionId('cs_test_session_beta');

      expect(idA).not.toBe(idB);
    });

    it('throws when sessionId is empty or whitespace-only', () => {
      expect(() => deriveSupportTransactionId('')).toThrow(
        'Stripe Checkout Session ID must not be empty',
      );
      expect(() => deriveSupportTransactionId('   \t\n ')).toThrow(
        'Stripe Checkout Session ID must not be empty',
      );
    });
  });

  describe('maskSessionId', () => {
    it('masks normal session IDs while keeping short prefix and suffix', () => {
      expect(maskSessionId('cs_live_1234567890abcdef')).toBe('cs_liv...cdef');
    });

    it('returns *** for empty or short session IDs (length <= 10)', () => {
      expect(maskSessionId('')).toBe('***');
      expect(maskSessionId('1234567890')).toBe('***');
    });

    it('strips CR/LF characters before masking', () => {
      expect(maskSessionId('cs_live_\r\n1234567890\nabcd')).toBe('cs_liv...abcd');
    });
  });

  describe('sanitizeTransactionIdForLog', () => {
    it('returns non-reversible hashed tx_<32-hex> IDs verbatim', () => {
      const hashed = deriveSupportTransactionId('cs_live_example_session_001');
      expect(sanitizeTransactionIdForLog(hashed)).toBe(hashed);
    });

    it('masks legacy reversible tx_live_ / tx_test_ IDs so session suffixes cannot leak', () => {
      const legacyId = 'tx_live_example_legacy_session_0001';
      const sanitized = sanitizeTransactionIdForLog(legacyId);
      expect(sanitized).toBe('tx_live_...0001');
      expect(sanitized).not.toContain('example_legacy_session');
    });

    it('returns tx_*** for short legacy or malformed IDs and strips CR/LF', () => {
      expect(sanitizeTransactionIdForLog('tx_short')).toBe('tx_***');
      expect(sanitizeTransactionIdForLog('tx_12345678901')).toBe('tx_***');
      expect(sanitizeTransactionIdForLog('tx_123456789012')).toBe('tx_12345...9012');
      expect(sanitizeTransactionIdForLog('tx_test_' + 'a'.repeat(32))).toBe('tx_test_...aaaa');
      expect(sanitizeTransactionIdForLog('tx_live_\r\nSecretSuffix1234')).toBe('tx_live_...1234');
    });
  });

  describe('maskSessionId boundary length', () => {
    it('masks length 11 while redacting length 10', () => {
      expect(maskSessionId('12345678901')).toBe('123456...8901');
    });
  });

  describe('isDeployedCloudRuntime', () => {
    it('treats production, staging, K_SERVICE, and non-emulated FUNCTION_TARGET as cloud runtimes', () => {
      expect(isDeployedCloudRuntime({})).toBe(false);
      expect(isDeployedCloudRuntime({ NODE_ENV: '  PRODUCTION  ' })).toBe(true);
      expect(isDeployedCloudRuntime({ NODE_ENV: '  STAGING  ' })).toBe(true);
      expect(isDeployedCloudRuntime({ NODE_ENV: 'development', K_SERVICE: '   ' })).toBe(false);
      expect(isDeployedCloudRuntime({ K_SERVICE: 'bot-svc', FUNCTIONS_EMULATOR: 'true' })).toBe(true);
      expect(isDeployedCloudRuntime({ FUNCTION_TARGET: 'fn', FUNCTIONS_EMULATOR: 'false' })).toBe(true);
      expect(isDeployedCloudRuntime({ FUNCTION_TARGET: 'fn', FUNCTIONS_EMULATOR: ' TRUE ' })).toBe(false);
    });
  });
});
