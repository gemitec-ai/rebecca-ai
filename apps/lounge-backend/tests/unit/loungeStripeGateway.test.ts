import Stripe from 'stripe';
import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { createSignedStripeWebhookArgs } from '../helpers/inMemoryFirestore.helpers';

const createSignedWebhookArgs = createSignedStripeWebhookArgs;

describe('Private Lounge Stripe Gateway Adapters', () => {
  describe('StripeSdkGatewayAdapter & LocalTestStripeGatewayAdapter', () => {
    it('delegates customers, Checkout, Portal, v23 subscriptions, invoicePayments refunds, and webhooks', async () => {
      const mockStripe = {
        customers: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({ id: 'cus_existing', deleted: false })
            .mockResolvedValueOnce({ id: 'cus_deleted', deleted: true })
            .mockRejectedValueOnce({ code: 'resource_missing' }),
          create: jest.fn().mockResolvedValue({ id: 'cus_created_1' }),
          del: jest.fn().mockResolvedValue({ id: 'cus_del', deleted: true }),
        },
        checkout: {
          sessions: {
            create: jest
              .fn()
              .mockResolvedValueOnce({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' })
              .mockResolvedValueOnce({ id: 'cs_sub', url: 'https://checkout.stripe.com/pay/cs_sub' })
              .mockResolvedValueOnce({ id: 'cs_nourl', url: null }),
            retrieve: jest.fn().mockResolvedValue({
              id: 'cs_1',
              url: 'https://checkout.stripe.com/pay/cs_1',
              customer: { id: 'cus_created_1' },
              mode: 'payment',
              payment_status: 'paid',
              payment_intent: { id: 'pi_1', created: 1795400000 },
              currency: 'jpy',
              amount_total: 500,
              metadata: { uid: 'uid_1', productId: 'CHARGE_TICKET_100', ignoredNum: 42 },
            }),
            list: jest.fn().mockReturnValue((async function* () {
              yield { id: 'cs_open_1' };
            })()),
            expire: jest.fn().mockResolvedValue({ id: 'cs_open_1' }),
          },
        },
        billingPortal: {
          sessions: {
            create: jest.fn().mockResolvedValue({ url: 'https://billing.stripe.com/p/session' }),
          },
        },
        subscriptions: {
          retrieve: jest.fn().mockResolvedValue({
            id: 'sub_1',
            customer: { id: 'cus_created_1' },
            status: 'paused',
            cancel_at_period_end: false,
            currency: 'usd',
            latest_invoice: { id: 'in_1' },
            schedule: { id: 'sub_sched_1' },
            items: { data: [{ current_period_end: 1798000000 }] },
          }),
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'sub_active_1', status: 'active' };
            yield { id: 'sub_done', status: 'canceled' };
          })()),
          cancel: jest
            .fn()
            .mockRejectedValueOnce({ code: 'resource_missing' })
            .mockResolvedValueOnce({ id: 'sub_active_1', status: 'canceled' }),
        },
        subscriptionSchedules: {
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'sched_1', status: 'active' };
          })()),
          release: jest.fn().mockResolvedValue({ id: 'sched_1' }),
        },
        invoices: {
          list: jest.fn().mockReturnValue((async function* () {
            yield { id: 'in_open_1' };
          })()),
          voidInvoice: jest.fn().mockResolvedValue({ id: 'in_open_1' }),
        },
        charges: {
          list: jest.fn().mockResolvedValue({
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
          }),
          retrieve: jest.fn().mockResolvedValue({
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
          }),
        },
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({
              data: [{ invoice: { id: 'in_del', deleted: true } }],
            })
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
            }),
        },
        refunds: {
          create: jest.fn().mockResolvedValue({ id: 're_1' }),
        },
        webhooks: {
          constructEvent: jest
            .fn()
            .mockReturnValueOnce({
              id: 'evt_1',
              type: 'invoice.paid',
              data: { object: { id: 'in_1' } },
            })
            .mockImplementationOnce(() => {
              throw new Error('bad sig');
            }),
        },
      };

      const adapter = new StripeSdkGatewayAdapter('sk_test_dummy', mockStripe as unknown as Stripe);

      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_existing', uid: 'u1', xHandle: '@u1', countryCode: 'JP' })).customerId,
      ).toBe('cus_existing');
      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_deleted', uid: 'u1', xHandle: '@u1', countryCode: 'JP' })).customerId,
      ).toBe('cus_created_1');
      expect(
        (await adapter.ensureCustomer({ existingCustomerId: 'cus_missing', uid: 'u2', xHandle: '@u2', countryCode: 'US' })).customerId,
      ).toBe('cus_created_1');
      expect(mockStripe.customers.create).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({ idempotencyKey: 'lounge_customer_u2' }),
      );

      await adapter.createCheckoutSession({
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
        metadata: { uid: 'u1' },
      });
      expect(mockStripe.checkout.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          automatic_tax: { enabled: false },
          managed_payments: { enabled: false },
        }),
      );
      await adapter.createCheckoutSession({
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
        metadata: { uid: 'u1' },
      });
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

      const retrievedSession = await adapter.retrieveCheckoutSession('cs_1');
      expect(retrievedSession.customerId).toBe('cus_created_1');
      expect(retrievedSession.paymentIntentId).toBe('pi_1');

      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'payment_method_update',
        configurationId: 'bpc_1',
      });
      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'subscription_cancel',
        subscriptionId: 'sub_1',
      });
      await adapter.createPortalSession({
        customerId: 'cus_1',
        returnUrl: 'https://example.com/?portal_return=1',
        flow: 'default',
      });

      const subSnap = await adapter.retrieveSubscription('sub_1');
      expect(subSnap.status).toBe('past_due');
      expect(subSnap.scheduleId).toBe('sub_sched_1');
      expect((await adapter.listCharges({ customerId: 'cus_1', limit: 10 })).charges).toHaveLength(1);
      expect((await adapter.retrieveCharge('ch_1')).status).toBe('failed');

      expect(await adapter.resolveInvoiceByPaymentIntent('pi_none')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_deleted')).toBeNull();
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_real')).toMatchObject({
        id: 'in_real',
        subscriptionId: 'sub_1',
      });

      await adapter.createFullRefund({
        paymentIntentId: 'pi_1',
        idempotencyKey: 'key_1',
        reason: 'duplicate',
        amountMinor: 500,
      });
      await adapter.cancelSubscriptionImmediately('sub_missing');
      await adapter.cancelAndDeleteCustomer('cus_1');
      expect(mockStripe.customers.del).toHaveBeenCalledWith('cus_1');

      expect(
        adapter.constructWebhookEvent(Buffer.from('{}'), 'sig', 'whsec_1').type,
      ).toBe('invoice.paid');
      expect(() => adapter.constructWebhookEvent(Buffer.from('{}'), 'bad', 'whsec_1')).toThrow(
        /Invalid Stripe webhook signature/,
      );

      // LocalTestStripeGatewayAdapter coverage for synthetic signature/state paths
      const localStripe = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      localStripe.seedTestSubscriptionState({
        id: 'sub_syn_1',
        customerId: 'cus_syn_1',
        status: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEndIso: '2026-12-24T00:00:00.000Z',
        latestInvoiceId: 'in_syn_1',
      });
      const signedFail = createSignedWebhookArgs({
        id: 'evt_syn_1',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_syn_1', subscription: 'sub_syn_1' } },
      });
      expect(
        localStripe.constructWebhookEvent(signedFail.rawBody, signedFail.signature, signedFail.secret).type,
      ).toBe('invoice.payment_failed');
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('past_due');

      const signedPaid = createSignedWebhookArgs({
        id: 'evt_syn_2',
        type: 'invoice.paid',
        data: { object: { id: 'in_syn_2', subscription: 'sub_syn_1', period_end: 1799000000 } },
      });
      localStripe.constructWebhookEvent(signedPaid.rawBody, signedPaid.signature, signedPaid.secret);
      expect((await localStripe.retrieveSubscription('sub_syn_1')).status).toBe('active');
      expect(() =>
        localStripe.constructWebhookEvent(signedPaid.rawBody, 't=123,v1=deadbeef', signedPaid.secret),
      ).toThrow(/Invalid Stripe webhook signature/);
    });
  });
});
