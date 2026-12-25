import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  LoungeBillingCatalogDto,
  LoungeBillingOrdersResponseDto,
  LoungeBillingReceiptResponseDto,
  LoungeCreateCheckoutResponseDto,
  LoungeCreatePortalResponseDto,
  LoungeEuWithdrawalResponseDto,
  LoungeResumeSubscriptionResponseDto,
  LoungeSubscriptionDetailResponseDto,
  LoungeVerifyCheckoutResponseDto,
} from '@rebecca/types';
import { createSyntheticSubscription } from '../../testing/lounge-test-fixtures.helpers';
import { HttpLoungeBillingAdapter } from './http-lounge-billing.adapter';

describe('HttpLoungeBillingAdapter', () => {
  let adapter: HttpLoungeBillingAdapter;
  let httpTesting: HttpTestingController;
  const sampleSub = createSyntheticSubscription({ uid: 'uid_http_1' });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeBillingAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('fetches catalog and creates or verifies Stripe Checkout Sessions', async () => {
    const catalogPromise = adapter.getCatalog();
    httpTesting.expectOne('/api/v1/lounge/billing/catalog').flush({} as LoungeBillingCatalogDto);
    await catalogPromise;

    const checkoutPromise = adapter.createCheckout({
      productId: 'CHARGE_TICKET_100',
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
    httpTesting.expectOne('/api/v1/lounge/billing/checkout').flush({
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
      sessionIdMasked: 'cs_...1',
    } satisfies LoungeCreateCheckoutResponseDto);
    expect((await checkoutPromise).sessionIdMasked).toBe('cs_...1');

    const verifyPromise = adapter.reconcileCheckoutSession({ sessionId: 'cs_1' });
    httpTesting.expectOne('/api/v1/lounge/billing/checkout/verify').flush({
      subscription: sampleSub,
      verified: true,
    } satisfies LoungeVerifyCheckoutResponseDto);
    expect((await verifyPromise).verified).toBe(true);
  });

  it('opens Customer Portal and loads subscription detail with optional portalReturn=1 param', async () => {
    const portalPromise = adapter.createPortal({ flow: 'default' });
    httpTesting.expectOne('/api/v1/lounge/billing/portal').flush({
      portalUrl: 'https://billing.stripe.com/p/1',
    } satisfies LoungeCreatePortalResponseDto);
    expect((await portalPromise).portalUrl).toBe('https://billing.stripe.com/p/1');

    const portalReturnPromise = adapter.getSubscriptionDetail({ portalReturn: true });
    httpTesting
      .expectOne('/api/v1/lounge/billing/subscription?portalReturn=1')
      .flush({} as LoungeSubscriptionDetailResponseDto);
    await portalReturnPromise;

    const plainPromise = adapter.getSubscriptionDetail();
    httpTesting
      .expectOne('/api/v1/lounge/billing/subscription')
      .flush({} as LoungeSubscriptionDetailResponseDto);
    await plainPromise;
  });

  it('resumes canceled-scheduled subscriptions and submits EU statutory withdrawal', async () => {
    const resumePromise = adapter.resumeSubscription();
    httpTesting
      .expectOne({ method: 'POST', url: '/api/v1/lounge/billing/subscription/resume' })
      .flush({ subscription: sampleSub, resumed: true } satisfies LoungeResumeSubscriptionResponseDto);
    expect((await resumePromise).resumed).toBe(true);

    const withdrawPromise = adapter.withdrawEu({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
    httpTesting
      .expectOne('/api/v1/lounge/billing/eu-withdrawal')
      .flush({} as LoungeEuWithdrawalResponseDto);
    await withdrawPromise;
  });

  it('lists orders with optional pagination params and encodes chargeId on receipt lookup', async () => {
    const plainOrdersPromise = adapter.listOrders();
    httpTesting.expectOne('/api/v1/lounge/billing/orders').flush({
      orders: [],
      hasMore: false,
      nextCursor: null,
    } satisfies LoungeBillingOrdersResponseDto);
    await plainOrdersPromise;

    const pagedOrdersPromise = adapter.listOrders({ limit: 10, startingAfter: 'ch_1' });
    httpTesting.expectOne('/api/v1/lounge/billing/orders?limit=10&startingAfter=ch_1').flush({
      orders: [],
      hasMore: false,
      nextCursor: null,
    } satisfies LoungeBillingOrdersResponseDto);
    await pagedOrdersPromise;

    const receiptPromise = adapter.getOrderReceipt('ch/1');
    httpTesting.expectOne('/api/v1/lounge/billing/orders/ch%2F1/receipt').flush({
      receiptUrl: 'https://pay.stripe.com/receipts/ch_1',
    } satisfies LoungeBillingReceiptResponseDto);
    expect((await receiptPromise).receiptUrl).toBe('https://pay.stripe.com/receipts/ch_1');
  });
});
