import { LOUNGE_SUPPORTED_LANGUAGES, type LoungeCurrency, type LoungeProductId } from '@rebecca/types';
import {
  buildCheckoutSubmitMessage,
  STRIPE_CHECKOUT_SUBMIT_MESSAGE_MAX_LENGTH,
} from '../../src/features/billing/domain/loungeCheckoutCopy.helpers';

const PURCHASABLE_PRODUCTS: ReadonlyArray<Exclude<LoungeProductId, 'WELCOME_BONUS_20'>> = [
  'TRIAL_TICKET_50',
  'CHARGE_TICKET_100',
  'STANDARD_MONTHLY',
];

const CURRENCIES: readonly LoungeCurrency[] = ['JPY', 'USD'];

describe('loungeCheckoutCopy.helpers', () => {
  it('generates localized submit messages within Stripe 1200-char limit across all 9 languages, products, and currencies', () => {
    for (const language of LOUNGE_SUPPORTED_LANGUAGES) {
      for (const productId of PURCHASABLE_PRODUCTS) {
        for (const currency of CURRENCIES) {
          const msg = buildCheckoutSubmitMessage({
            productId,
            language,
            validityDays: 60,
            currency,
          });
          expect(msg.trim().length).toBeGreaterThan(20);
          expect(msg.length).toBeLessThanOrEqual(STRIPE_CHECKOUT_SUBMIT_MESSAGE_MAX_LENGTH);

          if (productId === 'STANDARD_MONTHLY') {
            if (language === 'ja') {
              expect(msg).toContain('契約期間の縛り・最低利用期間はありません');
              expect(msg).toContain('自動更新');
              expect(msg).not.toContain('\n');
            } else if (currency === 'JPY') {
              const lines = msg.split('\n');
              expect(lines).toHaveLength(2);
              expect(lines[1]).toContain('契約期間の縛り・最低利用期間はありません');
            } else {
              expect(msg).not.toContain('\n');
              expect(msg).not.toContain('契約期間の縛り');
            }
          } else {
            expect(msg).toContain('60');
            if (language === 'ja') {
              expect(msg).toContain('決済確定日から60日間有効');
              expect(msg).toContain('自動更新はありません');
              expect(msg).not.toContain('\n');
            } else if (currency === 'JPY') {
              const lines = msg.split('\n');
              expect(lines).toHaveLength(2);
              expect(lines[1]).toContain('決済確定日から60日間有効');
            } else {
              expect(msg).not.toContain('\n');
              expect(msg).not.toContain('決済確定日から60日間有効');
            }
          }
        }
      }
    }
  });

  it('interpolates custom validityDays for one-time tickets and rejects invalid values fail-fast', () => {
    const jaMsg = buildCheckoutSubmitMessage({
      productId: 'TRIAL_TICKET_50',
      language: 'ja',
      validityDays: 90,
      currency: 'JPY',
    });
    expect(jaMsg).toContain('90日間有効');

    const enUsdMsg = buildCheckoutSubmitMessage({
      productId: 'CHARGE_TICKET_100',
      language: 'en',
      validityDays: 30,
      currency: 'USD',
    });
    expect(enUsdMsg).toContain('30 days');

    for (const invalidDays of [0, -10, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        buildCheckoutSubmitMessage({
          productId: 'TRIAL_TICKET_50',
          language: 'ja',
          validityDays: invalidDays,
          currency: 'JPY',
        }),
      ).toThrow('validityDays must be a positive safe integer');
    }
  });
});
