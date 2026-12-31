import type { LoungeLanguage } from '@rebecca/types';
import {
  LOUNGE_TIMEZONE_OPTIONS,
  buildLoungeTimezoneOptions,
  detectInitialLoungeLanguage,
  detectInitialLoungeTimezone,
  formatLoungeCopy,
  loadLoungeDictionary,
  normalizeLoungeTimezoneId,
} from './index';

describe('lounge-locale.utils', () => {
  describe('detectInitialLoungeLanguage', () => {
    it.each<[readonly string[], string, LoungeLanguage]>([
      [['   ', 'ja-JP', 'en-US'], 'en', 'ja'],
      [['zh-TW'], 'zh-TW', 'zh-HK'],
      [['zh-Hant'], '', 'zh-HK'],
      [['zh-MO'], '', 'zh-HK'],
      [['zh-HK'], '', 'zh-HK'],
      [['de-DE'], '', 'de'],
      [['es-MX'], '', 'es'],
      [['pt-BR'], '', 'pt'],
      [['vi-VN'], '', 'vi'],
      [['th-TH'], '', 'th'],
      [['ko-KR'], '', 'ko'],
      [['fr-FR'], '', 'en'],
      [[], '', 'en'],
    ])('resolves languages=%j language=%j to %s', (languages, language, expected) => {
      expect(detectInitialLoungeLanguage({ languages, language })).toBe(expected);
    });
  });

  describe('normalizeLoungeTimezoneId', () => {
    it.each([
      ['Etc/GMT-9', 'Asia/Tokyo'],
      ['Etc/UTC', 'UTC'],
      ['Etc/GMT+12', 'Etc/GMT+12'],
      ['Japan', 'Asia/Tokyo'],
      ['Europe/Berlin', 'Europe/Berlin'],
      ['   ', ''],
    ])('normalizes %j to %j', (raw, expected) => {
      expect(normalizeLoungeTimezoneId(raw)).toBe(expected);
    });
  });

  describe('buildLoungeTimezoneOptions', () => {
    it('returns the curated 30-zone preset list for aliases and invalid zones', () => {
      expect(buildLoungeTimezoneOptions('Etc/GMT-9')).toEqual(LOUNGE_TIMEZONE_OPTIONS);
      expect(buildLoungeTimezoneOptions('Invalid/Not_A_Zone')).toHaveLength(30);
    });

    it('prepends an offset-labeled option for valid non-preset IANA zones', () => {
      const options = buildLoungeTimezoneOptions('Europe/Berlin');
      expect(options).toHaveLength(LOUNGE_TIMEZONE_OPTIONS.length + 1);
      expect(options[0]?.value).toBe('Europe/Berlin');
      expect(options[0]?.label).toMatch(/^\(UTC[+-]\d{2}:\d{2}\) Europe\/Berlin$/);
    });
  });

  describe('detectInitialLoungeTimezone', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('normalizes resolved POSIX fixed-offset zones to curated IANA identifiers', () => {
      jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(
        () =>
          ({
            resolvedOptions: () => ({ timeZone: 'Etc/GMT-9' }),
            format: () => '2026',
          }) as unknown as Intl.DateTimeFormat,
      );

      expect(detectInitialLoungeTimezone()).toBe('Asia/Tokyo');
    });

    it('falls back to UTC when Intl.DateTimeFormat throws', () => {
      jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
        throw new Error('Intl unavailable');
      });

      expect(detectInitialLoungeTimezone()).toBe('UTC');
    });
  });

  describe('formatLoungeCopy', () => {
    it('replaces {name} tokens literally without interpreting $ replacement sequences', () => {
      expect(formatLoungeCopy('Hi {name}, welcome {name}!', 'Reb$&ecca$$1')).toBe(
        'Hi Reb$&ecca$$1, welcome Reb$&ecca$$1!',
      );
    });
  });

  describe('loadLoungeDictionary', () => {
    const locales: readonly LoungeLanguage[] = ['ja', 'en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th', 'ko'];

    it.each(locales)('ships non-empty localized copy and required tokens for %s', async (locale) => {
      const dict = await loadLoungeDictionary(locale);
      for (const value of Object.values(dict)) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
      expect('loginCalloutBody' in dict).toBe(false);
      expect(dict.loginCalloutTitle.trim().length).toBeGreaterThan(0);
      expect(dict.loginCta.trim().length).toBeGreaterThan(0);
      expect(dict.billingStandardDesc).toMatch(/50/);
      expect(dict.subExpiringSoonWarning).toContain('{name}');
      expect(dict.clause2Body).toContain('X Corp.');
      expect(dict.clause2Body).toContain('Google LLC / Firebase');
      expect(dict.clause2Body).toContain('Stripe, Inc.');
      if (locale === 'ja') {
        expect(dict.deleteModalCheckNoRefund).not.toContain('理由の如何を問わず');
        expect(dict.deleteModalCheckNoRefund).toContain('法令上の義務がある場合を除く');
        expect(dict.preCheckoutCheckAutoRenewOneTime).not.toContain('法令で認められる場合を除き');
        expect(dict.clause4Body).not.toContain('非PII');
        expect(dict.clause5Body).toContain('60日間');
        expect(dict.clause2Body).toContain('担当者による確認');
        expect(dict.errorCheckoutVerificationMissing).not.toContain('session_id');
        expect(dict.optionsDeletionHeldNotice).toContain('未払い残高');
      }
      if (locale === 'en') {
        expect(dict.optionsDeletionHeldNotice).toContain('unpaid balance');
      }
      if (locale === 'pt') {
        expect(dict.preCheckoutCancelOneTime).toContain('salvo exigência legal');
      }
      if (locale === 'zh-HK') {
        expect(dict.preCheckoutCancelOneTime).toContain('強制性法例');
        expect(dict.deleteModalStep1Body).not.toContain('你嘅');
        expect(dict.errorAccountSuspended).not.toContain('你嘅');
        expect(dict.legalPrivacyLink).toBe('私隱政策');
      }
      if (locale === 'de') {
        expect(dict.preCheckoutSubtitle).not.toContain('prüfen Sie');
        expect(dict.deleteModalStep1ManageSubHint).not.toContain('Möchten Sie');
        expect(dict.pastDueBannerText).not.toContain('Ihre ');
        expect(dict.billingSubtitle).not.toContain('Erweitern Sie');
      }
      if (locale !== 'en') {
        expect(dict.newGalleryBadge).not.toBe('NEW GALLERY');
      }
    });
  });
});
