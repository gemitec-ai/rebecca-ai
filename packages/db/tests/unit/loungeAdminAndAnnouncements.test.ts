import { Timestamp, type QueryDocumentSnapshot } from '@google-cloud/firestore';
import {
  buildLoungeAnnouncementReadDocId,
  loungeAnnouncementConverter,
  loungeAnnouncementReadConverter,
} from '../../src/converters/lounge/loungeAnnouncement.converters';
import { loungeUserConverter } from '../../src/converters/lounge/loungeAccount.converters';
import { loungeTrialGrantConverter } from '../../src/converters/lounge/loungeBilling.converters';
import type {
  LoungeAnnouncementDoc,
  LoungeAnnouncementReadDoc,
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
  it('round-trips suspension metadata and unlockedGalleryCount in loungeUserConverter', () => {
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
      unlockedGalleryCount: 5,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      lastLoginAt: '2026-12-26T00:00:00.000Z',
    };
    const serialized = loungeUserConverter.toFirestore(user);
    expect(serialized['suspendedBy']).toBe('admin_uid_1');
    expect(serialized['suspensionCategory']).toBe('DISPUTE_HOLD');
    expect(serialized['suspensionSource']).toBe('STRIPE_DISPUTE');
    expect(serialized['suspensionReason']).toBe('Chargeback hold');
    expect(serialized['unlockedGalleryCount']).toBe(5);
    expect(serialized['suspendedAt']).toBeInstanceOf(Timestamp);
    expect(serialized['deletionHoldUntil']).toBeInstanceOf(Timestamp);

    const parsed = loungeUserConverter.fromFirestore(makeSnap('user_001', serialized));
    expect(parsed.suspensionCategory).toBe('DISPUTE_HOLD');
    expect(parsed.suspensionSource).toBe('STRIPE_DISPUTE');
    expect(parsed.suspensionReason).toBe('Chargeback hold');
    expect(parsed.unlockedGalleryCount).toBe(5);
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
      title: 'Scheduled Maintenance',
      content: '### Details\nMaintenance window.',
      severity: 'IMPORTANT',
      contentLocale: 'bilingual',
      isPublished: true,
      publishedAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      createdBy: 'admin_1',
    };
    const serializedAnn = loungeAnnouncementConverter.toFirestore(ann);
    const parsedAnn = loungeAnnouncementConverter.fromFirestore(makeSnap('ann_1', serializedAnn));
    expect(parsedAnn).toEqual(ann);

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
});
