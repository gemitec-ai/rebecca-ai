import crypto from 'node:crypto';
import request from 'supertest';
import Stripe from 'stripe';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';
import {
  computeTrialGrantRetainUntilIso,
  LOUNGE_TRIAL_GRANT_RETENTION_YEARS,
} from '../../src/features/billing/domain/loungeCatalog.constants';
import {
  parseAndValidateEuWithdrawalRequest,
  parseAndValidatePortalRequest,
  parseAndValidateVerifyCheckoutRequest,
  parseOrdersQueryParams,
} from '../../src/features/billing/validators/loungeBilling.validator';
import { computeActiveTrialGrantHash } from '../../src/utils/trialGrantHmac';
import {
  createSignedStripeWebhookArgs,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';
import { setupBillingAppHarness } from '../helpers/loungeAppHarness.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-bff-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
      }),
    }),
  }),
}));

async function signUp(
  app: ReturnType<typeof setupBillingAppHarness>['app'],
  idToken: string,
  country: string,
  language: 'ja' | 'en' = 'ja',
  timezone = 'Asia/Tokyo',
) {
  await request(app)
    .post('/api/v1/lounge/auth/signup')
    .set('x-client-country', country)
    .send({ idToken, language, timezone, disclaimerConsent: createValidLoungeConsent(1) });
}

