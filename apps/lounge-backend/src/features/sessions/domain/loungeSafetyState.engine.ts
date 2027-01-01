import type {
  LoungeLanguage,
  LoungeSafetySignal,
  LoungeSafetyState,
  LoungeSupportRegionHint,
} from '@rebecca/types';
import type { ResolvedClientGeo } from '../../../utils/clientGeo';

/** Consecutive `NONE` turns required to step down one safety tier (`CRISIS -> SOFT` or `SOFT -> NONE`). */
export const CALM_TURNS_FOR_DEESCALATION = 3;

/** Elapsed time since `lastCrisisAt` after which a `CRISIS` state steps down to `SOFT` on a `NONE` turn. */
export const CRISIS_DECAY_MS = 2 * 60 * 60 * 1000;

/** Elapsed time since `SOFT` was entered/refreshed after which it steps down to `NONE` on a `NONE` turn. */
export const SOFT_DECAY_MS = 6 * 60 * 60 * 1000;

/** Minimum cooldown between consecutive crisis support card displays within an ongoing `CRISIS` state. */
export const SUPPORT_CARD_COOLDOWN_MS = 2 * 60 * 60 * 1000;

/**
 * Result produced by {@link transitionLoungeSafetyState} for atomic session persistence
 * and anonymous telemetry emission.
 */
export interface LoungeSafetyTransitionResult {
  readonly previousState: LoungeSafetySignal;
  readonly nextState: LoungeSafetyState;
  readonly transitioned: boolean;
  readonly showSupportCard: boolean;
}

/** Returns the initial clean safety state for sessions with no persisted `safetyState`. */
export function createDefaultLoungeSafetyState(): LoungeSafetyState {
  return {
    safetyState: 'NONE',
    calmTurnStreak: 0,
    lastCrisisAt: null,
    lastSupportCardShownAt: null,
    updatedAt: null,
  };
}

