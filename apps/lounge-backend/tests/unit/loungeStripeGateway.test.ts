import Stripe from 'stripe';
import { DisabledLoungeStripeGatewayAdapter } from '../../src/features/billing/adapters/disabledLoungeStripeGateway.adapter';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';
import { createSignedStripeWebhookArgs } from '../helpers/inMemoryFirestore.helpers';

function createMockStripeSdk() {
  return {
    customers: {
      retrieve: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'cus_created_1' }),
      del: jest.fn().mockResolvedValue({ id: 'cus_del', deleted: true }),
    },
    checkout: {
      sessions: {
        create: jest.fn(),
        retrieve: jest.fn(),
        list: jest.fn().mockReturnValue(
          (async function* () {
            yield { id: 'cs_open_1' };
          })(),
        ),
        expire: jest.fn().mockResolvedValue({ id: 'cs_open_1' }),
      },
    },
    billingPortal: {
      sessions: {
        create: jest.fn().mockResolvedValue({ url: 'https://billing.stripe.com/p/session' }),
      },
    },
    subscriptions: {
      retrieve: jest.fn(),
      list: jest.fn().mockReturnValue(
        (async function* () {
          yield { id: 'sub_active_1', status: 'active' };
          yield { id: 'sub_done', status: 'canceled' };
        })(),
      ),
      cancel: jest.fn().mockResolvedValue({ id: 'sub_active_1', status: 'canceled' }),
    },
    subscriptionSchedules: {
      list: jest.fn().mockReturnValue(
        (async function* () {
          yield { id: 'sched_1', status: 'active' };
        })(),
      ),
      release: jest.fn().mockResolvedValue({ id: 'sched_1' }),
    },
    invoices: {
      list: jest.fn().mockReturnValue(
        (async function* () {
          yield { id: 'in_open_1' };
        })(),
      ),
      voidInvoice: jest.fn().mockResolvedValue({ id: 'in_open_1' }),
    },
    charges: {
      list: jest.fn(),
      retrieve: jest.fn(),
    },
    invoicePayments: {
      list: jest.fn(),
    },
    refunds: {
      create: jest.fn().mockResolvedValue({ id: 're_1' }),
    },
    webhooks: {
      constructEvent: jest.fn(),
    },
  };
}

