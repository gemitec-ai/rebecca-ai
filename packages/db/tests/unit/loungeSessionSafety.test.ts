import { Timestamp, type QueryDocumentSnapshot } from '@google-cloud/firestore';
import { loungeSessionConverter } from '../../src/converters/lounge/loungeSession.converters';
import { toPublicLoungeSession, type LoungeSessionDoc } from '../../src/schema';

function makeSnapshot(id: string, data: Record<string, unknown>): QueryDocumentSnapshot {
  return {
    id,
    data: () => data,
  } as unknown as QueryDocumentSnapshot;
}

const BASE_SESSION_DOC: LoungeSessionDoc = {
  id: 'uid_safety_001',
  uid: 'uid_safety_001',
  title: 'Private Lounge',
  messageCount: 4,
  currentEmotion: 'NEUTRAL',
  publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
  lastMessagePreview: 'Hello',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T01:00:00.000Z',
};

describe('loungeSessionConverter safetyState & toPublicLoungeSession', () => {
  it('round-trips populated safetyState timestamps as Firestore Timestamps and strips safetyState publicly', () => {
    const doc: LoungeSessionDoc = {
      ...BASE_SESSION_DOC,
      archivedAt: '2026-12-02T00:00:00.000Z',
      safetyState: {
        safetyState: 'CRISIS',
        calmTurnStreak: 1,
        lastCrisisAt: '2026-12-01T01:00:00.000Z',
        lastSupportCardShownAt: '2026-12-01T01:00:00.000Z',
        updatedAt: '2026-12-01T01:00:00.000Z',
      },
    };

    const written = loungeSessionConverter.toFirestore(doc);
    const rawSafety = written['safetyState'] as Record<string, unknown>;
    expect(rawSafety['safetyState']).toBe('CRISIS');
    expect(rawSafety['calmTurnStreak']).toBe(1);
    expect(rawSafety['lastCrisisAt']).toBeInstanceOf(Timestamp);
    expect(rawSafety['lastSupportCardShownAt']).toBeInstanceOf(Timestamp);
    expect(rawSafety['updatedAt']).toBeInstanceOf(Timestamp);

    const parsed = loungeSessionConverter.fromFirestore(makeSnapshot(doc.id, written));
    expect(parsed.safetyState).toEqual(doc.safetyState);

    const publicSession = toPublicLoungeSession(parsed);
    expect('safetyState' in publicSession).toBe(false);
    expect(publicSession.archivedAt).toBe('2026-12-02T00:00:00.000Z');
  });

  it('round-trips safetyState with null timestamps and omits safetyState on legacy docs', () => {
    const docWithNulls: LoungeSessionDoc = {
      ...BASE_SESSION_DOC,
      safetyState: {
        safetyState: 'NONE',
        calmTurnStreak: 0,
        lastCrisisAt: null,
        lastSupportCardShownAt: null,
        updatedAt: null,
      },
    };

    const written = loungeSessionConverter.toFirestore(docWithNulls);
    const rawSafety = written['safetyState'] as Record<string, unknown>;
    expect(rawSafety['lastCrisisAt']).toBeNull();
    expect(rawSafety['lastSupportCardShownAt']).toBeNull();
    expect(rawSafety['updatedAt']).toBeNull();

    const parsedNulls = loungeSessionConverter.fromFirestore(makeSnapshot(docWithNulls.id, written));
    expect(parsedNulls.safetyState).toEqual(docWithNulls.safetyState);

    const legacyWritten = loungeSessionConverter.toFirestore(BASE_SESSION_DOC);
    expect('safetyState' in legacyWritten).toBe(false);
    const parsedLegacy = loungeSessionConverter.fromFirestore(
      makeSnapshot(BASE_SESSION_DOC.id, legacyWritten),
    );
    expect(parsedLegacy.safetyState).toBeUndefined();
    expect('safetyState' in parsedLegacy).toBe(false);
  });

  it('fails fast on malformed safetyState object, enum, calmTurnStreak, or timestamp fields', () => {
    const baseRaw = loungeSessionConverter.toFirestore(BASE_SESSION_DOC);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, { ...baseRaw, safetyState: 'CRISIS' }),
      ),
    ).toThrow(/safetyState/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, { ...baseRaw, safetyState: [] }),
      ),
    ).toThrow(/safetyState/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, {
          ...baseRaw,
          safetyState: {
            safetyState: 'PANIC',
            calmTurnStreak: 0,
            lastCrisisAt: null,
            lastSupportCardShownAt: null,
            updatedAt: null,
          },
        }),
      ),
    ).toThrow(/safetyState\.safetyState/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, {
          ...baseRaw,
          safetyState: {
            safetyState: 'SOFT',
            calmTurnStreak: -1,
            lastCrisisAt: null,
            lastSupportCardShownAt: null,
            updatedAt: null,
          },
        }),
      ),
    ).toThrow(/calmTurnStreak/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, {
          ...baseRaw,
          safetyState: {
            safetyState: 'SOFT',
            calmTurnStreak: 1.5,
            lastCrisisAt: null,
            lastSupportCardShownAt: null,
            updatedAt: null,
          },
        }),
      ),
    ).toThrow(/calmTurnStreak/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, {
          ...baseRaw,
          safetyState: {
            safetyState: 'CRISIS',
            calmTurnStreak: 0,
            lastCrisisAt: 123456,
            lastSupportCardShownAt: null,
            updatedAt: null,
          },
        }),
      ),
    ).toThrow(/lastCrisisAt/);

    expect(() =>
      loungeSessionConverter.fromFirestore(
        makeSnapshot(BASE_SESSION_DOC.id, {
          ...baseRaw,
          safetyState: {
            safetyState: 'CRISIS',
            calmTurnStreak: 0,
            lastCrisisAt: 'not-a-date',
            lastSupportCardShownAt: null,
            updatedAt: null,
          },
        }),
      ),
    ).toThrow(/lastCrisisAt/);
  });
});
