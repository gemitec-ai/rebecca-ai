import { Timestamp, type QueryDocumentSnapshot } from '@google-cloud/firestore';
import {
  buildLoungeAnnouncementReadDocId,
  loungeAnnouncementConverter,
  loungeAnnouncementReadConverter,
} from '../../src/converters/lounge/loungeAnnouncement.converters';
import {
  loungeRuntimeSettingsConverter,
  loungeSubscriptionConverter,
  loungeUserConverter,
} from '../../src/converters/lounge/loungeAccount.converters';
import { loungeTrialGrantConverter } from '../../src/converters/lounge/loungeBilling.converters';
import {
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  resolveLoungeAnnouncementContent,
  toPublicLoungeAnnouncement,
} from '@rebecca/types';
import type {
  LoungeAnnouncementDoc,
  LoungeAnnouncementReadDoc,
  LoungeRuntimeSettingsDoc,
  LoungeSubscriptionDoc,
  LoungeTrialGrantDoc,
  LoungeUserDoc,
} from '../../src/schema';

function makeSnap(id: string, data: Record<string, unknown>): QueryDocumentSnapshot {
  return {
    id,
    data: () => data,
  } as unknown as QueryDocumentSnapshot;
}

describe('@rebecca/db Lounge #611 & #612 converters', () => {
  it('round-trips suspension metadata in loungeUserConverter and ignores retired unlockedGalleryCount', () => {
    const user: LoungeUserDoc = {
      uid: 'user_001',
      xUserId: '100001',
      xHandle: '@user_001',
      displayName: 'User One',
      avatarUrl: 'https://example.com/avatar.png',
      status: 'SUSPENDED',
      language: 'en',
      timezone: 'UTC',
      onboardingCompleted: true,
      disclaimerConsent: {
        disclaimerVersion: 1,
        agreedToGeminiTrainingUsage: true,
        agreedToZeroPiiProhibition: true,
        agreedToOneWayMemoryIsolation: true,
        scrolledToBottomAt: '2026-01-01T00:00:00.000Z',
        consentedAt: '2026-01-01T00:00:05.000Z',
      },
      suspendedAt: '2026-12-27T00:00:00.000Z',
      suspendedBy: 'admin_uid_1',
      suspensionCategory: 'DISPUTE_HOLD',
      suspensionSource: 'STRIPE_DISPUTE',
      suspensionReason: 'Chargeback hold',
      deletionHoldUntil: '2027-03-27T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      lastLoginAt: '2026-12-26T00:00:00.000Z',
    };
    const serialized = loungeUserConverter.toFirestore(user);
    expect(serialized['suspendedBy']).toBe('admin_uid_1');
    expect(serialized['suspensionCategory']).toBe('DISPUTE_HOLD');
    expect(serialized['suspensionSource']).toBe('STRIPE_DISPUTE');
    expect(serialized['suspensionReason']).toBe('Chargeback hold');
    expect('unlockedGalleryCount' in serialized).toBe(false);
    expect(serialized['suspendedAt']).toBeInstanceOf(Timestamp);
    expect(serialized['deletionHoldUntil']).toBeInstanceOf(Timestamp);

    const parsed = loungeUserConverter.fromFirestore(
      makeSnap('user_001', { ...serialized, unlockedGalleryCount: 42 }),
    );
    expect(parsed.suspensionCategory).toBe('DISPUTE_HOLD');
    expect(parsed.suspensionSource).toBe('STRIPE_DISPUTE');
    expect(parsed.suspensionReason).toBe('Chargeback hold');
    expect('unlockedGalleryCount' in parsed).toBe(false);
  });

  it('round-trips nullable currentPeriodEnd for NONE subscriptions while reading legacy Timestamps', () => {
    const noneSub: LoungeSubscriptionDoc = {
      uid: 'user_none_1',
      tier: 'FREE',
      status: 'NONE',
      dailyTurnQuota: 3,
      dailyRemainingTurns: 3,
      purchasedRemainingTurns: 0,
      remainingChatTurns: 3,
      earliestLotExpiresAt: null,
      lastDailyResetAt: '2026-12-27T00:00:00.000Z',
      lastQuotaResetTimezone: 'Asia/Tokyo',
      nextDailyResetAt: '2026-12-28T00:00:00.000Z',
      currentPeriodEnd: null,
      trialTicketUsed: false,
      cancelAtPeriodEnd: false,
      todaysConsumedDailyTurns: 0,
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    const serializedNull = loungeSubscriptionConverter.toFirestore(noneSub);
    expect(serializedNull['currentPeriodEnd']).toBeNull();
    expect(
      loungeSubscriptionConverter.fromFirestore(makeSnap('user_none_1', serializedNull)),
    ).toEqual(noneSub);

    const legacyTs = Timestamp.fromDate(new Date('2026-12-27T00:00:00.000Z'));
    const parsedLegacy = loungeSubscriptionConverter.fromFirestore(
      makeSnap('user_legacy_none', { ...serializedNull, currentPeriodEnd: legacyTs }),
    );
    expect(parsedLegacy.currentPeriodEnd).toBe('2026-12-27T00:00:00.000Z');

    expect(() =>
      loungeSubscriptionConverter.fromFirestore(
        makeSnap('user_bad_period', { ...serializedNull, currentPeriodEnd: 'not-a-date' }),
      ),
    ).toThrow(/Invalid or missing datetime field "currentPeriodEnd"/);
  });

  it('supports SUSPENDED_BLOCKED riskStatus in loungeTrialGrantConverter', () => {
    const grant: LoungeTrialGrantDoc = {
      xUserIdHash: 'hash_abc',
      keyVersion: 1,
      riskStatus: 'SUSPENDED_BLOCKED',
      retainUntil: '2029-12-27T00:00:00.000Z',
    };
    const serialized = loungeTrialGrantConverter.toFirestore(grant);
    expect(serialized['riskStatus']).toBe('SUSPENDED_BLOCKED');
    const parsed = loungeTrialGrantConverter.fromFirestore(makeSnap('hash_abc', serialized));
    expect(parsed.riskStatus).toBe('SUSPENDED_BLOCKED');
  });

  it('round-trips loungeAnnouncementConverter and loungeAnnouncementReadConverter', () => {
    const ann: LoungeAnnouncementDoc = {
      id: 'ann_1',
      sourceLocale: 'ja',
      translations: {
        ja: {
          title: '定期メンテナンスのお知らせ',
          content: '### 詳細\nメンテナンスを実施します。',
        },
        en: {
          title: 'Scheduled Maintenance',
          content: '### Details\nMaintenance window.',
        },
      },
      severity: 'IMPORTANT',
      targetAudience: 'ALL',
      isPublished: true,
      publishedAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      createdBy: 'admin_1',
    };
    const serializedAnn = loungeAnnouncementConverter.toFirestore(ann);
    expect(serializedAnn['targetAudience']).toBe('ALL');
    const parsedAnn = loungeAnnouncementConverter.fromFirestore(makeSnap('ann_1', serializedAnn));
    expect(parsedAnn).toEqual(ann);

    const existingOnlyAnn: LoungeAnnouncementDoc = {
      ...ann,
      id: 'ann_existing',
      targetAudience: 'EXISTING_ONLY',
    };
    const serializedExisting = loungeAnnouncementConverter.toFirestore(existingOnlyAnn);
    expect(
      loungeAnnouncementConverter.fromFirestore(makeSnap('ann_existing', serializedExisting))
        .targetAudience,
    ).toBe('EXISTING_ONLY');

    const { targetAudience: _omitAudience, ...legacySerialized } = serializedAnn;
    expect(
      loungeAnnouncementConverter.fromFirestore(makeSnap('ann_legacy', legacySerialized))
        .targetAudience,
    ).toBe('EXISTING_ONLY');

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_bad_audience', { ...serializedAnn, targetAudience: 'EVERYONE' }),
      ),
    ).toThrow(/targetAudience/);
    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_null_audience', { ...serializedAnn, targetAudience: null }),
      ),
    ).toThrow(/targetAudience/);

    expect(buildLoungeAnnouncementReadDocId('user_1', 'ann_1')).toBe('user_1_ann_1');
    const receipt: LoungeAnnouncementReadDoc = {
      id: 'user_1_ann_1',
      uid: 'user_1',
      announcementId: 'ann_1',
      readAt: '2026-12-27T01:00:00.000Z',
    };
    const serializedRead = loungeAnnouncementReadConverter.toFirestore(receipt);
    const parsedRead = loungeAnnouncementReadConverter.fromFirestore(
      makeSnap('user_1_ann_1', serializedRead),
    );
    expect(parsedRead).toEqual(receipt);
  });

  it('rejects invalid translation maps, unknown locales, missing sourceLocale, and oversized entries', () => {
    const base = {
      sourceLocale: 'ja',
      severity: 'INFO',
      isPublished: true,
      publishedAt: Timestamp.fromDate(new Date('2026-12-27T00:00:00.000Z')),
      createdAt: Timestamp.fromDate(new Date('2026-12-27T00:00:00.000Z')),
      updatedAt: Timestamp.fromDate(new Date('2026-12-27T00:00:00.000Z')),
    };

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(makeSnap('ann_bad_map', { ...base, translations: [] })),
    ).toThrow(/translations/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_bad_loc', {
          ...base,
          translations: { ja: { title: 'a', content: 'b' }, fr: { title: 'a', content: 'b' } },
        }),
      ),
    ).toThrow(/Unsupported locale "fr"/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_bad_entry', {
          ...base,
          translations: { ja: 'not-an-object' },
        }),
      ),
    ).toThrow(/Invalid translation entry/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_missing_src', {
          ...base,
          translations: { en: { title: 'English', content: 'Body' } },
        }),
      ),
    ).toThrow(/Missing sourceLocale "ja"/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_long_title', {
          ...base,
          translations: {
            ja: { title: 'x'.repeat(LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH + 1), content: 'Body' },
          },
        }),
      ),
    ).toThrow(/Invalid "title"/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_long_content', {
          ...base,
          translations: {
            ja: { title: 'Title', content: 'y'.repeat(LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH + 1) },
          },
        }),
      ),
    ).toThrow(/Invalid "content"/);

    expect(() =>
      loungeAnnouncementConverter.fromFirestore(
        makeSnap('ann_empty_title', {
          ...base,
          translations: { ja: { title: '   ', content: 'Body' } },
        }),
      ),
    ).toThrow(/Invalid "title"/);
  });

  it('resolves localized announcement content with deterministic preferred -> en -> sourceLocale fallback', () => {
    const docWithEn: LoungeAnnouncementDoc = {
      id: 'ann_multi',
      sourceLocale: 'ja',
      translations: {
        ja: { title: '日本語タイトル', content: '日本語本文' },
        en: { title: 'English Title', content: 'English Body' },
        th: { title: 'หัวข้อภาษาไทย', content: 'เนื้อหาภาษาไทย' },
      },
      severity: 'INFO',
      targetAudience: 'EXISTING_ONLY',
      isPublished: true,
      publishedAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      createdBy: 'admin_1',
    };

    expect(resolveLoungeAnnouncementContent(docWithEn, 'th')).toEqual({
      title: 'หัวข้อภาษาไทย',
      content: 'เนื้อหาภาษาไทย',
      contentLocale: 'th',
    });
    expect(resolveLoungeAnnouncementContent(docWithEn, 'de')).toEqual({
      title: 'English Title',
      content: 'English Body',
      contentLocale: 'en',
    });

    const jaOnly: LoungeAnnouncementDoc = {
      ...docWithEn,
      translations: {
        ja: { title: '日本語のみ', content: '本文' },
      },
    };
    expect(resolveLoungeAnnouncementContent(jaOnly, 'de')).toEqual({
      title: '日本語のみ',
      content: '本文',
      contentLocale: 'ja',
    });
    expect(resolveLoungeAnnouncementContent(jaOnly, 'en')).toEqual({
      title: '日本語のみ',
      content: '本文',
      contentLocale: 'ja',
    });

    const projected = toPublicLoungeAnnouncement(docWithEn, '2026-12-27T01:00:00.000Z', 'th');
    expect(projected).toEqual({
      id: 'ann_multi',
      title: 'หัวข้อภาษาไทย',
      content: 'เนื้อหาภาษาไทย',
      severity: 'INFO',
      contentLocale: 'th',
      publishedAt: '2026-12-27T00:00:00.000Z',
      isRead: true,
      readAt: '2026-12-27T01:00:00.000Z',
    });
    expect('createdBy' in projected).toBe(false);
    expect('targetAudience' in projected).toBe(false);

    expect(() =>
      resolveLoungeAnnouncementContent(
        { id: 'ann_corrupt', sourceLocale: 'ja', translations: {} },
        'de',
      ),
    ).toThrow(/missing sourceLocale "ja"/);
  });

  it('validates and round-trips loungeRuntimeSettingsConverter for null, 0, positive ints, and rejects invalid values', () => {
    for (const validCap of [null, 0, 15, 100_000]) {
      const settings: LoungeRuntimeSettingsDoc = {
        id: 'global',
        globalDailySignupCap: validCap,
        updatedAt: '2026-12-31T00:00:00.000Z',
        updatedBy: 'admin_001',
      };
      const serialized = loungeRuntimeSettingsConverter.toFirestore(settings);
      expect(serialized['globalDailySignupCap']).toBe(validCap);
      expect(serialized['updatedAt']).toBeInstanceOf(Timestamp);
      expect(serialized['updatedBy']).toBe('admin_001');
      expect(loungeRuntimeSettingsConverter.fromFirestore(makeSnap('global', serialized))).toEqual(
        settings,
      );
    }

    for (const invalidCap of [-1, 100_001, 1.5, Number.NaN, '10', undefined]) {
      expect(() =>
        loungeRuntimeSettingsConverter.fromFirestore(
          makeSnap('global', {
            globalDailySignupCap: invalidCap,
            updatedAt: Timestamp.fromDate(new Date('2026-12-31T00:00:00.000Z')),
            updatedBy: 'admin_001',
          }),
        ),
      ).toThrow(/Invalid "globalDailySignupCap"/);
    }

    expect(() =>
      loungeRuntimeSettingsConverter.toFirestore({
        id: 'global',
        globalDailySignupCap: 10,
        updatedAt: '2026-12-31T00:00:00.000Z',
        updatedBy: '   ',
      }),
    ).toThrow(/updatedBy/);
  });
});