async function setupUserAWithSubscription() {
  const harness = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
  await signUp(harness.app, 'uid_a', 'JP');
  const ck = await request(harness.app)
    .post('/api/v1/lounge/billing/checkout')
    .set('Authorization', 'Bearer uid_a')
    .send({
      productId: 'STANDARD_MONTHLY',
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
  const sid = new URL(ck.body.checkoutUrl).searchParams.get('session_id')!;
  await request(harness.app)
    .post('/api/v1/lounge/billing/checkout/verify')
    .set('Authorization', 'Bearer uid_a')
    .send({ sessionId: sid });
  const curSub = (await harness.cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
  return { ...harness, curSub };
}

describe('Private Lounge Billing Contracts, Validation & Stripe Guards', () => {
  describe('validator boundaries and LocalTestStripeGatewayAdapter', () => {
    it.each([
      { fn: () => parseAndValidateVerifyCheckoutRequest(null), pattern: /JSON object/ },
      { fn: () => parseAndValidatePortalRequest(null), pattern: /JSON object/ },
      { fn: () => parseAndValidateEuWithdrawalRequest(null), pattern: /JSON object/ },
      {
        fn: () => parseAndValidateEuWithdrawalRequest({ targetType: 'SUBSCRIPTION', targetId: '  ' }),
        pattern: /non-empty/,
      },
      {
        fn: () =>
          parseAndValidateEuWithdrawalRequest({
            targetType: 'SUBSCRIPTION',
            targetId: 'sub_1',
            confirmedWithdrawal: false,
          }),
        pattern: /confirmedWithdrawal/,
      },
      { fn: () => parseOrdersQueryParams({ limit: ['1'] }), pattern: /positive integer/ },
      { fn: () => parseOrdersQueryParams({ limit: 1.5 }), pattern: /positive integer/ },
      { fn: () => parseOrdersQueryParams({ startingAfter: '  ' }), pattern: /Charge ID/ },
    ])('rejects invalid input matching $pattern', ({ fn, pattern }) => {
      expect(fn).toThrow(pattern);
    });

    it('defaults orders query limit to 20 when omitted', () => {
      expect(parseOrdersQueryParams({})).toEqual({ limit: 20 });
    });

    it('recreates deleted customers, fails on missing lookups/forced refund failure, and formats portal URL', async () => {
      const gw = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const { customerId } = await gw.ensureCustomer({ uid: 'u_gw', xHandle: '@gw', countryCode: 'JP' });
      await gw.cancelAndDeleteCustomer(customerId);
      const { customerId: recreatedId } = await gw.ensureCustomer({
        existingCustomerId: customerId,
        uid: 'u_gw',
        xHandle: '@gw',
        countryCode: 'JP',
      });
      expect(recreatedId).not.toBe(customerId);

      await expect(gw.retrieveCheckoutSession('cs_missing')).rejects.toThrow(/not found/);
      await expect(gw.retrieveSubscription('sub_missing')).rejects.toThrow(/not found/);
      await expect(gw.retrieveCharge('ch_missing')).rejects.toThrow(/not found/);

      gw.forceFailures.refund = true;
      await expect(
        gw.createFullRefund({ paymentIntentId: 'pi_x', idempotencyKey: 'k_x' }),
      ).rejects.toThrow(/Forced synthetic refund failure/);
      gw.forceFailures.refund = false;

      expect(
        await gw.createPortalSession({
          customerId: recreatedId,
          returnUrl: 'http://localhost:4300/?a=1',
          flow: 'default',
        }),
      ).toEqual({ url: 'http://localhost:4300/?a=1&portal_flow=default' });
    });

    it('validates test-sig-<hex> webhook signatures and rejects bad JSON/secrets', () => {
      const gw = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const payload = Buffer.from(
        JSON.stringify({ id: 'evt_test_sig', type: 'invoice.paid', data: { object: {} } }),
        'utf8',
      );
      const sig = crypto.createHmac('sha256', 'whsec_test').update(payload).digest('hex');
      const badJson = Buffer.from('{broken', 'utf8');
      const badJsonSig = crypto.createHmac('sha256', 'whsec_test').update(badJson).digest('hex');

      expect(gw.constructWebhookEvent(payload, `test-sig-${sig}`, 'whsec_test').id).toBe(
        'evt_test_sig',
      );
      expect(() => gw.constructWebhookEvent(payload, 'whsec_test', 'whsec_test')).toThrow(
        /Invalid Stripe webhook signature/,
      );
      expect(() =>
        gw.constructWebhookEvent(badJson, `test-sig-${badJsonSig}`, 'whsec_test'),
      ).toThrow(/Malformed Stripe webhook JSON/);
    });
  });

  describe('StripeSdkGatewayAdapter fail-fast schema guards', () => {
    const notFoundErr = Object.assign(new Error('No such resource'), {
      statusCode: 404,
      code: 'resource_missing',
    });

    it('propagates 500 Stripe errors and tolerates 404 only where deletion is idempotent', async () => {
      const adapter = new StripeSdkGatewayAdapter('sk_test_str', {
        customers: {
          retrieve: jest.fn().mockRejectedValueOnce({ statusCode: 500 }).mockRejectedValueOnce(notFoundErr),
          create: jest.fn().mockResolvedValueOnce({ id: 'cus_recreated' }),
          del: jest.fn().mockRejectedValueOnce({ statusCode: 500 }).mockRejectedValueOnce(notFoundErr),
        },
        subscriptions: {
          cancel: jest.fn().mockRejectedValueOnce({ statusCode: 500 }),
          list: jest.fn().mockReturnValue((async function* () {})()),
        },
        checkout: { sessions: { list: jest.fn().mockReturnValue((async function* () {})()) } },
        subscriptionSchedules: { list: jest.fn().mockReturnValue((async function* () {})()) },
        invoices: { list: jest.fn().mockReturnValue((async function* () {})()) },
        charges: {
          list: jest.fn().mockResolvedValueOnce({ data: [], has_more: false }),
          retrieve: jest.fn().mockRejectedValueOnce(notFoundErr),
        },
      } as unknown as Stripe);

      await expect(
        adapter.ensureCustomer({ existingCustomerId: 'cus_err', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).rejects.toMatchObject({ statusCode: 500 });
      await expect(
        adapter.ensureCustomer({ existingCustomerId: 'cus_missing', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).resolves.toEqual({ customerId: 'cus_recreated' });
      await expect(adapter.cancelSubscriptionImmediately('sub_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(adapter.cancelAndDeleteCustomer('cus_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(adapter.cancelAndDeleteCustomer('cus_missing')).resolves.toBeUndefined();
      await expect(adapter.retrieveCharge('ch_missing')).rejects.toMatchObject({ statusCode: 404 });
      expect(await adapter.listCharges({ customerId: 'cus_str', limit: 5, startingAfter: 'ch_0' })).toEqual({
        charges: [],
        hasMore: false,
      });
    });

    it('rejects unsupported currencies, modes, and non-positive period timestamps', async () => {
      const adapter = new StripeSdkGatewayAdapter('sk_test_str', {
        checkout: {
          sessions: {
            retrieve: jest
              .fn()
              .mockResolvedValueOnce({
                id: 'cs_bad_cur', url: null, customer: 'c', mode: 'payment', payment_status: 'paid', created: 1700000000, currency: null, metadata: {},
              })
              .mockResolvedValueOnce({
                id: 'cs_bad_mode', url: null, customer: 'c', mode: 'setup', payment_status: 'paid', created: 1700000000, currency: 'usd', metadata: {},
              }),
          },
        },
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_bad_cur', customer: 'c', status: 'active', cancel_at_period_end: false, currency: 'eur', items: { data: [{ current_period_end: 1798000000 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_zero_ts', customer: 'c', status: 'active', cancel_at_period_end: false, currency: 'usd', items: { data: [{ current_period_end: 0 }] },
            }),
        },
      } as unknown as Stripe);

      await expect(adapter.retrieveCheckoutSession('cs_bad_cur')).rejects.toThrow(/Unsupported or missing Stripe currency/);
      await expect(adapter.retrieveCheckoutSession('cs_bad_mode')).rejects.toThrow(/Unsupported Stripe Checkout Session mode/);
      await expect(adapter.retrieveSubscription('sub_bad_cur')).rejects.toThrow(/Unsupported or missing Stripe currency/);
      await expect(adapter.retrieveSubscription('sub_zero_ts')).rejects.toThrow(/missing valid positive timestamp/);
    });

    it('normalizes string IDs across sessions, subscriptions, and invoicePayments lookups', async () => {
      const adapter = new StripeSdkGatewayAdapter('sk_test_str', {
        checkout: {
          sessions: {
            retrieve: jest.fn().mockResolvedValueOnce({
              id: 'cs_str', url: null, customer: 'cus_str', mode: 'subscription', payment_status: 'no_payment_required', payment_intent: 'pi_str', subscription: 'sub_str', created: 1700000000, currency: 'usd', amount_total: null, metadata: null,
            }),
          },
        },
        subscriptions: {
          retrieve: jest.fn().mockResolvedValueOnce({
            id: 'sub_str', customer: 'cus_str', status: 'incomplete_expired', cancel_at_period_end: false, latest_invoice: 'in_str', schedule: 'sched_str', currency: 'usd', items: { data: [{ current_period_end: 1798000000 }] },
          }),
        },
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({
              data: [{ invoice: { id: 'in_str_parent', period_end: 1798000000, parent: { subscription_details: { subscription: 'sub_parent_str' } } } }],
            })
            .mockResolvedValueOnce({
              data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_resolved_1' } }],
            }),
        },
      } as unknown as Stripe);

      expect(await adapter.retrieveCheckoutSession('cs_str')).toMatchObject({
        customerId: 'cus_str',
        paymentStatus: 'no_payment_required',
        currency: 'USD',
      });
      expect(await adapter.retrieveSubscription('sub_str')).toMatchObject({
        status: 'incomplete_expired',
        latestInvoiceId: 'in_str',
        currency: 'USD',
      });
      expect(await adapter.resolveInvoiceByPaymentIntent('pi_str')).toMatchObject({
        id: 'in_str_parent',
        subscriptionId: 'sub_parent_str',
      });
      expect(await adapter.resolvePaymentIntentByInvoice('in_sub_pi')).toBe('pi_resolved_1');
    });
  });

  describe('BFF billing edge cases, withdrawal invariants, and Coming Soon mode', () => {
    it('returns 401 for missing users and 404/empty states prior to Stripe customer creation', async () => {
      const { app } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });

      expect((await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_a')).status).toBe(401);
      expect((await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status).toBe(401);
      expect((await request(app).get('/api/v1/lounge/billing/subscription').set('Authorization', 'Bearer uid_a')).status).toBe(401);

      await signUp(app, 'uid_a', 'JP');
      expect((await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status).toBe(404);
      expect((await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_a')).body).toEqual({
        orders: [],
        nextCursor: null,
        hasMore: false,
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_a')
            .send({ targetType: 'SUBSCRIPTION', targetId: 'sub_1', confirmedWithdrawal: true })
        ).status,
      ).toBe(403);
    });

    it.each([
      '/api/v1/lounge/billing/orders?limit=0',
      '/api/v1/lounge/billing/orders/invalid_charge/receipt',
    ])('rejects invalid billing orders route parameter %s with 400', async (routePath) => {
      const { app } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');

      expect((await request(app).get(routePath).set('Authorization', 'Bearer uid_a')).status).toBe(400);
    });

    it('falls back to existing ACTIVE subscription when portalReturn sync fails transiently', async () => {
      const { app, stripeGateway } = await setupUserAWithSubscription();
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockRejectedValueOnce(new Error('transient'));

      const res = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(res.status).toBe(200);
      expect(res.body.subscription.status).toBe('ACTIVE');
    });

    it('downgrades subscription to CANCELED when current invoice is refunded', async () => {
      const { app, cols, stripeGateway, curSub } = await setupUserAWithSubscription();
      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: curSub.lastProcessedInvoiceId!,
        subscriptionId: curSub.stripeSubscriptionId!,
      });
      const refund = createSignedStripeWebhookArgs({
        id: 'evt_cur_sub_refund',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_cur',
            customer: curSub.stripeCustomerId,
            payment_intent: 'pi_cur',
            amount_captured: 1500,
            amount_refunded: 1500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', refund.signature)
        .set('Content-Type', 'application/json')
        .send(refund.rawText);

      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');
    });

    it('projects order statuses and blocks non-Stripe receipt URLs with 404', async () => {
      const { app, stripeGateway, curSub } = await setupUserAWithSubscription();
      jest.spyOn(stripeGateway, 'listCharges').mockResolvedValueOnce({
        charges: [
          { id: 'ch_s1', customerId: curSub.stripeCustomerId, status: 'succeeded', amount: 500, amountRefunded: 200, refunded: false, disputed: false, currency: 'JPY', createdIso: '2026-11-24T00:00:00.000Z', receiptUrl: 'https://evil.example.com/phish', metadata: { productId: 'CHARGE_TICKET_100' } },
          { id: 'ch_s2', customerId: curSub.stripeCustomerId, status: 'failed', amount: 500, amountRefunded: 0, refunded: false, disputed: false, currency: 'JPY', createdIso: '2026-11-24T00:00:00.000Z', metadata: {} },
          { id: 'ch_s3', customerId: curSub.stripeCustomerId, status: 'pending', amount: 500, amountRefunded: 0, refunded: false, disputed: false, currency: 'JPY', createdIso: '2026-11-24T00:00:00.000Z', metadata: {} },
        ],
        hasMore: false,
      });
      const orders = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');
      expect(orders.body.orders.map((o: { status: string }) => o.status)).toEqual([
        'PARTIAL_REFUNDED',
        'FAILED',
        'PENDING',
      ]);
      expect(orders.body.orders[0].receiptAvailable).toBe(false);

      jest.spyOn(stripeGateway, 'retrieveCharge').mockResolvedValueOnce({
        id: 'ch_s1', customerId: curSub.stripeCustomerId, status: 'succeeded', amount: 500, amountRefunded: 0, refunded: false, disputed: false, currency: 'JPY', createdIso: '2026-11-24T00:00:00.000Z', receiptUrl: 'https://evil.example.com/phish', metadata: {},
      });
      expect(
        (await request(app).get('/api/v1/lounge/billing/orders/ch_s1/receipt').set('Authorization', 'Bearer uid_a')).status,
      ).toBe(404);
    });

    it.each([
      { query: 'portalReturn=0', expected: 200 },
      { query: 'portalReturn=false', expected: 200 },
      { query: 'portalReturn=invalid', expected: 400 },
    ])('validates subscription query %s -> $expected', async ({ query, expected }) => {
      const { app } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'DE', 'en', 'Europe/Berlin');
      expect(
        (await request(app).get(`/api/v1/lounge/billing/subscription?${query}`).set('Authorization', 'Bearer uid_b')).status,
      ).toBe(expected);
    });

    it('returns verified=false when verifying an unpaid Checkout Session', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'DE', 'en', 'Europe/Berlin');
      const subB = (await cols.loungeSubscriptions.doc('uid_user_b').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_b').set({ ...subB, stripeCustomerId: 'cus_any' });
      jest.spyOn(stripeGateway, 'retrieveCheckoutSession').mockResolvedValueOnce({
        id: 'cs_unpaid_1',
        url: 'https://checkout.stripe.com/cs_unpaid_1',
        customerId: 'cus_any',
        mode: 'payment',
        paymentStatus: 'unpaid',
        paymentIntentCreatedIso: '2026-11-24T00:00:00.000Z',
        currency: 'USD',
        metadata: { uid: 'uid_user_b', productId: 'CHARGE_TICKET_100' },
      });

      const res = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: 'cs_unpaid_1' });
      expect(res.body.verified).toBe(false);
    });

    it('ignores malformed invoice webhooks and records unlinked lifecycle/dispute events idempotently', async () => {
      const { app, cols } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      const postEvt = async (payload: Record<string, unknown>) => {
        const signed = createSignedStripeWebhookArgs(payload);
        return request(app)
          .post('/api/v1/lounge/webhooks/stripe')
          .set('stripe-signature', signed.signature)
          .set('Content-Type', 'application/json')
          .send(signed.rawText);
      };

      expect((await postEvt({ id: 'evt_bad_inv', type: 'invoice.paid', data: { object: { id: '' } } })).body.ignored).toBe(true);
      expect((await postEvt({ id: 'evt_fail_missing', type: 'invoice.payment_failed', data: { object: { id: 'in_only' } } })).body.ignored).toBe(true);

      await postEvt({
        id: 'evt_unlinked_sub_upd',
        type: 'customer.subscription.updated',
        data: { object: { id: 'sub_never_seen', customer: 'cus_never_seen', status: 'active' } },
      });
      await postEvt({
        id: 'evt_unlinked_dispute',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_unlinked', payment_intent: 'pi_unlinked' } },
      });

      expect((await cols.loungeProcessedEvents.doc('evt_unlinked_sub_upd').get()).exists).toBe(true);
      expect((await cols.loungeProcessedEvents.doc('evt_unlinked_dispute').get()).exists).toBe(true);
    });

    it('does not block trial eligibility after the 3-year retainUntil TTL expires', async () => {
      const { app, cols, config } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'DE', 'en', 'Europe/Berlin');
      expect(LOUNGE_TRIAL_GRANT_RETENTION_YEARS).toBe(3);
      expect(computeTrialGrantRetainUntilIso(new Date('2024-02-29T12:00:00.000Z'))).toBe(
        '2027-02-28T12:00:00.000Z',
      );
      const grantHash = computeActiveTrialGrantHash('x_999002', config.trialHmacKeyring);
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        retainUntil: '2023-01-01T00:00:00.000Z',
      });

      expect(
        (await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_b')).body.trialEligible,
      ).toBe(true);
    });

    it('rejects missing EU withdrawal targets, missing PaymentIntent (500), expired 14d window (409), and DISPUTE_BLOCKED trial (403)', async () => {
      const { app, cols, config } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'DE', 'en', 'Europe/Berlin');

      expect((await request(app).post('/api/v1/lounge/billing/eu-withdrawal').set('Authorization', 'Bearer uid_b').send({ targetType: 'CREDIT_LOT', targetId: 'lot_missing', confirmedWithdrawal: true })).status).toBe(404);
      expect((await request(app).post('/api/v1/lounge/billing/eu-withdrawal').set('Authorization', 'Bearer uid_b').send({ targetType: 'SUBSCRIPTION', targetId: 'sub_missing', confirmedWithdrawal: true })).status).toBe(404);

      await cols.loungeCreditLots.doc('lot_no_pi').set({
        id: 'lot_no_pi', uid: 'uid_user_b', productId: 'CHARGE_TICKET_100', isPaid: true, initialTurns: 100, remainingTurns: 100, currency: 'USD', unitAmount: 350, status: 'ACTIVE', purchasedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect((await request(app).post('/api/v1/lounge/billing/eu-withdrawal').set('Authorization', 'Bearer uid_b').send({ targetType: 'CREDIT_LOT', targetId: 'lot_no_pi', confirmedWithdrawal: true })).status).toBe(500);

      await cols.loungeCreditLots.doc('lot_old_eu').set({
        id: 'lot_old_eu', uid: 'uid_user_b', productId: 'CHARGE_TICKET_100', isPaid: true, initialTurns: 100, remainingTurns: 100, currency: 'USD', unitAmount: 350, status: 'ACTIVE', purchasedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect((await request(app).post('/api/v1/lounge/billing/eu-withdrawal').set('Authorization', 'Bearer uid_b').send({ targetType: 'CREDIT_LOT', targetId: 'lot_old_eu', confirmedWithdrawal: true })).status).toBe(409);

      const grantHash = computeActiveTrialGrantHash('x_999002', config.trialHmacKeyring);
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        retainUntil: '2029-12-31T00:00:00.000Z',
      });
      const blocked = await request(app).post('/api/v1/lounge/billing/checkout').set('Authorization', 'Bearer uid_b').send({
        productId: 'TRIAL_TICKET_50',
        acceptedPurchaseDisclosure: true,
        acceptedAutoRenewalOptIn: true,
        confirmedAdultOrParentalConsent: true,
      });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('DISPUTE_BLOCKED');
    });

    it('projects ineligible catalog reasons, SUSPENDED catalog ACCOUNT_SUSPENDED, and DISPUTED/REFUNDED orders', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'DE', 'en', 'Europe/Berlin');
      const subB = (await cols.loungeSubscriptions.doc('uid_user_b').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_b').set({
        ...subB, trialTicketUsed: true, status: 'ACTIVE', tier: 'STANDARD', stripeCustomerId: 'cus_b_branch',
      });

      const cat = await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_b');
      expect(cat.body.products.find((p: { productId: string }) => p.productId === 'TRIAL_TICKET_50').ineligibleReason).toBe('TRIAL_ALREADY_USED');
      expect(cat.body.products.find((p: { productId: string }) => p.productId === 'STANDARD_MONTHLY').ineligibleReason).toBe('SUBSCRIPTION_ALREADY_ACTIVE');

      jest.spyOn(stripeGateway, 'listCharges').mockResolvedValueOnce({
        charges: [
          { id: 'ch_disp', customerId: 'cus_b_branch', status: 'succeeded', amount: 350, amountRefunded: 0, refunded: false, disputed: true, currency: 'USD', createdIso: '2026-11-24T00:00:00.000Z', metadata: { productId: 'CHARGE_TICKET_100' } },
          { id: 'ch_ref', customerId: 'cus_b_branch', status: 'succeeded', amount: 350, amountRefunded: 350, refunded: true, disputed: false, currency: 'USD', createdIso: '2026-11-24T00:00:00.000Z', metadata: { productId: 'WELCOME_BONUS_20' } },
        ],
        hasMore: false,
      });
      const orders = await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_b');
      expect(orders.body.orders.map((o: { status: string }) => o.status)).toEqual(['DISPUTED', 'REFUNDED']);
      expect(orders.body.orders[1].productId).toBe('UNKNOWN');

      const uB = (await cols.loungeUsers.doc('uid_user_b').get()).data()!;
      await cols.loungeUsers.doc('uid_user_b').set({ ...uB, status: 'SUSPENDED' });
      const suspendedCat = await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_b');
      expect(suspendedCat.status).toBe(200);
      expect(
        suspendedCat.body.products.every(
          (p: { eligible: boolean; ineligibleReason?: string }) =>
            p.eligible === false && p.ineligibleReason === 'ACCOUNT_SUSPENDED',
        ),
      ).toBe(true);
    });

    it('exposes billingEnabled=false and returns 409 COMING_SOON on checkout without Stripe credentials', async () => {
      const { firestore, deps } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(createLoungeApp(deps), 'uid_b', 'DE', 'en', 'Europe/Berlin');
      const freeConfig = loadLoungeRuntimeConfig({
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'proj-coming-soon',
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec-coming-soon',
        LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
        LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
        FIREBASE_WEB_API_KEY: 'web-key',
        FIREBASE_WEB_APP_ID: 'web-app',
        LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
        GEMINI_API_KEY: 'gem-key',
        LOUNGE_X_OAUTH2_CLIENT_ID: 'cs-x-oauth2-cid',
        LOUNGE_X_OAUTH2_CLIENT_SECRET: 'cs-x-oauth2-csecret',
        LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-rebecca-lounge-attachments',
        IMAGE_BUCKET_NAME: 'demo-rebecca-bot-images',
      });
      const freeApp = createLoungeApp(
        createProductionLoungeDependencies({}, { config: freeConfig, firestore, authVerifier: deps.authVerifier }),
      );

      expect((await request(freeApp).get('/api/v1/lounge/config')).body.billingEnabled).toBe(false);
      const res = await request(freeApp)
        .post('/api/v1/lounge/billing/checkout')
        .set('x-client-country', 'DE')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('COMING_SOON');
    });
  });
});
