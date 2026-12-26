import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  LoungeBillingOrdersResponseDto,
  LoungeSubscriptionDetailResponseDto,
} from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeBillingPort } from '../ports/lounge-billing.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticCatalog,
} from '../../testing/lounge-test-fixtures.helpers';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeBillingStore } from './lounge-billing.store';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeBillingStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeBillingStore;
  let shell: LoungeShellStore;
  let accountStore: LoungeAccountOptionsStore;

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    fakeBff = new InMemoryLoungeBffFake();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        { provide: LoungeBillingPort, useValue: fakeBff },
        { provide: LoungeAuthService, useValue: { configure: jest.fn() } },
      ],
    });
    store = TestBed.inject(LoungeBillingStore);
    shell = TestBed.inject(LoungeShellStore);
    accountStore = TestBed.inject(LoungeAccountOptionsStore);
    shell.isProductionRuntime.set(false);
    accountStore.applyHydratedSummary(createSyntheticAccountSummary(), 1);
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    TestBed.resetTestingModule();
  });

  it('ignores stale tab responses and rejections during concurrent billing tab switches', async () => {
    let resolveSub!: (val: LoungeSubscriptionDetailResponseDto) => void;
    let resolveOrders!: (val: LoungeBillingOrdersResponseDto) => void;
    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockReturnValueOnce(
      new Promise<LoungeSubscriptionDetailResponseDto>((resolve) => {
        resolveSub = resolve;
      }),
    );
    jest.spyOn(fakeBff, 'listOrders').mockReturnValueOnce(
      new Promise<LoungeBillingOrdersResponseDto>((resolve) => {
        resolveOrders = resolve;
      }),
    );

    const subPromise = store.selectBillingTab('SUBSCRIPTION');
    const historyPromise = store.selectBillingTab('HISTORY');
    resolveSub(await InMemoryLoungeBffFake.prototype.getSubscriptionDetail.call(fakeBff));
    await subPromise;

    expect(store.billingTab()).toBe('HISTORY');
    expect(store.isLoadingBilling()).toBe(true);

    resolveOrders({ orders: fakeBff.allOrders.slice(0, 1), nextCursor: null, hasMore: false });
    await historyPromise;
    expect(store.isLoadingBilling()).toBe(false);
    expect(store.billingOrders()).toHaveLength(1);

    let rejectSub!: (err: unknown) => void;
    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockReturnValueOnce(
      new Promise<LoungeSubscriptionDetailResponseDto>((_, reject) => {
        rejectSub = reject;
      }),
    );
    const p1 = store.selectBillingTab('SUBSCRIPTION');
    const p2 = store.selectBillingTab('PLANS');
    rejectSub(new Error('Stale tab failure'));
    await Promise.all([p1, p2]);
    expect(store.billingTab()).toBe('PLANS');
    expect(shell.errorMessage()).toBeNull();
  });

  it('syncs stale accountSummary status to CANCELING when loading PLANS catalog', async () => {
    fakeBff.catalog = createSyntheticCatalog({ subscriptionStatus: 'CANCELING' });
    await store.selectBillingTab('PLANS');
    expect(accountStore.accountSummary()?.subscription.status).toBe('CANCELING');
    expect(accountStore.accountSummary()?.subscription.cancelAtPeriodEnd).toBe(true);
  });

  it('syncs newPurchasesPaused from catalog and blocks pre-checkout and resume dialogs while paused', async () => {
    fakeBff.catalog = createSyntheticCatalog({
      newPurchasesPaused: true,
      subscriptionStatus: 'CANCELING',
    });
    await store.selectBillingTab('PLANS');
    expect(shell.newPurchasesPaused()).toBe(true);

    store.openPreCheckoutModal(fakeBff.catalog.products[0]);
    expect(store.selectedCheckoutProduct()).toBeNull();

    store.requestSubscriptionResumeConfirmation();
    expect(store.pendingSubscriptionResume()).toBe(false);
  });

  it('closes pre-checkout modal and flips paused signal when checkout returns NEW_PURCHASES_PAUSED mid-session', async () => {
    const product = fakeBff.catalog.products[1];
    store.openPreCheckoutModal(product);
    const refreshedCatalog = createSyntheticCatalog({ newPurchasesPaused: true });
    jest
      .spyOn(fakeBff, 'createCheckout')
      .mockRejectedValueOnce(new LoungeClientApiError(409, 'Paused', 'NEW_PURCHASES_PAUSED'));
    const catalogSpy = jest.spyOn(fakeBff, 'getCatalog').mockResolvedValueOnce(refreshedCatalog);

    await store.submitCheckout(
      {
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      },
      jest.fn(),
    );

    expect(shell.newPurchasesPaused()).toBe(true);
    expect(store.selectedCheckoutProduct()).toBeNull();
    expect(catalogSpy).toHaveBeenCalledTimes(1);
    expect(store.billingCatalog()?.newPurchasesPaused).toBe(true);
    expect(shell.errorMessage()).toBe(shell.t('errorNewPurchasesPaused'));
  });

  it('flips paused signal on resume 409 NEW_PURCHASES_PAUSED even if follow-up catalog refresh rejects', async () => {
    jest
      .spyOn(fakeBff, 'resumeSubscription')
      .mockRejectedValueOnce(new LoungeClientApiError(409, 'Paused', 'NEW_PURCHASES_PAUSED'));
    jest.spyOn(fakeBff, 'getCatalog').mockRejectedValueOnce(new Error('Network blip'));

    await store.confirmResumeSubscription();

    expect(shell.newPurchasesPaused()).toBe(true);
    expect(shell.errorMessage()).toBe(shell.t('errorNewPurchasesPaused'));
  });

  it('keeps paused signal true on checkout 409 NEW_PURCHASES_PAUSED when refresh rejects and unpauses cleanly on reload', async () => {
    const product = fakeBff.catalog.products[1];
    store.openPreCheckoutModal(product);
    jest
      .spyOn(fakeBff, 'createCheckout')
      .mockRejectedValueOnce(new LoungeClientApiError(409, 'Paused', 'NEW_PURCHASES_PAUSED'));
    jest.spyOn(fakeBff, 'getCatalog').mockRejectedValueOnce(new Error('Refresh down'));

    await store.submitCheckout(
      {
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      },
      jest.fn(),
    );
    expect(shell.newPurchasesPaused()).toBe(true);
    expect(store.selectedCheckoutProduct()).toBeNull();

    // Subsequent catalog reload returning newPurchasesPaused: false clears paused state
    fakeBff.catalog = createSyntheticCatalog({ newPurchasesPaused: false });
    await store.selectBillingTab('PLANS');
    expect(shell.newPurchasesPaused()).toBe(false);
  });

  it('rejects untrusted Stripe Checkout URLs and keeps loading lock on trusted redirect', async () => {
    const navSpy = jest.fn();
    const product = fakeBff.catalog.products[1];
    store.openPreCheckoutModal({ ...product, eligible: false });
    expect(store.selectedCheckoutProduct()).toBeNull();

    store.openPreCheckoutModal(product);
    fakeBff.nextCheckoutUrl = 'https://evil.example/pay';
    await store.submitCheckout(
      {
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      },
      navSpy,
    );
    expect(navSpy).not.toHaveBeenCalled();
    expect(shell.errorMessage()).toBe(shell.t('errorUntrustedRedirectUrl'));
    expect(store.isLoadingBilling()).toBe(false);

    fakeBff.nextCheckoutUrl = 'https://checkout.stripe.com/c/pay/cs_ok';
    await store.submitCheckout(
      {
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      },
      navSpy,
    );
    expect(navSpy).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_ok');
    expect(store.isLoadingBilling()).toBe(true);
    expect(store.selectedCheckoutProduct()).toBeNull();
  });

  it('reconciles subscription detail when subscription_cancel portal returns 409', async () => {
    jest.spyOn(fakeBff, 'createPortal').mockRejectedValueOnce(
      new LoungeClientApiError(409, 'Already canceling', 'SUBSCRIPTION_ALREADY_CANCELING'),
    );
    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockImplementationOnce(async () => {
      fakeBff.subscription = { ...fakeBff.subscription, status: 'CANCELING', cancelAtPeriodEnd: true };
      return InMemoryLoungeBffFake.prototype.getSubscriptionDetail.call(fakeBff);
    });

    await store.openCustomerPortal('subscription_cancel', jest.fn());
    expect(shell.errorMessage()).toContain(shell.t('errorSubscriptionAlreadyCanceling'));
    expect(accountStore.accountSummary()?.subscription.status).toBe('CANCELING');
  });

  it('handles receipt popup navigation, failure close, untrusted URL, and popup-blocker fallback', async () => {
    const replaceSpy = jest.fn();
    const closeSpy = jest.fn();
    const openPopup = jest.fn(
      () =>
        ({
          closed: false,
          location: { replace: replaceSpy } as unknown as Location,
          close: closeSpy,
        }) as unknown as Window,
    );
    const navSpy = jest.fn();

    await store.openOrderReceipt('ch_ord_001', openPopup, navSpy);
    expect(replaceSpy).toHaveBeenCalledWith('https://pay.stripe.com/receipts/ch_ord_001');

    fakeBff.shouldFailReceipt = true;
    await store.openOrderReceipt('ch_ord_001', openPopup, navSpy);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    fakeBff.shouldFailReceipt = false;

    fakeBff.nextReceiptUrl = 'https://evil.example/receipt';
    await store.openOrderReceipt('ch_ord_001', openPopup, navSpy);
    expect(shell.errorMessage()).toBe(shell.t('errorUntrustedRedirectUrl'));

    fakeBff.nextReceiptUrl = 'https://pay.stripe.com/receipts/fallback';
    await store.openOrderReceipt('ch_ord_001', () => null, navSpy);
    expect(navSpy).toHaveBeenCalledWith('https://pay.stripe.com/receipts/fallback');
  });

  it('deduplicates appended order pages in loadMoreOrders()', async () => {
    store.billingOrders.set(fakeBff.allOrders.slice(0, 1));
    store.billingOrdersHasMore.set(true);
    store.billingOrdersNextCursor.set('ch_ord_001');
    jest.spyOn(fakeBff, 'listOrders').mockResolvedValueOnce({
      orders: fakeBff.allOrders.slice(0, 1),
      nextCursor: null,
      hasMore: false,
    });

    await store.loadMoreOrders();
    expect(store.billingOrders()).toHaveLength(1);
    expect(store.billingOrdersHasMore()).toBe(false);
  });

  it('manages EU withdrawal 2-step confirmation and subscription resume 409 sync', async () => {
    store.requestEuWithdrawalConfirmation({
      targetType: 'CREDIT_LOT',
      targetId: 'lot_eu_1',
      confirmedWithdrawal: true,
    });
    store.cancelEuWithdrawalConfirmation();
    expect(store.pendingEuWithdrawal()).toBeNull();

    store.requestEuWithdrawalConfirmation({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
    await store.confirmPendingEuWithdrawal();
    expect(store.billingBannerNotice()?.tone).toBe('success');

    fakeBff.shouldFailResumeAlreadyCanceled = true;
    await store.confirmResumeSubscription();
    expect(shell.errorMessage()).toBe(shell.t('errorSubscriptionAlreadyCanceled'));
    expect(accountStore.accountSummary()?.subscription.status).toBe('CANCELED');
  });

  it('reconciles checkout=success, autoRefund, missing session_id, cancel, and portal_return redirects', async () => {
    fakeBff.autoRefundOnVerify = true;
    window.history.replaceState({}, '', '/?checkout=success&session_id=cs_abc');
    await store.handleBillingRedirectReturn();
    expect(store.billingBannerNotice()?.tone).toBe('warning');
    expect(window.location.search).toBe('');

    window.history.replaceState({}, '', '/?checkout=success&emuXUser=invalid!param');
    await store.handleBillingRedirectReturn();
    expect(shell.errorMessage()).toBe(shell.t('errorCheckoutVerificationMissing'));
    expect(window.location.search).toBe('');

    window.history.replaceState({}, '', '/?checkout=cancel&transient=1&emuXUser=x_keep_1');
    await store.handleBillingRedirectReturn();
    expect(store.billingTab()).toBe('PLANS');
    expect(window.location.search).toBe('?emuXUser=x_keep_1');

    shell.isProductionRuntime.set(true);
    window.history.replaceState({}, '', '/?portal_return=1&emuXUser=emu_strip');
    await store.handleBillingRedirectReturn();
    expect(store.billingTab()).toBe('SUBSCRIPTION');
    expect(window.location.search).toBe('');
  });

  it('guards billing actions when accountSummary is absent, loading, or parameters are blank', async () => {
    accountStore.accountSummary.set(null);
    await store.selectBillingTab('SUBSCRIPTION');
    accountStore.applyHydratedSummary(createSyntheticAccountSummary(), 1);

    await store.openOrderReceipt('   ', jest.fn(), jest.fn());
    store.isLoadingBilling.set(true);
    await store.openCustomerPortal('default', jest.fn());
    store.isLoadingBilling.set(false);
    store.billingOrdersHasMore.set(false);
    await store.loadMoreOrders();
    store.billingOrdersHasMore.set(true);
    store.billingOrdersNextCursor.set(null);
    await store.loadMoreOrders();
    expect(shell.errorMessage()).toBeNull();
  });

  it('surfaces localized error messages on checkout, portal, orders, withdrawal, and redirect failures', async () => {
    const navSpy = jest.fn();
    store.openPreCheckoutModal(fakeBff.catalog.products[1]);
    jest.spyOn(fakeBff, 'createCheckout').mockRejectedValueOnce('raw checkout err');
    await store.submitCheckout(
      {
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      },
      navSpy,
    );
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
    expect(store.isLoadingBilling()).toBe(false);

    jest.spyOn(fakeBff, 'createPortal').mockResolvedValueOnce({
      portalUrl: 'https://untrusted.example/portal',
    });
    await store.openCustomerPortal('default', navSpy);
    expect(shell.errorMessage()).toBe(shell.t('errorUntrustedRedirectUrl'));

    jest.spyOn(fakeBff, 'createPortal').mockRejectedValueOnce(new Error('Portal failed'));
    await store.openCustomerPortal('default', navSpy);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    store.billingOrdersHasMore.set(true);
    store.billingOrdersNextCursor.set('ch_1');
    jest.spyOn(fakeBff, 'listOrders').mockRejectedValueOnce(new Error('Orders failed'));
    await store.loadMoreOrders();
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    jest.spyOn(fakeBff, 'withdrawEu').mockRejectedValueOnce(new Error('EU withdraw failed'));
    await store.submitEuWithdrawal({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    jest.spyOn(fakeBff, 'getCatalog').mockRejectedValueOnce(new Error('Catalog outage'));
    await store.selectBillingTab('PLANS');
    expect(store.billingCatalogError()).toBe(true);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockRejectedValueOnce(new Error('Sub detail outage'));
    await store.selectBillingTab('SUBSCRIPTION');
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('tolerates soft listOrders failure on checkout=success and surfaces verify/portal_return errors', async () => {
    jest.spyOn(fakeBff, 'listOrders').mockRejectedValueOnce(new Error('Orders soft fail'));
    window.history.replaceState({}, '', '/?checkout=success&session_id=cs_soft');
    await store.handleBillingRedirectReturn();
    expect(store.billingBannerNotice()?.tone).toBe('success');
    expect(store.billingCatalog()?.currency).toBe('JPY');
    expect(shell.errorMessage()).toBeNull();

    jest.spyOn(fakeBff, 'reconcileCheckoutSession').mockRejectedValueOnce(new Error('Verify down'));
    window.history.replaceState({}, '', '/?checkout=success&session_id=cs_fail');
    await store.handleBillingRedirectReturn();
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));

    jest.spyOn(fakeBff, 'getSubscriptionDetail').mockRejectedValueOnce(new Error('Portal down'));
    window.history.replaceState({}, '', '/?portal_return=1');
    await store.handleBillingRedirectReturn();
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
  });

  it('syncs shell.newPurchasesPaused both ways (true -> false and false -> true) on checkout=success redirect return', async () => {
    shell.newPurchasesPaused.set(true);
    fakeBff.catalog = createSyntheticCatalog({ newPurchasesPaused: false });
    window.history.replaceState({}, '', '/?checkout=success&session_id=cs_unpause');
    await store.handleBillingRedirectReturn();
    expect(shell.newPurchasesPaused()).toBe(false);

    fakeBff.catalog = createSyntheticCatalog({ newPurchasesPaused: true });
    window.history.replaceState({}, '', '/?checkout=success&session_id=cs_pause');
    await store.handleBillingRedirectReturn();
    expect(shell.newPurchasesPaused()).toBe(true);
  });

  it('resets all billing state cleanly via reset()', () => {
    store.billingTab.set('HISTORY');
    store.billingOrders.set(fakeBff.allOrders);
    store.billingBannerNotice.set({ tone: 'info', text: 'notice' });
    store.selectedCheckoutProduct.set(fakeBff.catalog.products[0]);
    store.reset();

    expect(store.billingTab()).toBe('PLANS');
    expect(store.billingOrders()).toEqual([]);
    expect(store.billingBannerNotice()).toBeNull();
    expect(store.selectedCheckoutProduct()).toBeNull();
  });
});