function parseRequiredIsoMs(iso: string, fieldName: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ISO 8601 timestamp for "${fieldName}"`);
  }
  return ms;
}

/**
 * Deterministically advances the per-session psychological safety state machine.
 *
 * Rules:
 * - `CRISIS` signal immediately escalates to `CRISIS`, resets `calmTurnStreak`, updates `lastCrisisAt`
 *   and `updatedAt`, and displays the support card when escalating from `NONE`/`SOFT` or when at least
 *   2 hours have elapsed since `lastSupportCardShownAt` (or `lastSupportCardShownAt` is `null`).
 * - `SOFT` signal escalates `NONE -> SOFT` (or holds `SOFT`/`CRISIS`), resets `calmTurnStreak`, updates
 *   `updatedAt`, and never displays the support card.
 * - `NONE` signal steps down strictly one tier at a time (`CRISIS -> SOFT` after 3 calm turns or 2h
 *   since `lastCrisisAt`; `SOFT -> NONE` after 3 calm turns or 6h since `updatedAt`). While remaining in
 *   `CRISIS`/`SOFT`, `updatedAt` is intentionally preserved so calm turns never postpone time decay.
 *
 * @throws Error When `nowIso` or any non-null stored timestamp is not a valid ISO 8601 string.
 */
export function transitionLoungeSafetyState(
  current: LoungeSafetyState | undefined,
  signal: LoungeSafetySignal,
  nowIso: string,
): LoungeSafetyTransitionResult {
  const nowMs = parseRequiredIsoMs(nowIso, 'nowIso');
  const base = current ?? createDefaultLoungeSafetyState();
  const prevState = base.safetyState;

  if (signal === 'CRISIS') {
    const isNewEscalation = prevState === 'NONE' || prevState === 'SOFT';
    let showSupportCard = isNewEscalation;
    if (!showSupportCard) {
      if (base.lastSupportCardShownAt === null) {
        showSupportCard = true;
      } else {
        const lastShownMs = parseRequiredIsoMs(
          base.lastSupportCardShownAt,
          'safetyState.lastSupportCardShownAt',
        );
        showSupportCard = nowMs - lastShownMs >= SUPPORT_CARD_COOLDOWN_MS;
      }
    }
    const nextState: LoungeSafetyState = {
      safetyState: 'CRISIS',
      calmTurnStreak: 0,
      lastCrisisAt: nowIso,
      lastSupportCardShownAt: showSupportCard ? nowIso : base.lastSupportCardShownAt,
      updatedAt: nowIso,
    };
    return {
      previousState: prevState,
      nextState,
      transitioned: prevState !== 'CRISIS',
      showSupportCard,
    };
  }

  if (signal === 'SOFT') {
    const nextLevel: LoungeSafetySignal = prevState === 'NONE' ? 'SOFT' : prevState;
    const nextState: LoungeSafetyState = {
      safetyState: nextLevel,
      calmTurnStreak: 0,
      lastCrisisAt: base.lastCrisisAt,
      lastSupportCardShownAt: base.lastSupportCardShownAt,
      updatedAt: nowIso,
    };
    return {
      previousState: prevState,
      nextState,
      transitioned: prevState !== nextLevel,
      showSupportCard: false,
    };
  }

  if (prevState === 'NONE') {
    const nextState: LoungeSafetyState = {
      safetyState: 'NONE',
      calmTurnStreak: 0,
      lastCrisisAt: base.lastCrisisAt,
      lastSupportCardShownAt: base.lastSupportCardShownAt,
      updatedAt: base.updatedAt,
    };
    return {
      previousState: 'NONE',
      nextState,
      transitioned: false,
      showSupportCard: false,
    };
  }

  const nextStreak = base.calmTurnStreak + 1;
  if (prevState === 'CRISIS') {
    const crisisElapsed =
      base.lastCrisisAt !== null
        ? nowMs - parseRequiredIsoMs(base.lastCrisisAt, 'safetyState.lastCrisisAt') >=
          CRISIS_DECAY_MS
        : false;
    if (nextStreak >= CALM_TURNS_FOR_DEESCALATION || crisisElapsed) {
      return {
        previousState: 'CRISIS',
        nextState: {
          safetyState: 'SOFT',
          calmTurnStreak: 0,
          lastCrisisAt: base.lastCrisisAt,
          lastSupportCardShownAt: base.lastSupportCardShownAt,
          updatedAt: nowIso,
        },
        transitioned: true,
        showSupportCard: false,
      };
    }
    return {
      previousState: 'CRISIS',
      nextState: {
        safetyState: 'CRISIS',
        calmTurnStreak: nextStreak,
        lastCrisisAt: base.lastCrisisAt,
        lastSupportCardShownAt: base.lastSupportCardShownAt,
        updatedAt: base.updatedAt,
      },
      transitioned: false,
      showSupportCard: false,
    };
  }

  const softElapsed =
    base.updatedAt !== null
      ? nowMs - parseRequiredIsoMs(base.updatedAt, 'safetyState.updatedAt') >= SOFT_DECAY_MS
      : false;
  if (nextStreak >= CALM_TURNS_FOR_DEESCALATION || softElapsed) {
    return {
      previousState: 'SOFT',
      nextState: {
        safetyState: 'NONE',
        calmTurnStreak: 0,
        lastCrisisAt: base.lastCrisisAt,
        lastSupportCardShownAt: base.lastSupportCardShownAt,
        updatedAt: nowIso,
      },
      transitioned: true,
      showSupportCard: false,
    };
  }
  return {
    previousState: 'SOFT',
    nextState: {
      safetyState: 'SOFT',
      calmTurnStreak: nextStreak,
      lastCrisisAt: base.lastCrisisAt,
      lastSupportCardShownAt: base.lastSupportCardShownAt,
      updatedAt: base.updatedAt,
    },
    transitioned: false,
    showSupportCard: false,
  };
}

/**
 * Resolves the coarse regional helpline hint from the trusted edge Geo-IP header,
 * falling back to `userLanguage === 'ja' ? 'JP' : 'GLOBAL'` only when Geo-IP is unavailable.
 */
export function resolveLoungeSupportRegionHint(
  clientGeo: Pick<ResolvedClientGeo, 'countryCode' | 'hasTrustedGeoHeader'> | undefined,
  userLanguage: LoungeLanguage,
): LoungeSupportRegionHint {
  if (clientGeo?.hasTrustedGeoHeader) {
    if (clientGeo.countryCode === 'JP') {
      return 'JP';
    }
    if (clientGeo.countryCode === 'US') {
      return 'US';
    }
    return 'GLOBAL';
  }
  return userLanguage === 'ja' ? 'JP' : 'GLOBAL';
}
