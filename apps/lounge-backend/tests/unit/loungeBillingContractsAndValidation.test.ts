import crypto from 'node:crypto';
import request from 'supertest';
import Stripe from 'stripe';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import { DisabledLoungeStripeGatewayAdapter } from '../../src/features/billing/adapters/disabledLoungeStripeGateway.adapter';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';
import { computeTrialGrantRetainUntilIso, LOUNGE_TRIAL_GRANT_RETENTION_YEARS } from '../../src/features/billing/domain/loungeCatalog.constants';
import {
  parseAndValidateEuWithdrawalRequest,
  parseAndValidatePortalRequest,
  parseAndValidateVerifyCheckoutRequest,
  parseOrdersQueryParams,
} from '../../src/features/billing/validators/loungeBilling.validator';

import { computeActiveTrialGrantHash } from '../../src/utils/trialGrantHmac';
import { createSignedStripeWebhookArgs, createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';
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

const validConsent = createValidLoungeConsent;
const createSignedWebhookArgs = createSignedStripeWebhookArgs;

describe('Private Lounge Billing Contracts, Validation & Stripe Guards', () => {
    it('covers validation bounds, portal/orders/receipt errors, current-cycle subscription refund clawback, and LocalTestStripeGateway branches', async () => {
      // Input validation boundary checks
      expect(() => parseAndValidateVerifyCheckoutRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidatePortalRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateEuWithdrawalRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateEuWithdrawalRequest({ targetType: 'SUBSCRIPTION', targetId: '  ' })).toThrow(
        /non-empty/,
      );
      expect(() =>
        parseAndValidateEuWithdrawalRequest({
          targetType: 'SUBSCRIPTION',
          targetId: 'sub_1',
          confirmedWithdrawal: false,
        }),
      ).toThrow(/confirmedWithdrawal/);
      expect(() => parseOrdersQueryParams({ limit: ['1'] })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ limit: 1.5 })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ startingAfter: '  ' })).toThrow(/Charge ID/);
      expect(parseOrdersQueryParams({})).toEqual({ limit: 20 });

      // LocalTestStripeGatewayAdapter error & cursor paths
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

      // Full billing edge cases: missing profile (401), suspended user (403), portal 404, portalReturn catch, current-cycle refund clawback
      const { app, cols, stripeGateway } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });

      // Missing profile hits 401 across billing endpoints
      expect((await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_a')).status).toBe(401);
      expect(
        (await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/v1/lounge/billing/subscription').set('Authorization', 'Bearer uid_a')).status,
      ).toBe(401);

      // Register User A & test orders/receipt/portal pre-customer states
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      expect(
        (await request(app).post('/api/v1/lounge/billing/portal').set('Authorization', 'Bearer uid_a').send({ flow: 'default' })).status,
      ).toBe(404);
      expect((await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_a')).body).toEqual({
        orders: [],
        nextCursor: null,
        hasMore: false,
      });
      // Non-EEA EU withdrawal rejected 403
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_a')
            .send({ targetType: 'SUBSCRIPTION', targetId: 'sub_1', confirmedWithdrawal: true })
        ).status,
      ).toBe(403);

      // Subscribe, verify portalReturn graceful fallback when retrieveSubscription throws, then refund current invoice
      const subCk = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCk.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      jest.spyOn(stripeGateway, 'retrieveSubscription').mockRejectedValueOnce(new Error('transient stripe outage'));
      const portalFallbackRes = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(portalFallbackRes.status).toBe(200);
      expect(portalFallbackRes.body.subscription.status).toBe('ACTIVE');

      const curSub = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      // Current invoice refund triggers cancelSubscriptionImmediately + downgradeSubscriptionOnRefundTx
      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: curSub.lastProcessedInvoiceId!,
        subscriptionId: curSub.stripeSubscriptionId!,
      });
      const curRefundEvt = createSignedWebhookArgs({
        id: 'evt_cur_sub_refund',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_cur_ref',
            customer: curSub.stripeCustomerId,
            payment_intent: 'pi_cur_ref',
            amount_captured: 1500,
            amount_refunded: 1500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', curRefundEvt.signature)
        .set('Content-Type', 'application/json')
        .send(curRefundEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');

      // Diverse charge status projection on GET /billing/orders & unsafe receipt URL rejection
      jest.spyOn(stripeGateway, 'listCharges').mockResolvedValueOnce({
        charges: [
          {
            id: 'ch_s1',
            customerId: curSub.stripeCustomerId,
            status: 'succeeded',
            amount: 500,
            amountRefunded: 200,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            receiptUrl: 'https://evil.example.com/phish',
            metadata: { productId: 'CHARGE_TICKET_100' },
          },
          {
            id: 'ch_s2',
            customerId: curSub.stripeCustomerId,
            status: 'failed',
            amount: 500,
            amountRefunded: 0,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            metadata: {},
          },
          {
            id: 'ch_s3',
            customerId: curSub.stripeCustomerId,
            status: 'pending',
            amount: 500,
            amountRefunded: 0,
            refunded: false,
            disputed: false,
            currency: 'JPY',
            createdIso: '2026-11-24T00:00:00.000Z',
            metadata: {},
          },
        ],
        hasMore: false,
      });
      const mixedOrdersRes = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');
      expect(mixedOrdersRes.body.orders.map((o: { status: string }) => o.status)).toEqual([
        'PARTIAL_REFUNDED',
        'FAILED',
        'PENDING',
      ]);
      expect(mixedOrdersRes.body.orders[0].receiptAvailable).toBe(false);

      jest.spyOn(stripeGateway, 'retrieveCharge').mockResolvedValueOnce({
        id: 'ch_s1',
        customerId: curSub.stripeCustomerId,
        status: 'succeeded',
        amount: 500,
        amountRefunded: 0,
        refunded: false,
        disputed: false,
        currency: 'JPY',
        createdIso: '2026-11-24T00:00:00.000Z',
        receiptUrl: 'https://evil.example.com/phish',
        metadata: {},
      });
      expect(
        (await request(app).get('/api/v1/lounge/billing/orders/ch_s1/receipt').set('Authorization', 'Bearer uid_a')).status,
      ).toBe(404);

      // Unlinked webhook customer/payment_intent edge cases + unpaid session verify + EU missing lot 404
      jest.spyOn(stripeGateway, 'retrieveCheckoutSession').mockResolvedValueOnce({
        id: 'cs_unpaid_1',
        url: 'https://checkout.stripe.com/cs_unpaid_1',
        customerId: curSub.stripeCustomerId!,
        mode: 'payment',
        paymentStatus: 'unpaid',
        paymentIntentCreatedIso: '2026-11-24T00:00:00.000Z',
        currency: 'JPY',
        metadata: { uid: 'uid_user_a', productId: 'CHARGE_TICKET_100' },
      });
      const unpaidVerifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: 'cs_unpaid_1' });
      expect(unpaidVerifyRes.status).toBe(200);
      expect(unpaidVerifyRes.body.verified).toBe(false);

      const unlinkedSubEvt = createSignedWebhookArgs({
        id: 'evt_unlinked_sub_upd',
        type: 'customer.subscription.updated',
        data: { object: { id: 'sub_never_seen', customer: 'cus_never_seen', status: 'active' } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unlinkedSubEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unlinkedSubEvt.rawText);

      const unlinkedDisputeEvt = createSignedWebhookArgs({
        id: 'evt_unlinked_dispute',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_unlinked', payment_intent: 'pi_unlinked' } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unlinkedDisputeEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unlinkedDisputeEvt.rawText);

      const badInvEvt = createSignedWebhookArgs({
        id: 'evt_bad_inv',
        type: 'invoice.paid',
        data: { object: { id: '' } },
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('stripe-signature', badInvEvt.signature)
            .set('Content-Type', 'application/json')
            .send(badInvEvt.rawText)
        ).body.ignored,
      ).toBe(true);

      // Register User B as EEA resident to check missing EU lot 404 & mismatched sub 404 + suspended 403
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          xOAuthCode: 'x_oauth_b2',
          language: 'en',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_missing', confirmedWithdrawal: true })
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'SUBSCRIPTION', targetId: 'sub_missing', confirmedWithdrawal: true })
        ).status,
      ).toBe(404);

      const uA = (await cols.loungeUsers.doc('uid_user_a').get()).data()!;
      await cols.loungeUsers.doc('uid_user_a').set({ ...uA, status: 'SUSPENDED' });
      expect((await request(app).get('/api/v1/lounge/billing/catalog').set('Authorization', 'Bearer uid_a')).status).toBe(403);
    });

    it('enforces fail-fast Stripe schema guards, timing-safe test-sig, expired retainUntil grants, portalReturn bounds, and withdrawal contracts', async () => {
      const notFoundErr = Object.assign(new Error('No such customer'), {
        statusCode: 404,
        code: 'resource_missing',
      });
      const mockStripeStr = {
        customers: {
          retrieve: jest
            .fn()
            .mockRejectedValueOnce({ statusCode: 500, message: 'stripe down' })
            .mockRejectedValueOnce(notFoundErr),
          create: jest.fn().mockResolvedValueOnce({ id: 'cus_recreated' }),
          del: jest
            .fn()
            .mockRejectedValueOnce({ statusCode: 500, message: 'del fail' })
            .mockRejectedValueOnce(notFoundErr),
        },
        checkout: {
          sessions: {
            create: jest.fn(),
            retrieve: jest
              .fn()
              .mockResolvedValueOnce({
                id: 'cs_str',
                url: null,
                customer: 'cus_str',
                mode: 'subscription',
                payment_status: 'no_payment_required',
                payment_intent: 'pi_str',
                subscription: 'sub_str',
                created: 1700000000,
                currency: 'usd',
                amount_total: null,
                metadata: null,
              })
              .mockResolvedValueOnce({
                id: 'cs_bad_cur',
                url: null,
                customer: 'cus_str',
                mode: 'payment',
                payment_status: 'paid',
                created: 1700000000,
                currency: null,
                metadata: {},
              })
              .mockResolvedValueOnce({
                id: 'cs_bad_mode',
                url: null,
                customer: 'cus_str',
                mode: 'setup',
                payment_status: 'paid',
                created: 1700000000,
                currency: 'usd',
                metadata: {},
              }),
            list: jest.fn().mockReturnValue((async function* () {})()),
          },
        },
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_str',
              customer: 'cus_str',
              status: 'incomplete_expired',
              cancel_at_period_end: false,
              latest_invoice: 'in_str',
              schedule: 'sched_str',
              currency: 'usd',
              items: { data: [{ current_period_end: 1798000000 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_bad_cur',
              customer: 'cus_str',
              status: 'active',
              cancel_at_period_end: false,
              currency: 'eur',
              items: { data: [{ current_period_end: 1798000000 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_zero_ts',
              customer: 'cus_str',
              status: 'active',
              cancel_at_period_end: false,
              currency: 'usd',
              items: { data: [{ current_period_end: 0 }] },
            })
            .mockRejectedValueOnce(notFoundErr),
          list: jest.fn().mockReturnValue((async function* () {})()),
          cancel: jest.fn().mockRejectedValueOnce({ statusCode: 500, message: 'cancel fail' }),
        },
        subscriptionSchedules: { list: jest.fn().mockReturnValue((async function* () {})()) },
        invoices: {
          list: jest.fn().mockReturnValue((async function* () {})()),
        },
        charges: {
          list: jest.fn().mockResolvedValueOnce({ data: [], has_more: false }),
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'ch_ok',
              customer: 'cus_str',
              status: 'pending',
              amount: 500,
              amount_refunded: 0,
              refunded: false,
              disputed: false,
              currency: 'jpy',
              created: 1700000000,
              receipt_url: 'https://pay.stripe.com/receipts/ch_ok',
              metadata: {},
            })
            .mockRejectedValueOnce(notFoundErr),
        },
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({
              data: [
                {
                  invoice: {
                    id: 'in_str_parent',
                    period_end: 1798000000,
                    parent: { subscription_details: { subscription: 'sub_parent_str' } },
                  },
                },
              ],
            })
            .mockResolvedValueOnce({
              data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_resolved_1' } }],
            }),
        },
        refunds: { create: jest.fn() },
        webhooks: {
          constructEvent: jest
            .fn()
            .mockReturnValueOnce({ id: 'evt_sdk_1', type: 'invoice.paid', data: { object: { id: 'in_1' } } })
            .mockImplementationOnce(() => {
              throw new Error('Bad signature');
            }),
        },
      };
      const strAdapter = new StripeSdkGatewayAdapter('sk_test_str', mockStripeStr as unknown as Stripe);
      await expect(
        strAdapter.ensureCustomer({ existingCustomerId: 'cus_err', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).rejects.toMatchObject({ statusCode: 500 });
      await expect(
        strAdapter.ensureCustomer({ existingCustomerId: 'cus_missing', uid: 'u', xHandle: '@u', countryCode: 'JP' }),
      ).resolves.toEqual({ customerId: 'cus_recreated' });
      await expect(strAdapter.cancelSubscriptionImmediately('sub_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(strAdapter.cancelAndDeleteCustomer('cus_err')).rejects.toMatchObject({ statusCode: 500 });
      await expect(strAdapter.cancelAndDeleteCustomer('cus_missing')).resolves.toBeUndefined();
      expect(await strAdapter.listCharges({ customerId: 'cus_str', limit: 5, startingAfter: 'ch_0' })).toEqual({
        charges: [],
        hasMore: false,
      });
      expect((await strAdapter.retrieveCharge('ch_ok')).status).toBe('pending');
      await expect(strAdapter.retrieveCharge('ch_missing')).rejects.toMatchObject({ statusCode: 404 });
      expect(
        strAdapter.constructWebhookEvent(Buffer.from('{}'), 't=1,v1=sig', 'whsec_test').id,
      ).toBe('evt_sdk_1');
      expect(() => strAdapter.constructWebhookEvent(Buffer.from('{}'), 'bad', 'whsec_test')).toThrow(
        /Invalid Stripe webhook signature/,
      );
      const strSession = await strAdapter.retrieveCheckoutSession('cs_str');
      expect(strSession.customerId).toBe('cus_str');
      expect(strSession.paymentStatus).toBe('no_payment_required');
      expect(strSession.currency).toBe('USD');
      await expect(strAdapter.retrieveCheckoutSession('cs_bad_cur')).rejects.toThrow(
        /Unsupported or missing Stripe currency/,
      );
      await expect(strAdapter.retrieveCheckoutSession('cs_bad_mode')).rejects.toThrow(/Unsupported Stripe Checkout Session mode/);
      const strSub = await strAdapter.retrieveSubscription('sub_str');
      expect(strSub.status).toBe('incomplete_expired');
      expect(strSub.latestInvoiceId).toBe('in_str');
      expect(strSub.currency).toBe('USD');
      await expect(strAdapter.retrieveSubscription('sub_bad_cur')).rejects.toThrow(
        /Unsupported or missing Stripe currency/,
      );
      await expect(strAdapter.retrieveSubscription('sub_zero_ts')).rejects.toThrow(
        /missing valid positive timestamp/,
      );
      await expect(strAdapter.retrieveSubscription('sub_missing')).rejects.toMatchObject({ statusCode: 404 });
      expect(await strAdapter.resolveInvoiceByPaymentIntent('pi_str')).toMatchObject({
        id: 'in_str_parent',
        subscriptionId: 'sub_parent_str',
      });
      expect(await strAdapter.resolvePaymentIntentByInvoice('in_sub_pi')).toBe('pi_resolved_1');

      // LocalTestStripeGatewayAdapter test-sig-<hex> & malformed JSON validation
      const localStripeSig = new LocalTestStripeGatewayAdapter('http://localhost:4300');
      const evtPayload = Buffer.from(JSON.stringify({ id: 'evt_test_sig', type: 'invoice.paid', data: { object: {} } }), 'utf8');
      const expectedHex = crypto
        .createHmac('sha256', 'whsec_test')
        .update(evtPayload)
        .digest('hex');
      expect(
        localStripeSig.constructWebhookEvent(evtPayload, `test-sig-${expectedHex}`, 'whsec_test').id,
      ).toBe('evt_test_sig');
      expect(() =>
        localStripeSig.constructWebhookEvent(evtPayload, 'whsec_test', 'whsec_test'),
      ).toThrow(/Invalid Stripe webhook signature/);
      expect(() =>
        localStripeSig.constructWebhookEvent(Buffer.from('{broken', 'utf8'), `test-sig-${crypto.createHmac('sha256', 'whsec_test').update('{broken').digest('hex')}`, 'whsec_test'),
      ).toThrow(/Malformed Stripe webhook JSON/);

      const { app, cols, stripeGateway, config, firestore, deps } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          language: 'en',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });

      // Query validation for portalReturn ('0', '1', 'true', 'false', vs invalid)
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=0')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=false')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/billing/subscription?portalReturn=invalid')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);

      // Expired 3-year trial grant (retainUntil <= now) does NOT block trial checkout eligibility
      expect(LOUNGE_TRIAL_GRANT_RETENTION_YEARS).toBe(3);
      expect(computeTrialGrantRetainUntilIso(new Date('2024-02-29T12:00:00.000Z'))).toBe(
        '2027-02-28T12:00:00.000Z',
      );
      const grantHash = computeActiveTrialGrantHash('x_999002', config.trialHmacKeyring);
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        trialTicketGrantedAt: '2020-01-01T00:00:00.000Z',
        retainUntil: '2023-01-01T00:00:00.000Z',
      });
      const catExpiredGrant = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b');
      expect(catExpiredGrant.body.trialEligible).toBe(true);

      // Unconsumed paid CREDIT_LOT lacking stripePaymentIntentId throws fail-fast invariant 500 error
      await cols.loungeCreditLots.doc('lot_no_pi').set({
        id: 'lot_no_pi',
        uid: 'uid_user_b',
        productId: 'CHARGE_TICKET_100',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 100,
        currency: 'USD',
        unitAmount: 350,
        status: 'ACTIVE',
        purchasedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_no_pi', confirmedWithdrawal: true })
        ).status,
      ).toBe(500);

      // Expired 14d credit lot throws 409 on EU withdrawal
      await cols.loungeCreditLots.doc('lot_old_eu').set({
        id: 'lot_old_eu',
        uid: 'uid_user_b',
        productId: 'CHARGE_TICKET_100',
        isPaid: true,
        initialTurns: 100,
        remainingTurns: 100,
        currency: 'USD',
        unitAmount: 350,
        status: 'ACTIVE',
        purchasedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: 'lot_old_eu', confirmedWithdrawal: true })
        ).status,
      ).toBe(409);

      // Dispute blocked trial checkout returns 403 DISPUTE_BLOCKED (overwrite expired grant)
      await cols.loungeTrialGrants.doc(grantHash.hash).set({
        xUserIdHash: grantHash.hash,
        keyVersion: grantHash.keyVersion,
        riskStatus: 'DISPUTE_BLOCKED',
        retainUntil: '2029-12-31T00:00:00.000Z',
      });
      const blockedTrial = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(blockedTrial.status).toBe(403);
      expect(blockedTrial.body.code).toBe('DISPUTE_BLOCKED');

      // Catalog shows TRIAL_ALREADY_USED + SUBSCRIPTION_ALREADY_ACTIVE, listOrders handles empty charges + DISPUTED/REFUNDED/COMPLETED
      const subB = (await cols.loungeSubscriptions.doc('uid_user_b').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_b').set({
        ...subB,
        trialTicketUsed: true,
        status: 'ACTIVE',
        tier: 'STANDARD',
        stripeCustomerId: 'cus_b_branch',
      });
      const catActive = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b');
      expect(catActive.body.products.find((p: { productId: string }) => p.productId === 'TRIAL_TICKET_50').ineligibleReason).toBe(
        'TRIAL_ALREADY_USED',
      );
      expect(catActive.body.products.find((p: { productId: string }) => p.productId === 'STANDARD_MONTHLY').ineligibleReason).toBe(
        'SUBSCRIPTION_ALREADY_ACTIVE',
      );

      jest
        .spyOn(stripeGateway, 'listCharges')
        .mockResolvedValueOnce({ charges: [], hasMore: false })
        .mockResolvedValueOnce({
          charges: [
            {
              id: 'ch_disp',
              customerId: 'cus_b_branch',
              status: 'succeeded',
              amount: 350,
              amountRefunded: 0,
              refunded: false,
              disputed: true,
              currency: 'USD',
              createdIso: '2026-11-24T00:00:00.000Z',
              metadata: { productId: 'CHARGE_TICKET_100' },
            },
            {
              id: 'ch_ref',
              customerId: 'cus_b_branch',
              status: 'succeeded',
              amount: 350,
              amountRefunded: 350,
              refunded: true,
              disputed: false,
              currency: 'USD',
              createdIso: '2026-11-24T00:00:00.000Z',
              metadata: { productId: 'WELCOME_BONUS_20' },
            },
          ],
          hasMore: false,
        });
      expect(
        (await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_b')).body.orders,
      ).toEqual([]);
      const dispRefOrders = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_b');
      expect(dispRefOrders.body.orders.map((o: { status: string }) => o.status)).toEqual(['DISPUTED', 'REFUNDED']);
      expect(dispRefOrders.body.orders[1].productId).toBe('UNKNOWN');

      // Nested parent.subscription_details.subscription webhook + missing subId ignored
      const nestedFailMissing = createSignedWebhookArgs({
        id: 'evt_fail_missing',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_only' } },
      });
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('stripe-signature', nestedFailMissing.signature)
            .set('Content-Type', 'application/json')
            .send(nestedFailMissing.rawText)
        ).body.ignored,
      ).toBe(true);

      // Unconfigured / Coming Soon Stripe product & Free-only DisabledLoungeStripeGatewayAdapter
      const freeOnlyEnv = loadLoungeRuntimeConfig({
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
      const freeOnlyDeps = createProductionLoungeDependencies({}, {
        config: freeOnlyEnv,
        firestore,
        authVerifier: deps.authVerifier,
      });
      const freeOnlyApp = createLoungeApp(freeOnlyDeps);
      const freeCfgRes = await request(freeOnlyApp).get('/api/v1/lounge/config');
      expect(freeCfgRes.body.billingEnabled).toBe(false);

      const comingSoonCat = await request(freeOnlyApp)
        .get('/api/v1/lounge/billing/catalog')
        .set('x-client-country', 'DE')
        .set('Authorization', 'Bearer uid_b');
      expect(comingSoonCat.status).toBe(200);
      expect(
        comingSoonCat.body.products.every(
          (p: { available: boolean; eligible: boolean; ineligibleReason?: string }) =>
            p.available === false && p.eligible === false && p.ineligibleReason === 'COMING_SOON',
        ),
      ).toBe(true);

      const comingSoonCheckout = await request(freeOnlyApp)
        .post('/api/v1/lounge/billing/checkout')
        .set('x-client-country', 'DE')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(comingSoonCheckout.status).toBe(409);
      expect(comingSoonCheckout.body.code).toBe('COMING_SOON');
    });

});