describe('Private Lounge Stripe Gateway Adapters', () => {
  describe('StripeSdkGatewayAdapter', () => {
    it('reuses an active existing Stripe customer without creating a new one', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.customers.retrieve.mockResolvedValueOnce({ id: 'cus_existing', deleted: false });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const res = await adapter.ensureCustomer({
        existingCustomerId: 'cus_existing',
        uid: 'u1',
        xHandle: '@u1',
        countryCode: 'JP',
      });

      expect(res.customerId).toBe('cus_existing');
      expect(mockStripe.customers.create).not.toHaveBeenCalled();
    });

    it('recreates a Stripe customer with an idempotency key when existing record is deleted or missing', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.customers.retrieve
        .mockResolvedValueOnce({ id: 'cus_deleted', deleted: true })
        .mockRejectedValueOnce({ code: 'resource_missing' });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const deletedRes = await adapter.ensureCustomer({
        existingCustomerId: 'cus_deleted',
        uid: 'u1',
        xHandle: '@u1',
        countryCode: 'JP',
      });
      const missingRes = await adapter.ensureCustomer({
        existingCustomerId: 'cus_missing',
        uid: 'u2',
        xHandle: '@u2',
        countryCode: 'US',
      });

      expect(deletedRes.customerId).toBe('cus_created_1');
      expect(missingRes.customerId).toBe('cus_created_1');
      expect(mockStripe.customers.create).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({ idempotencyKey: 'lounge_customer_u2' }),
      );
    });

    it('creates payment and subscription Checkout Sessions with automatic tax and managed payments disabled', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.checkout.sessions.create
        .mockResolvedValueOnce({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' })
        .mockResolvedValueOnce({ id: 'cs_sub', url: 'https://checkout.stripe.com/pay/cs_sub' });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const paymentSession = await adapter.createCheckoutSession({
        customerId: 'cus_created_1',
        uid: 'u1',
        productId: 'CHARGE_TICKET_100',
        mode: 'payment',
        priceId: 'price_1',
        currency: 'JPY',
        successUrl: 'https://example.com/ok',
        cancelUrl: 'https://example.com/cancel',
        allowPromotionCodes: true,
        enableInvoiceCreation: true,
        submitMessage: 'Submit',
        locale: 'ja',
        metadata: { uid: 'u1' },
      });
      const subSession = await adapter.createCheckoutSession({
        customerId: 'cus_created_1',
        uid: 'u1',
        productId: 'STANDARD_MONTHLY',
        mode: 'subscription',
        priceId: 'price_sub',
        currency: 'USD',
        successUrl: 'https://example.com/ok',
        cancelUrl: 'https://example.com/cancel',
        allowPromotionCodes: false,
        enableInvoiceCreation: false,
        submitMessage: 'Monthly',
        locale: 'en',
        metadata: { uid: 'u1' },
      });

      expect(paymentSession.id).toBe('cs_1');
      expect(subSession.id).toBe('cs_sub');
      expect(mockStripe.checkout.sessions.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          locale: 'ja',
          automatic_tax: { enabled: false },
          managed_payments: { enabled: false },
        }),
      );
      expect(mockStripe.checkout.sessions.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          locale: 'en',
          automatic_tax: { enabled: false },
          managed_payments: { enabled: false },
        }),
      );
    });

    it('fails fast when Stripe Checkout Session creation omits a hosted URL', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.checkout.sessions.create.mockResolvedValueOnce({ id: 'cs_nourl', url: null });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      await expect(
        adapter.createCheckoutSession({
          customerId: 'cus_created_1',
          uid: 'u1',
          productId: 'TRIAL_TICKET_50',
          mode: 'payment',
          priceId: 'price_t',
          currency: 'JPY',
          successUrl: 'https://example.com/ok',
          cancelUrl: 'https://example.com/cancel',
          allowPromotionCodes: false,
          enableInvoiceCreation: false,
          submitMessage: 'Trial',
          metadata: {},
        }),
      ).rejects.toThrow(/did not return a hosted URL/);
      await expect(
        adapter.createCheckoutSession({
          customerId: 'cus_created_1',
          uid: 'u1',
          productId: 'TRIAL_TICKET_50',
          mode: 'payment',
          priceId: 'price_t',
          currency: 'JPY',
          successUrl: 'https://example.com/ok',
          cancelUrl: 'https://example.com/cancel',
          allowPromotionCodes: false,
          enableInvoiceCreation: false,
          submitMessage: 'a'.repeat(1201),
          metadata: {},
        }),
      ).rejects.toThrow(/exceeds maximum length/);
    });

    it('normalizes expanded Checkout Session customer and payment intent identifiers', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.checkout.sessions.retrieve.mockResolvedValueOnce({
        id: 'cs_1',
        url: 'https://checkout.stripe.com/pay/cs_1',
        customer: { id: 'cus_created_1' },
        mode: 'payment',
        payment_status: 'paid',
        payment_intent: { id: 'pi_1', created: 1795400000 },
        currency: 'jpy',
        amount_total: 500,
        metadata: { uid: 'uid_1', productId: 'CHARGE_TICKET_100', ignoredNum: 42 },
      });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const retrieved = await adapter.retrieveCheckoutSession('cs_1');
      expect(retrieved).toMatchObject({
        customerId: 'cus_created_1',
        paymentIntentId: 'pi_1',
        currency: 'JPY',
        amountTotal: 500,
        metadata: { uid: 'uid_1', productId: 'CHARGE_TICKET_100' },
      });
    });

    it.each([
      { flow: 'payment_method_update' as const, configurationId: 'bpc_1', subscriptionId: undefined },
      { flow: 'subscription_cancel' as const, configurationId: undefined, subscriptionId: 'sub_1' },
      { flow: 'default' as const, configurationId: undefined, subscriptionId: undefined },
    ])('creates Billing Portal sessions for flow $flow', async ({ flow, configurationId, subscriptionId }) => {
      const mockStripe = createMockStripeSdk();
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const res = await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow,
        ...(configurationId ? { configurationId } : {}),
        ...(subscriptionId ? { subscriptionId } : {}),
      });

      expect(res.url).toBe('https://billing.stripe.com/p/session');
    });

    it('maps paused Stripe subscription snapshot to past_due and preserves schedule ID', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.subscriptions.retrieve.mockResolvedValueOnce({
        id: 'sub_1',
        customer: { id: 'cus_created_1' },
        status: 'paused',
        cancel_at_period_end: false,
        currency: 'usd',
        latest_invoice: { id: 'in_1' },
        schedule: { id: 'sub_sched_1' },
        items: { data: [{ current_period_end: 1798000000 }] },
      });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const subSnap = await adapter.retrieveSubscription('sub_1');
      expect(subSnap.status).toBe('past_due');
      expect(subSnap.scheduleId).toBe('sub_sched_1');
    });

    it('lists and retrieves normalized Stripe charge records', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.charges.list.mockResolvedValueOnce({
        data: [
          {
            id: 'ch_1',
            customer: 'cus_1',
            status: 'succeeded',
            amount: 500,
            amount_refunded: 0,
            refunded: false,
            disputed: false,
            currency: 'jpy',
            created: 1795400000,
            payment_intent: 'pi_1',
            receipt_url: 'https://pay.stripe.com/receipts/ch_1',
            metadata: { productId: 'CHARGE_TICKET_100' },
          },
        ],
        has_more: false,
      });
      mockStripe.charges.retrieve.mockResolvedValueOnce({
        id: 'ch_1',
        customer: 'cus_1',
        status: 'failed',
        amount: 500,
        amount_refunded: 0,
        refunded: false,
        disputed: false,
        currency: 'usd',
        created: 1795400000,
        metadata: {},
      });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      expect((await adapter.listCharges({ customerId: 'cus_1', limit: 10 })).charges).toHaveLength(1);
      expect((await adapter.retrieveCharge('ch_1')).status).toBe('failed');
    });

    it('resolves invoices from invoicePayments while ignoring empty or deleted invoices', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.invoicePayments.list
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValueOnce({ data: [{ invoice: { id: 'in_del', deleted: true } }] })
        .mockResolvedValueOnce({
          data: [
            {
              invoice: {
                id: 'in_real',
                period_end: 1798000000,
                parent: { subscription_details: { subscription: { id: 'sub_1' } } },
              },
            },
          ],
        });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      expect(await adapter.resolveInvoiceByPaymentIntent('pi_none')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_deleted')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_real')).toMatchObject({
        id: 'in_real',
        subscriptionId: 'sub_1',
      });
    });

    it('issues refunds, tolerates missing subscriptions on cancel, and deletes customers', async () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.subscriptions.cancel.mockRejectedValueOnce({ code: 'resource_missing' });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      const refund = await adapter.createFullRefund({
        paymentIntentId: 'pi_1',
        idempotencyKey: 'key_1',
        reason: 'duplicate',
        amountMinor: 500,
      });
      await adapter.cancelSubscriptionImmediately('sub_missing');
      await adapter.cancelAndDeleteCustomer('cus_1');

      expect(refund).toEqual({ refundId: 're_1' });
      expect(mockStripe.customers.del).toHaveBeenCalledWith('cus_1');
    });

    it('delegates webhook signature verification and wraps invalid signatures', () => {
      const mockStripe = createMockStripeSdk();
      mockStripe.webhooks.constructEvent
        .mockReturnValueOnce({
          id: 'evt_1',
          type: 'invoice.paid',
          data: { object: { id: 'in_1' } },
        })
        .mockImplementationOnce(() => {
          throw new Error('bad sig');
        });
      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      expect(adapter.constructWebhookEvent(Buffer.from('{}'), 'sig', 'whsec_1').type).toBe(
        'invoice.paid',
      );
      expect(() => adapter.constructWebhookEvent(Buffer.from('{}'), 'bad', 'whsec_1')).toThrow(
        /Invalid Stripe webhook signature/,
      );
    });
  });

  describe('LocalTestStripeGatewayAdapter', () => {
    it('applies signed invoice.payment_failed and invoice.paid webhook events to seeded state', async () => {
      const localStripe = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      localStripe.seedTestSubscriptionState({
        id: 'sub_syn_1',
        customerId: 'cus_syn_1',
        status: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEndIso: '2026-12-24T00:00:00.000Z',
        latestInvoiceId: 'in_syn_1',
      });

      const signedFail = createSignedStripeWebhookArgs({
        id: 'evt_syn_1',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_syn_1', subscription: 'sub_syn_1' } },
      });
      expect(
        localStripe.constructWebhookEvent(signedFail.rawBody, signedFail.signature, signedFail.secret)
          .type,
      ).toBe('invoice.payment_failed');
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('past_due');

      const signedPaid = createSignedStripeWebhookArgs({
        id: 'evt_syn_2',
        type: 'invoice.paid',
        data: { object: { id: 'in_syn_2', subscription: 'sub_syn_1', period_end: 1799000000 } },
      });
      localStripe.constructWebhookEvent(signedPaid.rawBody, signedPaid.signature, signedPaid.secret);
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('active');
    });

    it('rejects tampered webhook signatures', () => {
      const localStripe = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const signed = createSignedStripeWebhookArgs({
        id: 'evt_syn_bad',
        type: 'invoice.paid',
        data: { object: {} },
      });

      expect(() =>
        localStripe.constructWebhookEvent(signed.rawBody, 't=123,v1=deadbeef', signed.secret),
      ).toThrow(/Invalid Stripe webhook signature/);
    });
  });

  describe('DisabledLoungeStripeGatewayAdapter', () => {
    const disabled = new DisabledLoungeStripeGatewayAdapter();

    it('reports isConfigured as false and returns empty read-only lists/lookups safely', async () => {
      expect(disabled.isConfigured).toBe(false);
      expect(await disabled.listCharges()).toEqual({ charges: [], hasMore: false });
      expect(await disabled.resolveInvoiceByPaymentIntent()).toBeNull();
      expect(await disabled.resolvePaymentIntentByInvoice()).toBeNull();
      await expect(disabled.cancelSubscriptionImmediately()).resolves.toBeUndefined();
      await expect(disabled.cancelAndDeleteCustomer()).resolves.toBeUndefined();
    });

    it.each([
      { name: 'ensureCustomer', invoke: () => disabled.ensureCustomer() },
      { name: 'createCheckoutSession', invoke: () => disabled.createCheckoutSession() },
      { name: 'retrieveCheckoutSession', invoke: () => disabled.retrieveCheckoutSession() },
      { name: 'createPortalSession', invoke: () => disabled.createPortalSession() },
      { name: 'retrieveSubscription', invoke: () => disabled.retrieveSubscription() },
      { name: 'resumeCancelingSubscription', invoke: () => disabled.resumeCancelingSubscription() },
      { name: 'retrieveCharge', invoke: () => disabled.retrieveCharge() },
      { name: 'createFullRefund', invoke: () => disabled.createFullRefund() },
    ])('fails closed with 409 COMING_SOON on %s', async ({ invoke }) => {
      await expect(invoke()).rejects.toMatchObject({
        statusCode: 409,
        code: 'COMING_SOON',
      });
    });

    it('fails closed with 409 COMING_SOON on constructWebhookEvent', () => {
      expect(() => disabled.constructWebhookEvent()).toThrow(
        expect.objectContaining({ statusCode: 409, code: 'COMING_SOON' }),
      );
    });
  });
});
