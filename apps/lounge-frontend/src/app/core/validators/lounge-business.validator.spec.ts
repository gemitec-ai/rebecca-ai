import type { LoungeUserDisclaimerConsent } from '@rebecca/types';
import {
  assertNonEmptyChatMessage,
  assertValidDeleteAccountRequest,
  assertValidPreCheckoutConsent,
  assertValidReconsentSubmission,
  assertValidSignUpConsent,
} from './lounge-business.validator';

const VALID_CONSENT: LoungeUserDisclaimerConsent = {
  disclaimerVersion: 2,
  agreedToGeminiTrainingUsage: true,
  agreedToZeroPiiProhibition: true,
  agreedToOneWayMemoryIsolation: true,
  agreedToNonEeaEligibility: true,
  scrolledToBottomAt: '2026-11-24T00:00:00.000Z',
  consentedAt: '2026-11-24T00:00:01.000Z',
};

describe('lounge-business.validator', () => {
  describe('assertValidSignUpConsent', () => {
    it('accepts complete consent in Phase 1 and Phase 2', () => {
      expect(() => assertValidSignUpConsent(VALID_CONSENT, false)).not.toThrow();
      expect(() =>
        assertValidSignUpConsent({ ...VALID_CONSENT, agreedToNonEeaEligibility: false }, true),
      ).not.toThrow();
    });

    it.each([
      ['agreedToGeminiTrainingUsage'],
      ['agreedToZeroPiiProhibition'],
      ['agreedToOneWayMemoryIsolation'],
    ] as const)('rejects sign-up when %s is false', (clause) => {
      expect(() => assertValidSignUpConsent({ ...VALID_CONSENT, [clause]: false }, true)).toThrow(
        /Mandatory disclaimer terms/,
      );
    });

    it('rejects missing non-EEA confirmation during Phase 1', () => {
      expect(() =>
        assertValidSignUpConsent({ ...VALID_CONSENT, agreedToNonEeaEligibility: false }, false),
      ).toThrow(/Non-EEA eligibility/);
      expect(() =>
        assertValidSignUpConsent({ ...VALID_CONSENT, agreedToNonEeaEligibility: undefined }, false),
      ).toThrow(/Non-EEA eligibility/);
    });
  });

  describe('assertValidReconsentSubmission', () => {
    it('accepts matching version with all mandatory clauses confirmed', () => {
      expect(() => assertValidReconsentSubmission(VALID_CONSENT, 2, false)).not.toThrow();
      expect(() =>
        assertValidReconsentSubmission(
          { ...VALID_CONSENT, agreedToNonEeaEligibility: undefined },
          2,
          true,
        ),
      ).not.toThrow();
    });

    it.each([
      ['agreedToGeminiTrainingUsage'],
      ['agreedToZeroPiiProhibition'],
      ['agreedToOneWayMemoryIsolation'],
    ] as const)('rejects re-consent when %s is false', (clause) => {
      expect(() =>
        assertValidReconsentSubmission({ ...VALID_CONSENT, [clause]: false }, 2, true),
      ).toThrow(/Mandatory disclaimer clauses/);
    });

    it('rejects missing non-EEA confirmation in Phase 1', () => {
      expect(() =>
        assertValidReconsentSubmission(
          { ...VALID_CONSENT, agreedToNonEeaEligibility: false },
          2,
          false,
        ),
      ).toThrow(/Non-EEA eligibility/);
    });

    it('rejects mismatched disclaimer version', () => {
      expect(() => assertValidReconsentSubmission(VALID_CONSENT, 3, true)).toThrow(
        /Consent version 2 must match active version 3/,
      );
    });
  });

  describe('assertValidDeleteAccountRequest', () => {
    it('accepts only when both irreversible deletion and no-refund confirmations are true', () => {
      expect(() =>
        assertValidDeleteAccountRequest({
          confirmedIrreversibleDeletion: true,
          confirmedNoRefundForRemainingTurns: true,
        }),
      ).not.toThrow();
    });

    it.each([
      [true, false],
      [false, true],
      [false, false],
    ])('rejects irreversible=%s, noRefund=%s', (irreversible, noRefund) => {
      expect(() =>
        assertValidDeleteAccountRequest({
          confirmedIrreversibleDeletion: irreversible,
          confirmedNoRefundForRemainingTurns: noRefund,
        }),
      ).toThrow(/Both irreversible deletion/);
    });
  });

  describe('assertNonEmptyChatMessage', () => {
    it('returns trimmed text for non-empty content', () => {
      expect(assertNonEmptyChatMessage('  hello lounge  ')).toBe('hello lounge');
    });

    it.each(['', '   ', '\n\t'])('rejects blank input %j', (raw) => {
      expect(() => assertNonEmptyChatMessage(raw)).toThrow(/cannot be empty/);
    });
  });

  describe('assertValidPreCheckoutConsent', () => {
    it('accepts when all three ASCT disclosures are confirmed', () => {
      expect(() =>
        assertValidPreCheckoutConsent({
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        }),
      ).not.toThrow();
    });

    it.each([
      [{ acceptedPurchaseDisclosure: false, acceptedAutoRenewalOptIn: true, confirmedAdultOrParentalConsent: true }],
      [{ acceptedPurchaseDisclosure: true, acceptedAutoRenewalOptIn: false, confirmedAdultOrParentalConsent: true }],
      [{ acceptedPurchaseDisclosure: true, acceptedAutoRenewalOptIn: true, confirmedAdultOrParentalConsent: false }],
    ])('rejects incomplete disclosure %j', (consent) => {
      expect(() => assertValidPreCheckoutConsent(consent)).toThrow(/pre-checkout disclosures/);
    });
  });
});
