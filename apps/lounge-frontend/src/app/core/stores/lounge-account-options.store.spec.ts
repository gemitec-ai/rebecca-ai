import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LoungeAccountSummaryDto, LoungeUser } from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticSubscription,
  createSyntheticUser,
} from '../../testing/lounge-test-fixtures.helpers';
import {
  LOUNGE_SILENT_REFRESH_COOLDOWN_MS,
  LoungeAccountOptionsStore,
} from './lounge-account-options.store';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeAccountOptionsStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeAccountOptionsStore;
  let shell: LoungeShellStore;
  let signOutSpy: jest.Mock;

  beforeEach(() => {
    fakeBff = new InMemoryLoungeBffFake();
    signOutSpy = jest.fn(async () => undefined);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        {
          provide: LoungeAuthService,
          useValue: { configure: jest.fn(), signOutFirebase: signOutSpy },
        },
      ],
    });
    store = TestBed.inject(LoungeAccountOptionsStore);
    shell = TestBed.inject(LoungeShellStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('prevents stale out-of-order rollbacks across concurrent language and timezone updates', async () => {
    store.applyHydratedSummary(createSyntheticAccountSummary(), 2);
    shell.activeView.set('OPTIONS');

    let rejectLang1!: (err: Error) => void;
    let resolveLang2!: (user: LoungeUser) => void;
    jest
      .spyOn(fakeBff, 'updatePreferences')
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectLang1 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLang2 = resolve;
          }),
      );

    const pLang1 = store.setLanguage('de');
    const pLang2 = store.setLanguage('en');
    resolveLang2(createSyntheticUser({ language: 'en' }));
    await pLang2;
    rejectLang1(new Error('late timeout'));
    await pLang1;

    expect(shell.lang()).toBe('en');
    expect(store.accountSummary()?.user.language).toBe('en');
    expect(shell.errorMessage()).toBeNull();

    let rejectTz1!: (err: Error) => void;
    let resolveTz2!: (user: LoungeUser) => void;
    jest
      .spyOn(fakeBff, 'updatePreferences')
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectTz1 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveTz2 = resolve;
          }),
      );

    const pTz1 = store.setTimezone('UTC');
    const pTz2 = store.setTimezone('Europe/Paris');
    resolveTz2(createSyntheticUser({ language: 'en', timezone: 'Europe/Paris' }));
    await pTz2;
    rejectTz1(new Error('late tz timeout'));
    await pTz1;

    expect(shell.timezone()).toBe('Europe/Paris');
    expect(shell.errorMessage()).toBeNull();
  });

  it('rolls back optimistic language and timezone switches when persistence fails', async () => {
    store.applyHydratedSummary(createSyntheticAccountSummary(), 2);
    shell.activeView.set('OPTIONS');
    fakeBff.shouldFailPreferences = true;

    await store.setLanguage('en');
    expect(shell.lang()).toBe('ja');
    expect(document.documentElement.lang).toBe('ja');

    await store.setTimezone('Europe/Paris');
    expect(shell.timezone()).toBe('Asia/Tokyo');
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('completes onboarding cleanly and surfaces error when updatePreferences rejects', async () => {
    store.applyHydratedSummary(createSyntheticAccountSummary(), 2);
    shell.activeView.set('ONBOARDING');
    shell.lang.set('en');
    shell.timezone.set('America/Los_Angeles');

    await store.completeOnboarding();
    expect(shell.activeView()).toBe('CHAT');
    expect(fakeBff.lastRequestedLanguage).toBe('en');
    expect(fakeBff.lastRequestedTimezone).toBe('America/Los_Angeles');

    shell.activeView.set('ONBOARDING');
    fakeBff.shouldFailPreferences = true;
    await store.completeOnboarding();
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('tracks low-quota nudge boundaries (0, 1, 2, 3), dismissal persistence, and replenishment reset', () => {
    store.applyHydratedSummary(
      createSyntheticAccountSummary({
        subscription: createSyntheticSubscription({ remainingChatTurns: 3, dailyRemainingTurns: 3 }),
      }),
      2,
    );
    expect(store.isLowQuotaNudge()).toBe(false);

    store.syncSubscriptionSummary(
      createSyntheticSubscription({ remainingChatTurns: 2, dailyRemainingTurns: 2 }),
    );
    expect(store.isLowQuotaNudge()).toBe(true);

    store.dismissLowQuotaNudge();
    expect(store.isLowQuotaNudge()).toBe(false);

    store.syncAfterChatTurn(1, 2, 1);
    expect(store.accountSummary()?.subscription.remainingChatTurns).toBe(1);
    expect(store.isLowQuotaNudge()).toBe(false);

    store.syncSubscriptionSummary(
      createSyntheticSubscription({ remainingChatTurns: 10, purchasedRemainingTurns: 10 }),
    );
    store.syncSubscriptionSummary(
      createSyntheticSubscription({ remainingChatTurns: 1, dailyRemainingTurns: 1 }),
    );
    expect(store.isLowQuotaNudge()).toBe(true);

    shell.newPurchasesPaused.set(true);
    expect(store.isLowQuotaNudge()).toBe(false);
    shell.newPurchasesPaused.set(false);
    expect(store.isLowQuotaNudge()).toBe(true);

    store.syncSubscriptionSummary(
      createSyntheticSubscription({ remainingChatTurns: 0, dailyRemainingTurns: 0 }),
    );
    expect(store.isLowQuotaNudge()).toBe(false);
    expect(store.isQuotaExhausted()).toBe(true);
    expect(store.remainingTurnsPercent()).toBe(0);
  });

  it('evaluates visibility cooldown and nextDailyResetAt boundaries and deduplicates silent refreshes', async () => {
    expect(store.shouldSyncSubscriptionOnVisibility(Date.now())).toBe(false);
    const summarySpy = jest.spyOn(fakeBff, 'getAccountSummary');
    await store.refreshSubscriptionSummarySilently();
    expect(summarySpy).not.toHaveBeenCalled();

    const baseNow = Date.parse('2026-12-06T23:55:00.000Z');
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
    const futureResetIso = '2026-12-07T00:00:00.000Z';
    try {
      store.applyHydratedSummary(
        createSyntheticAccountSummary({
          subscription: createSyntheticSubscription({
            remainingChatTurns: 0,
            dailyRemainingTurns: 0,
            nextDailyResetAt: futureResetIso,
          }),
        }),
        2,
      );

      expect(store.shouldSyncSubscriptionOnVisibility(baseNow + LOUNGE_SILENT_REFRESH_COOLDOWN_MS - 1)).toBe(
        false,
      );
      expect(store.shouldSyncSubscriptionOnVisibility(baseNow + LOUNGE_SILENT_REFRESH_COOLDOWN_MS)).toBe(
        true,
      );
      expect(store.shouldSyncSubscriptionOnVisibility(Date.parse(futureResetIso))).toBe(true);

      let resolveRefresh!: (summary: LoungeAccountSummaryDto) => void;
      summarySpy.mockImplementationOnce(
        () =>
          new Promise<LoungeAccountSummaryDto>((resolve) => {
            resolveRefresh = resolve;
          }),
      );
      const p1 = store.refreshSubscriptionSummarySilently();
      const p2 = store.refreshSubscriptionSummarySilently();
      expect(summarySpy).toHaveBeenCalledTimes(1);

      resolveRefresh(
        createSyntheticAccountSummary({
          subscription: createSyntheticSubscription({ remainingChatTurns: 5, dailyRemainingTurns: 5 }),
        }),
      );
      await Promise.all([p1, p2]);
      expect(store.accountSummary()?.subscription.remainingChatTurns).toBe(5);
      expect(shell.errorMessage()).toBeNull();

      summarySpy.mockRejectedValueOnce(new Error('Offline'));
      await store.refreshSubscriptionSummarySilently();
      expect(shell.errorMessage()).toBeNull();

      // In-flight refresh resolving after reset() must never resurrect accountSummary
      let resolvePostLogout!: (summary: LoungeAccountSummaryDto) => void;
      summarySpy.mockImplementationOnce(
        () =>
          new Promise<LoungeAccountSummaryDto>((resolve) => {
            resolvePostLogout = resolve;
          }),
      );
      const inflight = store.refreshSubscriptionSummarySilently();
      store.reset();
      resolvePostLogout(createSyntheticAccountSummary());
      await inflight;
      expect(store.accountSummary()).toBeNull();
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('enforces 2-step deletion guard, calls onDeleted on success, and surfaces 502 Stripe error cleanly', async () => {
    const onDeleted = jest.fn();
    await store.confirmDeleteAccount(onDeleted);
    expect(onDeleted).not.toHaveBeenCalled();

    store.openDeleteAccountModal();
    expect(store.deleteAccountStep()).toBe(1);
    store.proceedToDeleteAccountStep2();
    expect(store.deleteAccountStep()).toBe(2);
    store.setDeleteConfirmIrreversible(true);
    expect(store.canConfirmDeleteAccount()).toBe(false);
    store.setDeleteConfirmNoRefund(true);
    expect(store.canConfirmDeleteAccount()).toBe(true);

    jest
      .spyOn(fakeBff, 'deleteAccount')
      .mockRejectedValueOnce(
        new LoungeClientApiError(502, 'Stripe down', 'STRIPE_CANCELLATION_FAILED'),
      );
    await store.confirmDeleteAccount(onDeleted);
    expect(store.deleteStripeError()).toBe(shell.t('deleteModalStripeErrorBanner'));
    expect(onDeleted).not.toHaveBeenCalled();

    await store.confirmDeleteAccount(onDeleted);
    expect(signOutSpy).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('surfaces localized error message on non-502 account deletion failures', async () => {
    store.openDeleteAccountModal();
    store.proceedToDeleteAccountStep2();
    store.setDeleteConfirmIrreversible(true);
    store.setDeleteConfirmNoRefund(true);
    fakeBff.shouldFailDelete = true;

    const onDeleted = jest.fn();
    await store.confirmDeleteAccount(onDeleted);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
    expect(store.deleteStripeError()).toBeNull();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('updates language and timezone signals without calling API during ONBOARDING', async () => {
    const updateSpy = jest.spyOn(fakeBff, 'updatePreferences');
    store.applyHydratedSummary(createSyntheticAccountSummary(), 2);
    shell.activeView.set('ONBOARDING');

    await store.setLanguage('en');
    await store.setTimezone('America/New_York');
    expect(shell.lang()).toBe('en');
    expect(shell.timezone()).toBe('America/New_York');
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('syncs authoritative subscription payload and resets low-quota dismissal on reset()', () => {
    store.applyHydratedSummary(
      createSyntheticAccountSummary({
        subscription: createSyntheticSubscription({ remainingChatTurns: 2, dailyRemainingTurns: 2 }),
      }),
      2,
    );
    store.dismissLowQuotaNudge();
    expect(store.isLowQuotaNudge()).toBe(false);

    store.syncAfterChatTurn(2, 3, 1, createSyntheticSubscription({ remainingChatTurns: 1, dailyRemainingTurns: 1 }));
    expect(store.accountSummary()?.unlockedGalleryCount).toBe(2);
    expect(store.accountSummary()?.totalGalleryCount).toBe(3);

    store.reset();
    store.applyHydratedSummary(
      createSyntheticAccountSummary({
        subscription: createSyntheticSubscription({ remainingChatTurns: 2, dailyRemainingTurns: 2 }),
      }),
      2,
    );
    expect(store.isLowQuotaNudge()).toBe(true);
  });
});
