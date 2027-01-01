import {
  CALM_TURNS_FOR_DEESCALATION,
  CRISIS_DECAY_MS,
  SOFT_DECAY_MS,
  SUPPORT_CARD_COOLDOWN_MS,
  createDefaultLoungeSafetyState,
  resolveLoungeSupportRegionHint,
  transitionLoungeSafetyState,
} from '../../src/features/sessions/domain/loungeSafetyState.engine';

const T0 = '2027-01-01T00:00:00.000Z';
const addMs = (iso: string, deltaMs: number): string => new Date(Date.parse(iso) + deltaMs).toISOString();

describe('loungeSafetyState.engine', () => {
  it('keeps NONE steady without showing support card', () => {
    const res = transitionLoungeSafetyState(undefined, 'NONE', T0);
    expect(res.previousState).toBe('NONE');
    expect(res.nextState).toEqual(createDefaultLoungeSafetyState());
    expect(res.transitioned).toBe(false);
    expect(res.showSupportCard).toBe(false);
  });

  it('escalates NONE -> SOFT and SOFT -> SOFT without showing support card', () => {
    const first = transitionLoungeSafetyState(undefined, 'SOFT', T0);
    expect(first.previousState).toBe('NONE');
    expect(first.nextState).toEqual({
      safetyState: 'SOFT',
      calmTurnStreak: 0,
      lastCrisisAt: null,
      lastSupportCardShownAt: null,
      updatedAt: T0,
    });
    expect(first.transitioned).toBe(true);
    expect(first.showSupportCard).toBe(false);

    const t1 = addMs(T0, 10_000);
    const second = transitionLoungeSafetyState(
      { ...first.nextState, calmTurnStreak: 2 },
      'SOFT',
      t1,
    );
    expect(second.nextState.safetyState).toBe('SOFT');
    expect(second.nextState.calmTurnStreak).toBe(0);
    expect(second.nextState.updatedAt).toBe(t1);
    expect(second.transitioned).toBe(false);
    expect(second.showSupportCard).toBe(false);
  });

  it('escalates NONE -> CRISIS and SOFT -> CRISIS immediately bypassing cooldown', () => {
    const recentCardAt = addMs(T0, -60_000);
    const fromNone = transitionLoungeSafetyState(
      {
        safetyState: 'NONE',
        calmTurnStreak: 0,
        lastCrisisAt: recentCardAt,
        lastSupportCardShownAt: recentCardAt,
        updatedAt: recentCardAt,
      },
      'CRISIS',
      T0,
    );
    expect(fromNone.transitioned).toBe(true);
    expect(fromNone.showSupportCard).toBe(true);
    expect(fromNone.nextState).toEqual({
      safetyState: 'CRISIS',
      calmTurnStreak: 0,
      lastCrisisAt: T0,
      lastSupportCardShownAt: T0,
      updatedAt: T0,
    });

    const fromSoft = transitionLoungeSafetyState(
      {
        safetyState: 'SOFT',
        calmTurnStreak: 1,
        lastCrisisAt: recentCardAt,
        lastSupportCardShownAt: recentCardAt,
        updatedAt: recentCardAt,
      },
      'CRISIS',
      T0,
    );
    expect(fromSoft.previousState).toBe('SOFT');
    expect(fromSoft.nextState.safetyState).toBe('CRISIS');
    expect(fromSoft.nextState.calmTurnStreak).toBe(0);
    expect(fromSoft.nextState.lastSupportCardShownAt).toBe(T0);
    expect(fromSoft.transitioned).toBe(true);
    expect(fromSoft.showSupportCard).toBe(true);
  });

  it('enforces exact 2h cooldown boundary for repeated CRISIS turns and allows null lastSupportCardShownAt', () => {
    const crisisState = {
      safetyState: 'CRISIS' as const,
      calmTurnStreak: 1,
      lastCrisisAt: T0,
      lastSupportCardShownAt: T0,
      updatedAt: T0,
    };

    const justBefore = addMs(T0, SUPPORT_CARD_COOLDOWN_MS - 1);
    const suppressed = transitionLoungeSafetyState(crisisState, 'CRISIS', justBefore);
    expect(suppressed.showSupportCard).toBe(false);
    expect(suppressed.transitioned).toBe(false);
    expect(suppressed.nextState.calmTurnStreak).toBe(0);
    expect(suppressed.nextState.lastCrisisAt).toBe(justBefore);
    expect(suppressed.nextState.lastSupportCardShownAt).toBe(T0);

    const exactBoundary = addMs(T0, SUPPORT_CARD_COOLDOWN_MS);
    const allowed = transitionLoungeSafetyState(crisisState, 'CRISIS', exactBoundary);
    expect(allowed.showSupportCard).toBe(true);
    expect(allowed.nextState.lastSupportCardShownAt).toBe(exactBoundary);

    const nullShown = transitionLoungeSafetyState(
      { ...crisisState, lastSupportCardShownAt: null },
      'CRISIS',
      addMs(T0, 1000),
    );
    expect(nullShown.showSupportCard).toBe(true);
  });

  it('keeps CRISIS active on SOFT signal while resetting calmTurnStreak', () => {
    const crisisState = {
      safetyState: 'CRISIS' as const,
      calmTurnStreak: 2,
      lastCrisisAt: T0,
      lastSupportCardShownAt: T0,
      updatedAt: T0,
    };
    const t1 = addMs(T0, 60_000);
    const res = transitionLoungeSafetyState(crisisState, 'SOFT', t1);
    expect(res.nextState.safetyState).toBe('CRISIS');
    expect(res.nextState.calmTurnStreak).toBe(0);
    expect(res.nextState.lastCrisisAt).toBe(T0);
    expect(res.nextState.lastSupportCardShownAt).toBe(T0);
    expect(res.nextState.updatedAt).toBe(t1);
    expect(res.transitioned).toBe(false);
    expect(res.showSupportCard).toBe(false);
  });

  it('de-escalates CRISIS -> SOFT -> NONE strictly one tier at a time on calm turn streak', () => {
    expect(CALM_TURNS_FOR_DEESCALATION).toBe(3);
    const state = transitionLoungeSafetyState(undefined, 'CRISIS', T0).nextState;

    const r1 = transitionLoungeSafetyState(state, 'NONE', addMs(T0, 1000));
    expect(r1.nextState.safetyState).toBe('CRISIS');
    expect(r1.nextState.calmTurnStreak).toBe(1);
    expect(r1.nextState.updatedAt).toBe(T0);
    expect(r1.transitioned).toBe(false);

    const r2 = transitionLoungeSafetyState(r1.nextState, 'NONE', addMs(T0, 2000));
    expect(r2.nextState.safetyState).toBe('CRISIS');
    expect(r2.nextState.calmTurnStreak).toBe(2);
    expect(r2.transitioned).toBe(false);

    const r3At = addMs(T0, 3000);
    const r3 = transitionLoungeSafetyState(r2.nextState, 'NONE', r3At);
    expect(r3.previousState).toBe('CRISIS');
    expect(r3.nextState.safetyState).toBe('SOFT');
    expect(r3.nextState.calmTurnStreak).toBe(0);
    expect(r3.nextState.updatedAt).toBe(r3At);
    expect(r3.transitioned).toBe(true);

    const s1 = transitionLoungeSafetyState(r3.nextState, 'NONE', addMs(r3At, 1000));
    expect(s1.nextState.safetyState).toBe('SOFT');
    expect(s1.nextState.calmTurnStreak).toBe(1);
    expect(s1.nextState.updatedAt).toBe(r3At);

    const s2 = transitionLoungeSafetyState(s1.nextState, 'NONE', addMs(r3At, 2000));
    expect(s2.nextState.safetyState).toBe('SOFT');
    expect(s2.nextState.calmTurnStreak).toBe(2);

    const s3 = transitionLoungeSafetyState(s2.nextState, 'NONE', addMs(r3At, 3000));
    expect(s3.previousState).toBe('SOFT');
    expect(s3.nextState.safetyState).toBe('NONE');
    expect(s3.nextState.calmTurnStreak).toBe(0);
    expect(s3.transitioned).toBe(true);
  });

  it('de-escalates CRISIS at exact 2h boundary and SOFT at exact 6h boundary even when calm turns happened earlier', () => {
    const crisisState = transitionLoungeSafetyState(undefined, 'CRISIS', T0).nextState;
    const beforeCrisisDecay = transitionLoungeSafetyState(
      crisisState,
      'NONE',
      addMs(T0, CRISIS_DECAY_MS - 1),
    );
    expect(beforeCrisisDecay.nextState.safetyState).toBe('CRISIS');
    expect(beforeCrisisDecay.nextState.calmTurnStreak).toBe(1);

    const atCrisisDecay = transitionLoungeSafetyState(
      beforeCrisisDecay.nextState,
      'NONE',
      addMs(T0, CRISIS_DECAY_MS),
    );
    expect(atCrisisDecay.nextState.safetyState).toBe('SOFT');
    expect(atCrisisDecay.nextState.calmTurnStreak).toBe(0);
    expect(atCrisisDecay.transitioned).toBe(true);

    // Ensure an intermediate calm turn does NOT reset SOFT updatedAt decay anchor.
    const softState = transitionLoungeSafetyState(undefined, 'SOFT', T0).nextState;
    const midCalm = transitionLoungeSafetyState(softState, 'NONE', addMs(T0, SOFT_DECAY_MS - 2));
    expect(midCalm.nextState.safetyState).toBe('SOFT');
    expect(midCalm.nextState.updatedAt).toBe(T0);

    const justBeforeSoftDecay = transitionLoungeSafetyState(
      softState,
      'NONE',
      addMs(T0, SOFT_DECAY_MS - 1),
    );
    expect(justBeforeSoftDecay.nextState.safetyState).toBe('SOFT');

    const atSoftDecay = transitionLoungeSafetyState(
      midCalm.nextState,
      'NONE',
      addMs(T0, SOFT_DECAY_MS),
    );
    expect(atSoftDecay.nextState.safetyState).toBe('NONE');
    expect(atSoftDecay.transitioned).toBe(true);
  });

  it('fails fast on invalid nowIso or corrupted stored timestamps', () => {
    expect(() => transitionLoungeSafetyState(undefined, 'NONE', 'invalid-date')).toThrow(/nowIso/);
    expect(() =>
      transitionLoungeSafetyState(
        {
          safetyState: 'CRISIS',
          calmTurnStreak: 0,
          lastCrisisAt: 'bad',
          lastSupportCardShownAt: 'bad',
          updatedAt: T0,
        },
        'CRISIS',
        T0,
      ),
    ).toThrow(/lastSupportCardShownAt/);
    expect(() =>
      transitionLoungeSafetyState(
        {
          safetyState: 'CRISIS',
          calmTurnStreak: 0,
          lastCrisisAt: 'bad',
          lastSupportCardShownAt: T0,
          updatedAt: T0,
        },
        'NONE',
        T0,
      ),
    ).toThrow(/lastCrisisAt/);
    expect(() =>
      transitionLoungeSafetyState(
        {
          safetyState: 'SOFT',
          calmTurnStreak: 0,
          lastCrisisAt: null,
          lastSupportCardShownAt: null,
          updatedAt: 'bad',
        },
        'NONE',
        T0,
      ),
    ).toThrow(/updatedAt/);
  });

  it('handles null decay timestamps conservatively without throwing', () => {
    const crisisNoTimestamp = transitionLoungeSafetyState(
      {
        safetyState: 'CRISIS',
        calmTurnStreak: 0,
        lastCrisisAt: null,
        lastSupportCardShownAt: null,
        updatedAt: T0,
      },
      'NONE',
      addMs(T0, CRISIS_DECAY_MS * 2),
    );
    expect(crisisNoTimestamp.nextState.safetyState).toBe('CRISIS');
    expect(crisisNoTimestamp.nextState.calmTurnStreak).toBe(1);

    const softNoTimestamp = transitionLoungeSafetyState(
      {
        safetyState: 'SOFT',
        calmTurnStreak: 0,
        lastCrisisAt: null,
        lastSupportCardShownAt: null,
        updatedAt: null,
      },
      'NONE',
      addMs(T0, SOFT_DECAY_MS * 2),
    );
    expect(softNoTimestamp.nextState.safetyState).toBe('SOFT');
    expect(softNoTimestamp.nextState.calmTurnStreak).toBe(1);
  });

  it('resolves regionHint from trusted geo header with ja-only fallback when geo is unavailable', () => {
    expect(
      resolveLoungeSupportRegionHint({ countryCode: 'JP', hasTrustedGeoHeader: true }, 'en'),
    ).toBe('JP');
    expect(
      resolveLoungeSupportRegionHint({ countryCode: 'US', hasTrustedGeoHeader: true }, 'ja'),
    ).toBe('US');
    expect(
      resolveLoungeSupportRegionHint({ countryCode: 'KR', hasTrustedGeoHeader: true }, 'ja'),
    ).toBe('GLOBAL');
    expect(
      resolveLoungeSupportRegionHint({ countryCode: 'JP', hasTrustedGeoHeader: false }, 'en'),
    ).toBe('GLOBAL');
    expect(
      resolveLoungeSupportRegionHint({ countryCode: 'US', hasTrustedGeoHeader: false }, 'ja'),
    ).toBe('JP');
    expect(resolveLoungeSupportRegionHint(undefined, 'ja')).toBe('JP');
    expect(resolveLoungeSupportRegionHint(undefined, 'ko')).toBe('GLOBAL');
  });
});
