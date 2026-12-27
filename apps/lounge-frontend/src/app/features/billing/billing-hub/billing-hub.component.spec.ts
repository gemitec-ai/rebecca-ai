import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { LoungeCreditLot } from '@rebecca/types';
import { LoungeClientApiError } from '../../../core/errors/lounge-client.errors';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticOrder,
  createSyntheticSubscription,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { BillingHubComponent } from './billing-hub.component';

describe('BillingHubComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<BillingHubComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    window.history.replaceState({}, '', '/');
    fakeBff = new InMemoryLoungeBffFake();
    fakeBff.subscription = createSyntheticSubscription({
      dailyTurnQuota: 50,
      dailyRemainingTurns: 40,
      purchasedRemainingTurns: 100,
      remainingChatTurns: 140,
      earliestLotExpiresAt: '2026-12-01T00:00:00.000Z',
    });

    await TestBed.configureTestingModule({
      imports: [BillingHubComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    jest.spyOn(facade, 'navigateExternalUrl').mockImplementation(() => undefined);
    await facade.ready;
    await facade.submitLoginWithX();
    await facade.setLanguage('ja');
    await facade.openBilling('PLANS');

    fixture = TestBed.createComponent(BillingHubComponent);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    TestBed.resetTestingModule();
  });

  it('supports WAI-ARIA roving keyboard navigation across the three billing tabs', () => {
    const plansTab = queryRequired<HTMLButtonElement>(fixture, '#billing-tab-plans');
    const subTab = queryRequired<HTMLButtonElement>(fixture, '#billing-tab-subscription');
    const historyTab = queryRequired<HTMLButtonElement>(fixture, '#billing-tab-history');
    const focusPlans = jest.spyOn(plansTab, 'focus');
    const focusSub = jest.spyOn(subTab, 'focus');
    const focusHistory = jest.spyOn(historyTab, 'focus');

    plansTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(focusSub).toHaveBeenCalledTimes(1);
    subTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(focusHistory).toHaveBeenCalledTimes(1);
    historyTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(focusPlans).toHaveBeenCalledTimes(1);
    subTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    subTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(focusPlans).toHaveBeenCalledTimes(3);
  });

  it('renders loading skeleton grid without disabled flash and fallback grid when catalog is null', async () => {
    facade.billingCatalog.set(null);
    facade.isLoadingBilling.set(true);
    facade.billingOrders.set([]);
    fixture.detectChanges();

    expect(
      queryRequired<HTMLElement>(fixture, '#billing-products-loading-grid').getAttribute('aria-busy'),
    ).toBe('true');
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.product-disabled')).toHaveLength(0);
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.btn-loading .btn-spinner')).toHaveLength(3);

    facade.isLoadingBilling.set(false);
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('#billing-products-fallback-grid .product-disabled'),
    ).toHaveLength(3);
  });

  it('shows #billing-orders-loading and hides #billing-orders-empty while HISTORY load is pending', async () => {
    facade.billingOrders.set([]);
    facade.isLoadingBilling.set(true);
    facade.billingTab.set('HISTORY');
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#billing-orders-loading').getAttribute('role')).toBe(
      'status',
    );
    expect((fixture.nativeElement as HTMLElement).querySelector('#billing-orders-empty')).toBeNull();
  });

  it('marks unconfigured Coming Soon products disabled and blocks pre-checkout modal opening', async () => {
    facade.billingCatalog.set({
      ...fakeBff.catalog,
      products: fakeBff.catalog.products.map((p) =>
        p.productId === 'STANDARD_MONTHLY'
          ? { ...p, available: false, eligible: false, ineligibleReason: 'COMING_SOON' }
          : p,
      ),
    });
    fixture.detectChanges();

    const stdCard = queryRequired<HTMLElement>(fixture, '#product-card-STANDARD_MONTHLY');
    expect(stdCard.classList.contains('product-disabled')).toBe(true);
    expect(stdCard.classList.contains('product-recommended')).toBe(false);
    const stdBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY');
    expect(stdBtn.disabled).toBe(true);
    expect(stdBtn.textContent).toContain('準備中');
  });

  it('renders geo-blocked banner for EEA residents during Phase 1', () => {
    facade.billingCatalog.set({
      ...fakeBff.catalog,
      isEeaResident: true,
      phase2EeaEnabled: false,
      products: fakeBff.catalog.products.map((p) => ({
        ...p,
        eligible: false,
        ineligibleReason: 'GEO_BLOCKED',
      })),
    });
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#billing-geo-blocked-banner').getAttribute('role')).toBe(
      'status',
    );
  });

  it('renders general suspension banner when SUSPENDED without dispute and dispute-blocked banner when isDisputeSuspension is true', () => {
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            user: {
              ...prev.user,
              status: 'SUSPENDED',
              suspensionCategory: 'TOS_VIOLATION',
              isDisputeSuspension: false,
            },
          }
        : prev,
    );
    fixture.detectChanges();

    expect(
      queryRequired<HTMLElement>(fixture, '#billing-general-suspended-banner').getAttribute('role'),
    ).toBe('alert');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('#billing-dispute-blocked-banner'),
    ).toBeNull();

    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            user: {
              ...prev.user,
              status: 'SUSPENDED',
              suspensionCategory: 'DISPUTE_HOLD',
              isDisputeSuspension: true,
            },
          }
        : prev,
    );
    fixture.detectChanges();

    expect(
      queryRequired<HTMLElement>(fixture, '#billing-dispute-blocked-banner').getAttribute('role'),
    ).toBe('alert');
  });

  it('opens PreCheckoutModal from an eligible Plans card and keeps icons on all three tabs', async () => {
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.billing-tab-icon')).toHaveLength(3);
    queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-TRIAL_TICKET_50').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLDialogElement>(fixture, '#precheckout-dialog').hasAttribute('open')).toBe(true);
  });

  it('renders Subscription FIFO bucket breakdown, expiring warning, portal button, and EU withdrawal confirm', async () => {
    fakeBff.phase2EuWithdrawalEligible = true;
    await facade.selectBillingTab('SUBSCRIPTION');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#sub-tier-value').getAttribute('data-tier')).toBe('STANDARD');
    expect(queryRequired<HTMLElement>(fixture, '#sub-status-value').getAttribute('data-status')).toBe('ACTIVE');
    expect(queryRequired<HTMLElement>(fixture, '#sub-daily-bucket-value').textContent).toContain('40 / 50');
    expect(queryRequired<HTMLElement>(fixture, '#billing-expiring-lot-warning').textContent).toContain(
      '80',
    );

    queryRequired<HTMLButtonElement>(fixture, '#btn-portal-payment-method').click();
    await flushMicrotasks();
    expect(fakeBff.recordedPortalFlows).toContain('payment_method_update');
    expect(facade.navigateExternalUrl).toHaveBeenCalledWith(fakeBff.nextPortalUrl);
    facade.isLoadingBilling.set(false);
    fixture.detectChanges();

    queryRequired<HTMLButtonElement>(fixture, '#btn-eu-withdrawal-sub').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#eu-withdrawal-confirm-box').textContent?.trim().length).toBeGreaterThan(
      0,
    );

    queryRequired<HTMLButtonElement>(fixture, '#btn-confirm-eu-withdrawal').click();
    await flushMicrotasks();
    expect(facade.accountSummary()?.subscription.status).toBe('CANCELED');
  });

  it('displays CANCELING state across Subscription and Plans tabs and disables cancel portal button', async () => {
    fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
    fakeBff.catalog = { ...fakeBff.catalog, subscriptionStatus: 'CANCELING' };

    await facade.selectBillingTab('SUBSCRIPTION');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#sub-status-value').dataset['status']).toBe('CANCELING');
    expect(queryRequired<HTMLElement>(fixture, '#billing-canceling-notice').textContent).toContain(
      '解約予約中',
    );
    expect(queryRequired<HTMLElement>(fixture, '#sub-period-end-label').textContent?.trim()).toBe(
      '利用終了予定日',
    );
    expect(
      queryRequired<HTMLElement>(fixture, '#sub-period-end-value').classList.contains('nowrap-datetime'),
    ).toBe(true);
    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-portal-cancel').disabled).toBe(true);
    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-portal-default').disabled).toBe(false);
    expect((fixture.nativeElement as HTMLElement).querySelector('#btn-resume-subscription')).toBeNull();

    await facade.selectBillingTab('PLANS');
    await fixture.whenStable();
    fixture.detectChanges();

    const stdCard = queryRequired<HTMLElement>(fixture, '#product-card-STANDARD_MONTHLY');
    expect(stdCard.classList.contains('product-canceling')).toBe(true);
    expect(
      queryRequired<HTMLElement>(fixture, '#product-card-canceling-note .nowrap-datetime').textContent?.trim(),
    ).not.toBe('');
    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY').disabled).toBe(
      false,
    );
  });

  it('resumes CANCELING subscription with zero charge today via confirmation dialog and handles cancel/409', async () => {
    fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
    fakeBff.catalog = { ...fakeBff.catalog, subscriptionStatus: 'CANCELING' };
    await facade.selectBillingTab('PLANS');
    await fixture.whenStable();
    fixture.detectChanges();

    queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY').click();
    fixture.detectChanges();
    expect(queryRequired<HTMLDialogElement>(fixture, '#resume-subscription-dialog').open).toBe(true);
    expect(queryRequired<HTMLElement>(fixture, '#resume-sub-today-charge').textContent?.trim()).toBe('¥0');
    expect(
      queryRequired<HTMLElement>(fixture, '#resume-sub-next-date .nowrap-datetime').textContent?.trim(),
    ).not.toBe('');

    queryRequired<HTMLButtonElement>(fixture, '#btn-resume-sub-cancel').click();
    fixture.detectChanges();
    expect(fakeBff.resumeSubscriptionCalls).toBe(0);

    queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY').click();
    fixture.detectChanges();
    queryRequired<HTMLButtonElement>(fixture, '#btn-resume-sub-confirm').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fakeBff.resumeSubscriptionCalls).toBe(1);
    expect(facade.accountSummary()?.subscription.status).toBe('ACTIVE');

    // Re-enter CANCELING and trigger 409 SUBSCRIPTION_ALREADY_CANCELED sync
    fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
    fakeBff.catalog = { ...fakeBff.catalog, subscriptionStatus: 'CANCELING' };
    await facade.selectBillingTab('PLANS');
    await fixture.whenStable();
    fixture.detectChanges();

    fakeBff.shouldFailResumeAlreadyCanceled = true;
    queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY').click();
    fixture.detectChanges();
    queryRequired<HTMLButtonElement>(fixture, '#btn-resume-sub-confirm').click();
    await flushMicrotasks();
    expect(facade.accountSummary()?.subscription.status).toBe('CANCELED');
  });

  it('paginates purchase history orders, renders all statuses, and supports empty state', async () => {
    fakeBff.allOrders = [
      ...fakeBff.allOrders,
      createSyntheticOrder({ chargeId: 'ch_3', status: 'REFUNDED', receiptAvailable: false }),
      createSyntheticOrder({ chargeId: 'ch_4', productId: 'UNKNOWN', status: 'DISPUTED' }),
      createSyntheticOrder({ chargeId: 'ch_5', status: 'FAILED', createdAt: 'bad-iso-date' }),
      createSyntheticOrder({ chargeId: 'ch_6', status: 'PENDING' }),
    ];
    await facade.selectBillingTab('HISTORY');
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toMatch(/[¥￥]1,500/);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('$3.50');

    queryRequired<HTMLButtonElement>(fixture, '#btn-load-more-orders').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.billingOrders()).toHaveLength(6);
    expect((fixture.nativeElement as HTMLElement).querySelector('#btn-load-more-orders')).toBeNull();

    fakeBff.allOrders = [];
    await facade.selectBillingTab('HISTORY');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#billing-orders-empty').textContent?.trim().length).toBeGreaterThan(
      0,
    );
  });

  it('handles Safari-safe synchronous popup pre-open for receipts from the History table', async () => {
    await facade.selectBillingTab('HISTORY');
    await fixture.whenStable();
    fixture.detectChanges();

    const replaceSpy = jest.fn();
    const closeSpy = jest.fn();
    const popupSpy = jest.spyOn(facade, 'openBlankPopupWindow').mockReturnValue({
      closed: false,
      opener: window,
      location: { replace: replaceSpy } as unknown as Location,
      close: closeSpy,
    } as unknown as Window);

    queryRequired<HTMLButtonElement>(fixture, '#btn-receipt-ch_ord_001').click();
    expect(popupSpy).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    expect(replaceSpy).toHaveBeenCalledWith(fakeBff.nextReceiptUrl);

    fakeBff.shouldFailReceipt = true;
    queryRequired<HTMLButtonElement>(fixture, '#btn-receipt-ch_ord_001').click();
    await flushMicrotasks();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('splits parenthetical product turn units so units stay unwrapped', async () => {
    await facade.selectBillingTab('SUBSCRIPTION');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.splitProductTitleParts('TRIAL_TICKET_50')).toEqual({
      main: 'トライアルチケット',
      suffix: '(+50回)',
    });
    expect(fixture.componentInstance.splitProductTitleParts('UNKNOWN')).toEqual({
      main: facade.t('productUnknownTitle'),
      suffix: null,
    });
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.lot-row .nowrap-unit')?.textContent?.trim(),
    ).toBe('(+100回)');
  });

  it('reconciles 409 SUBSCRIPTION_ALREADY_CANCELING when clicking cancel portal from stale ACTIVE UI', async () => {
    await facade.selectBillingTab('SUBSCRIPTION');
    await fixture.whenStable();
    fixture.detectChanges();

    jest.spyOn(fakeBff, 'createPortal').mockRejectedValueOnce(
      new LoungeClientApiError(409, 'Already canceling', 'SUBSCRIPTION_ALREADY_CANCELING'),
    );
    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockImplementationOnce(async () => {
      fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
      return InMemoryLoungeBffFake.prototype.getSubscriptionDetail.call(fakeBff);
    });

    queryRequired<HTMLButtonElement>(fixture, '#btn-portal-cancel').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.errorMessage()).toContain('解約予約済み');
    expect(queryRequired<HTMLElement>(fixture, '#sub-status-value').dataset['status']).toBe('CANCELING');
  });

  describe('isEligibleCreditLotWithdrawal', () => {
    const baseTimeMs = Date.parse('2026-11-15T00:00:00.000Z');
    const activeLot: LoungeCreditLot = {
      id: 'lot_withdraw_1',
      uid: 'uid_test_001',
      productId: 'CHARGE_TICKET_100',
      isPaid: true,
      initialTurns: 100,
      remainingTurns: 100,
      currency: 'EUR',
      unitAmount: 350,
      status: 'ACTIVE',
      purchasedAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-04-30T00:00:00.000Z',
    };

    it.each([
      ['exact 14-day boundary', activeLot, true, baseTimeMs, true],
      ['within 14 days', { ...activeLot, purchasedAt: '2026-11-10T00:00:00.000Z' }, true, baseTimeMs, true],
      ['1ms past 14-day boundary', activeLot, true, baseTimeMs + 1, false],
      ['non-ACTIVE status', { ...activeLot, status: 'EXPIRED' as const }, true, baseTimeMs, false],
      ['partially consumed lot', { ...activeLot, remainingTurns: 99 }, true, baseTimeMs, false],
      ['invalid purchasedAt timestamp', { ...activeLot, purchasedAt: 'not-a-timestamp' }, true, baseTimeMs, false],
      ['phase2 disabled', activeLot, false, baseTimeMs, false],
    ])('evaluates %s -> %s', (_label, lot, phase2, nowMs, expected) => {
      expect(fixture.componentInstance.isEligibleCreditLotWithdrawal(lot, phase2, nowMs)).toBe(expected);
    });
  });

  it('handles resume dialog Escape/backdrop dismissal and EU lot withdrawal staging', async () => {
    fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
    fakeBff.catalog = { ...fakeBff.catalog, subscriptionStatus: 'CANCELING' };
    await facade.selectBillingTab('PLANS');
    await fixture.whenStable();
    fixture.detectChanges();

    facade.requestSubscriptionResumeConfirmation();
    fixture.detectChanges();
    const cancelEv = new Event('cancel', { cancelable: true });
    fixture.componentInstance.onResumeDialogCancel(cancelEv);
    expect(cancelEv.defaultPrevented).toBe(true);
    expect(facade.pendingSubscriptionResume()).toBe(false);

    facade.requestSubscriptionResumeConfirmation();
    fixture.detectChanges();
    const dialogEl = queryRequired<HTMLDialogElement>(fixture, '#resume-subscription-dialog');
    fixture.componentInstance.onResumeDialogBackdropClick({ target: dialogEl } as unknown as MouseEvent);
    expect(facade.pendingSubscriptionResume()).toBe(false);

    fixture.componentInstance.requestEuLotWithdrawal('lot_eu_99');
    expect(facade.pendingEuWithdrawal()).toEqual({
      targetType: 'CREDIT_LOT',
      targetId: 'lot_eu_99',
      confirmedWithdrawal: true,
    });
  });

  it('formats order amounts, dates, and zero-today USD charges with safe fallbacks', () => {
    const cmp = fixture.componentInstance;
    expect(cmp.formatDateTime(null)).toBe('—');
    expect(cmp.formatDateTime('bad-iso')).toBe('bad-iso');
    expect(cmp.formatDateTime('2026-11-24T01:00:00.000Z').length).toBeGreaterThan(0);
    expect(cmp.formatOrderAmount({ amountMinor: 500, currency: 'INVALID' })).toBe('INVALID 5');

    facade.accountSummary.update((prev) =>
      prev
        ? { ...prev, subscription: { ...prev.subscription, billingCurrency: 'USD' } }
        : prev,
    );
    expect(cmp.formattedZeroTodayCharge()).toBe('$0.00');
  });

  it('shows 60-day validity badge and disables purchases and resume while keeping portal enabled when paused', async () => {
    const chargeCard = queryRequired<HTMLElement>(fixture, '#product-card-CHARGE_TICKET_100');
    expect(chargeCard.textContent).toContain('60日間');

    fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
    facade.accountSummary.update((prev) =>
      prev
        ? { ...prev, subscription: { ...prev.subscription, status: 'CANCELING', cancelAtPeriodEnd: true } }
        : prev,
    );
    facade.billingCatalog.set({
      ...fakeBff.catalog,
      newPurchasesPaused: true,
      subscriptionStatus: 'CANCELING',
      products: fakeBff.catalog.products.map((p) =>
        p.productId === 'STANDARD_MONTHLY'
          ? { ...p, eligible: false, ineligibleReason: 'SUBSCRIPTION_ALREADY_ACTIVE' }
          : { ...p, eligible: false, ineligibleReason: 'NEW_PURCHASES_PAUSED' },
      ),
    });
    fixture.detectChanges();

    expect(
      queryRequired<HTMLElement>(fixture, '#billing-new-purchases-paused-banner').getAttribute('role'),
    ).toBe('status');
    const trialBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-TRIAL_TICKET_50');
    expect(trialBtn.disabled).toBe(true);
    expect(trialBtn.getAttribute('aria-disabled')).toBe('true');
    expect(trialBtn.classList.contains('btn-disabled')).toBe(true);
    expect(trialBtn.textContent).toContain('新規受付停止中');

    const stdBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY');
    expect(stdBtn.disabled).toBe(true);
    expect(stdBtn.getAttribute('aria-disabled')).toBe('true');
    expect(stdBtn.classList.contains('btn-disabled')).toBe(true);
    expect(stdBtn.textContent).toContain('新規受付停止中');
    expect(fixture.componentInstance.canResumeSubscription()).toBe(false);

    // Existing Customer Portal management button stays enabled in Subscription tab
    const portalDefaultBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-portal-default');
    expect(portalDefaultBtn.disabled).toBe(false);
  });

  it('reacts immediately to mid-session pause signal even when cached catalog still shows unpaused', () => {
    facade.billingCatalog.set({
      ...fakeBff.catalog,
      newPurchasesPaused: false,
      products: fakeBff.catalog.products.map((p) => ({
        ...p,
        available: true,
        eligible: true,
        ineligibleReason: undefined,
      })),
    });
    facade.newPurchasesPaused.set(true);
    fixture.detectChanges();

    expect(
      queryRequired<HTMLElement>(fixture, '#billing-new-purchases-paused-banner').getAttribute('role'),
    ).toBe('status');
    const chargeCard = queryRequired<HTMLElement>(fixture, '#product-card-CHARGE_TICKET_100');
    expect(chargeCard.classList.contains('product-disabled')).toBe(true);
    const chargeBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-CHARGE_TICKET_100');
    expect(chargeBtn.disabled).toBe(true);
    expect(chargeBtn.getAttribute('aria-disabled')).toBe('true');
    expect(chargeBtn.classList.contains('btn-disabled')).toBe(true);
    expect(chargeBtn.textContent).toContain('新規受付停止中');

    const stdCard = queryRequired<HTMLElement>(fixture, '#product-card-STANDARD_MONTHLY');
    expect(stdCard.classList.contains('product-recommended')).toBe(false);

    // Mid-session pause also disables a canceling STANDARD_MONTHLY resume action immediately
    facade.accountSummary.update((prev) =>
      prev
        ? { ...prev, subscription: { ...prev.subscription, status: 'CANCELING', cancelAtPeriodEnd: true } }
        : prev,
    );
    facade.billingCatalog.set({
      ...fakeBff.catalog,
      newPurchasesPaused: false,
      subscriptionStatus: 'CANCELING',
      products: fakeBff.catalog.products.map((p) =>
        p.productId === 'STANDARD_MONTHLY'
          ? { ...p, available: true, eligible: false, ineligibleReason: 'SUBSCRIPTION_ALREADY_ACTIVE' }
          : { ...p, available: true, eligible: true, ineligibleReason: undefined },
      ),
    });
    fixture.detectChanges();

    const stdBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-select-product-STANDARD_MONTHLY');
    expect(stdBtn.disabled).toBe(true);
    expect(stdBtn.getAttribute('aria-disabled')).toBe('true');
    expect(stdBtn.classList.contains('btn-disabled')).toBe(true);
    expect(stdBtn.textContent).toContain('新規受付停止中');
  });
});
