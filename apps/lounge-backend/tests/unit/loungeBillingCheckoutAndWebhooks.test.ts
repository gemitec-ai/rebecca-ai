import request from 'supertest';
import type { LoungeTrialGrantDoc } from '@rebecca/types';
import { maskCheckoutSessionId } from '../../src/features/billing/usecases/loungeBilling.usecase';
import {
  parseAndValidateCreateCheckoutRequest,
  parseAndValidateEuWithdrawalRequest,
  parseAndValidatePortalRequest,
  parseAndValidateVerifyCheckoutRequest,
  parseOrdersQueryParams,
} from '../../src/features/billing/validators/loungeBilling.validator';
import { computeTrialHmacDigest } from '../../src/utils/trialGrantHmac';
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
  language: 'ja' | 'en' | 'de' = 'ja',
  timezone = 'Asia/Tokyo',
) {
  return request(app)
    .post('/api/v1/lounge/auth/signup')
    .set('x-client-country', country)
    .send({ idToken, language, timezone, disclaimerConsent: createValidLoungeConsent(1) });
}

async function buyAndVerify(
  app: ReturnType<typeof setupBillingAppHarness>['app'],
  token: string,
  productId: 'TRIAL_TICKET_50' | 'CHARGE_TICKET_100' | 'STANDARD_MONTHLY',
  extra: Record<string, unknown> = {},
) {
  const ck = await request(app)
    .post('/api/v1/lounge/billing/checkout')
    .set('Authorization', `Bearer ${token}`)
    .send({
      productId,
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
      ...extra,
    });
  const sessionId = new URL(ck.body.checkoutUrl).searchParams.get('session_id')!;
  const verify = await request(app)
    .post('/api/v1/lounge/billing/checkout/verify')
    .set('Authorization', `Bearer ${token}`)
    .send({ sessionId });
  return { ck, sessionId, verify };
}

describe('Private Lounge Billing Checkout, Webhooks & Withdrawal', () => {
  describe('validator helpers and session ID masking', () => {
    it('masks Checkout Session IDs and parses valid orders query params', () => {
      expect(maskCheckoutSessionId('cs_123')).toBe('***');
      expect(maskCheckoutSessionId('cs_test_1234567890')).toBe('cs_tes...7890');
      expect(parseOrdersQueryParams({ limit: '50', startingAfter: 'ch_abc123' })).toEqual({
        limit: 30,
        startingAfter: 'ch_abc123',
      });
    });

    it.each([
      { fn: () => parseAndValidateCreateCheckoutRequest(null), pattern: /JSON object/ },
      { fn: () => parseAndValidateCreateCheckoutRequest({ productId: 'NOPE' }), pattern: /productId/ },
      {
        fn: () =>
          parseAndValidateCreateCheckoutRequest({
            productId: 'CHARGE_TICKET_100',
            acceptedPurchaseDisclosure: false,
            acceptedAutoRenewalOptIn: true,
            confirmedAdultOrParentalConsent: true,
          }),
        pattern: /statutory/,
      },
      {
        fn: () =>
          parseAndValidateCreateCheckoutRequest({
            productId: 'CHARGE_TICKET_100',
            acceptedPurchaseDisclosure: true,
            acceptedAutoRenewalOptIn: true,
            confirmedAdultOrParentalConsent: true,
            euDigitalWaiverAccepted: 'yes',
          }),
        pattern: /boolean/,
      },
      { fn: () => parseAndValidateVerifyCheckoutRequest({ sessionId: 'bad' }), pattern: /Checkout Session/ },
      { fn: () => parseAndValidatePortalRequest({ flow: 'bad' }), pattern: /flow/ },
      { fn: () => parseAndValidateEuWithdrawalRequest({ targetType: 'BAD' }), pattern: /SUBSCRIPTION/ },
      { fn: () => parseOrdersQueryParams({ limit: 0 }), pattern: /positive integer/ },
      { fn: () => parseOrdersQueryParams({ startingAfter: 'bad' }), pattern: /Charge ID/ },
    ])('rejects invalid billing payload matching $pattern', ({ fn, pattern }) => {
      expect(fn).toThrow(pattern);
    });
  });

  describe('catalog, checkout, trial race protection, and receipts', () => {
    it('locks currency to JPY on signup and enforces Phase 1 EEA geo-blocking on signup, catalog, and checkout', async () => {
      const { app } = setupBillingAppHarness();
      const regA = await signUp(app, 'uid_a', 'JP');
      expect(regA.status).toBe(201);
      expect(regA.body.user.preferredCurrency).toBe('JPY');

      const catA = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'US');
      expect(catA.body).toMatchObject({ currency: 'JPY', trialEligible: true });

      const blockedSignup = await signUp(app, 'uid_b', 'DE', 'de', 'Europe/Berlin');
      expect(blockedSignup.status).toBe(403);
      expect(blockedSignup.body.code).toBe('GEO_BLOCKED');

      await signUp(app, 'uid_b', 'US', 'en', 'America/New_York');
      const eeaCat = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE');
      expect(
        eeaCat.body.products.every(
          (p: { ineligibleReason?: string }) => p.ineligibleReason === 'GEO_BLOCKED',
        ),
      ).toBe(true);

      const eeaCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(eeaCheckout.status).toBe(403);
      expect(eeaCheckout.body.code).toBe('GEO_BLOCKED');
    });

    it('grants trial turns once and blocks cross-user verify (403) and duplicate trial (409)', async () => {
      const { app } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await signUp(app, 'uid_b', 'US', 'en', 'America/New_York');

      const { sessionId, verify } = await buyAndVerify(app, 'uid_a', 'TRIAL_TICKET_50');
      expect(verify.status).toBe(200);
      expect(verify.body.subscription).toMatchObject({
        purchasedRemainingTurns: 70,
        trialTicketUsed: true,
      });

      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/checkout/verify')
            .set('Authorization', 'Bearer uid_b')
            .send({ sessionId })
        ).status,
      ).toBe(403);

      const dup = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('TRIAL_ALREADY_USED');
    });

    it('serves Stripe receipt URLs to the owning customer and returns 404 to another user', async () => {
      const { app } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await signUp(app, 'uid_b', 'US', 'en', 'America/New_York');
      await buyAndVerify(app, 'uid_a', 'TRIAL_TICKET_50');

      const orders = await request(app)
        .get('/api/v1/lounge/billing/orders?limit=1')
        .set('Authorization', 'Bearer uid_a');
      const chargeId = orders.body.orders[0].chargeId;
      const receipt = await request(app)
        .get(`/api/v1/lounge/billing/orders/${chargeId}/receipt`)
        .set('Authorization', 'Bearer uid_a');
      expect(receipt.body.receiptUrl).toMatch(/^https:\/\/pay\.stripe\.com\/receipts\//);
      expect(
        (
          await request(app)
            .get(`/api/v1/lounge/billing/orders/${chargeId}/receipt`)
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(404);
    });

    it('rejects checkout and resume when disclaimerVersion is outdated', async () => {
      const { app, cols } = setupBillingAppHarness({ LOUNGE_DISCLAIMER_VERSION: '2' });
      await cols.loungeUsers.doc('uid_user_a').set({
        uid: 'uid_user_a',
        xUserId: 'x_999001',
        xHandle: '@user_a',
        displayName: 'User A',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        onboardingCompleted: true,
        countryCode: 'JP',
        isEeaResident: false,
        preferredCurrency: 'JPY',
        disclaimerConsent: createValidLoungeConsent(1),
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
        lastLoginAt: '2026-11-24T00:00:00.000Z',
      });
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        uid: 'uid_user_a',
        tier: 'STANDARD',
        status: 'CANCELING',
        billingCurrency: 'JPY',
        stripeSubscriptionId: 'sub_stale_1',
        cancelAtPeriodEnd: true,
        dailyTurnQuota: 50,
        dailyRemainingTurns: 50,
        todaysConsumedDailyTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 100,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-24T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-25T00:00:00.000Z',
        currentPeriodEnd: '2026-12-24T00:00:00.000Z',
        trialTicketUsed: true,
        updatedAt: '2026-11-24T00:00:00.000Z',
      });

      const checkoutRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const resumeRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');

      expect(checkoutRes.status).toBe(403);
      expect(checkoutRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');
      expect(resumeRes.status).toBe(403);
      expect(resumeRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');
    });

    it('auto-refunds concurrent trial race detected across rotated HMAC key versions and ignores webhook replay', async () => {
      const { app, cols, stripeGateway, config } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await buyAndVerify(app, 'uid_a', 'TRIAL_TICKET_50');

      const oldV1Hash = computeTrialHmacDigest('x_999001', config.trialHmacKeyring.keys.get(1)!);
      const legacyGrant: LoungeTrialGrantDoc = {
        xUserIdHash: oldV1Hash,
        keyVersion: 1,
        riskStatus: 'OK',
        trialTicketGrantedAt: '2026-10-01T00:00:00.000Z',
        retainUntil: '2029-10-01T00:00:00.000Z',
      };
      await cols.loungeTrialGrants.doc(oldV1Hash).set(legacyGrant);

      const sub = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const raceSession = await stripeGateway.createCheckoutSession({
        customerId: sub.stripeCustomerId!,
        uid: 'uid_user_a',
        productId: 'TRIAL_TICKET_50',
        mode: 'payment',
        priceId: config.stripePriceIds.JPY.TRIAL_TICKET_50!,
        currency: 'JPY',
        successUrl: 'http://localhost:4300/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'http://localhost:4300/?checkout=cancel',
        allowPromotionCodes: false,
        enableInvoiceCreation: false,
        submitMessage: 'Trial',
        metadata: { uid: 'uid_user_a', productId: 'TRIAL_TICKET_50' },
      });
      await cols.loungeSubscriptions.doc('uid_user_a').set({ ...sub, trialTicketUsed: false });
      const refundSpy = jest.spyOn(stripeGateway, 'createFullRefund');

      const signedRace = createSignedStripeWebhookArgs({
        id: 'evt_trial_race_1',
        type: 'checkout.session.completed',
        data: { object: { id: raceSession.id } },
      });
      const first = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);
      const replay = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);

      expect(first.status).toBe(200);
      expect(refundSpy).toHaveBeenCalledTimes(1);
      expect(replay.body.ignored).toBe(true);
    });
  });

  describe('Stripe webhook lifecycle, refunds, disputes, and withdrawal', () => {
    it('rejects missing (400) and invalid (401) webhook signatures and ignores unknown events', async () => {
      const { app } = setupBillingAppHarness();
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('Content-Type', 'application/json')
            .send('{}')
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/webhooks/stripe')
            .set('stripe-signature', 't=123,v1=bad000')
            .set('Content-Type', 'application/json')
            .send('{"id":"evt_x"}')
        ).status,
      ).toBe(401);

      const unknown = createSignedStripeWebhookArgs({
        id: 'evt_unknown',
        type: 'customer.created',
        data: { object: { id: 'cus_x' } },
      });
      const res = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unknown.signature)
        .set('Content-Type', 'application/json')
        .send(unknown.rawText);
      expect(res.body.ignored).toBe(true);
    });

    it('rejects duplicate active subscription checkout (409) and generates cancellation portal URL', async () => {
      const { app } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      const { verify } = await buyAndVerify(app, 'uid_a', 'STANDARD_MONTHLY');
      expect(verify.body.subscription).toMatchObject({ tier: 'STANDARD', dailyTurnQuota: 50 });

      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/checkout')
            .set('Authorization', 'Bearer uid_a')
            .send({
              productId: 'STANDARD_MONTHLY',
              acceptedPurchaseDisclosure: true,
              acceptedAutoRenewalOptIn: true,
              confirmedAdultOrParentalConsent: true,
            })
        ).status,
      ).toBe(409);

      const portal = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portal.body.portalUrl).toContain('portal_flow=subscription_cancel');
    });

    it('renews invoice.paid and ignores refund of an older invoice', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await buyAndVerify(app, 'uid_a', 'STANDARD_MONTHLY');

      const stored = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const subId = stored.stripeSubscriptionId!;
      const sendEvt = async (payload: Record<string, unknown>) => {
        const signed = createSignedStripeWebhookArgs(payload);
        return request(app)
          .post('/api/v1/lounge/webhooks/stripe')
          .set('stripe-signature', signed.signature)
          .set('Content-Type', 'application/json')
          .send(signed.rawText);
      };

      await sendEvt({
        id: 'evt_inv_paid_m2',
        type: 'invoice.paid',
        data: { object: { id: 'in_month_2', subscription: subId, period_end: Math.floor((Date.now() + 60 * 86400_000) / 1000) } },
      });
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.lastProcessedInvoiceId).toBe('in_month_2');

      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: 'in_month_1_old',
        subscriptionId: subId,
      });
      await sendEvt({
        id: 'evt_refund_old_m1',
        type: 'charge.refunded',
        data: { object: { id: 'ch_old', customer: stored.stripeCustomerId, payment_intent: 'pi_old', amount_captured: 1500, amount_refunded: 1500 } },
      });
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('ACTIVE');
    });

    it('transitions subscription lifecycle webhooks through CANCELING, PAST_DUE, CANCELED, and portalReturn sync', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await buyAndVerify(app, 'uid_a', 'STANDARD_MONTHLY');

      const stored = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const subId = stored.stripeSubscriptionId!;
      const sendEvt = async (payload: Record<string, unknown>) => {
        const signed = createSignedStripeWebhookArgs(payload);
        return request(app)
          .post('/api/v1/lounge/webhooks/stripe')
          .set('stripe-signature', signed.signature)
          .set('Content-Type', 'application/json')
          .send(signed.rawText);
      };

      await sendEvt({
        id: 'evt_sub_canceling',
        type: 'customer.subscription.updated',
        data: { object: { id: subId, customer: stored.stripeCustomerId, status: 'active', cancel_at_period_end: true } },
      });
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELING');

      await sendEvt({
        id: 'evt_inv_fail',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_fail_1', subscription: subId } },
      });
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('PAST_DUE');

      await sendEvt({
        id: 'evt_sub_del',
        type: 'customer.subscription.deleted',
        data: { object: { id: subId, customer: stored.stripeCustomerId, status: 'canceled' } },
      });
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');

      await stripeGateway.cancelSubscriptionImmediately(subId);
      const portalSync = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(portalSync.body.subscription.status).toBe('CANCELED');
    });

    it('skips partial lot refund and revokes lot on full refund', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      const { sessionId } = await buyAndVerify(app, 'uid_a', 'CHARGE_TICKET_100');
      const chargeSession = await stripeGateway.retrieveCheckoutSession(sessionId);

      const partial = createSignedStripeWebhookArgs({
        id: 'evt_partial_lot',
        type: 'charge.refunded',
        data: { object: { id: 'ch_p', payment_intent: chargeSession.paymentIntentId, amount_captured: 500, amount_refunded: 100 } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', partial.signature)
        .set('Content-Type', 'application/json')
        .send(partial.rawText);
      expect((await cols.loungeCreditLots.doc(sessionId).get()).data()!.status).toBe('ACTIVE');

      const full = createSignedStripeWebhookArgs({
        id: 'evt_full_lot',
        type: 'charge.refunded',
        data: { object: { id: 'ch_f', payment_intent: chargeSession.paymentIntentId, amount_captured: 500, amount_refunded: 500 } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', full.signature)
        .set('Content-Type', 'application/json')
        .send(full.rawText);
      expect((await cols.loungeCreditLots.doc(sessionId).get()).data()!.status).toBe('REVOKED');
    });

    it('keeps withdrawal fail-closed when Stripe deletion fails and prevents duplicate welcome bonus on rejoin', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      await signUp(app, 'uid_a', 'JP');
      await buyAndVerify(app, 'uid_a', 'CHARGE_TICKET_100');

      stripeGateway.forceFailures.cancelAndDeleteCustomer = true;
      const failWithdraw = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer uid_a')
        .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });
      expect(failWithdraw.status).toBe(502);
      expect(failWithdraw.body.code).toBe('STRIPE_CANCELLATION_FAILED');

      stripeGateway.forceFailures.cancelAndDeleteCustomer = false;
      expect(
        (
          await request(app)
            .delete('/api/v1/lounge/account')
            .set('Authorization', 'Bearer uid_a')
            .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true })
        ).status,
      ).toBe(204);

      await signUp(app, 'uid_a', 'JP');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.purchasedRemainingTurns).toBe(0);
    });

    it('rolls back credit lot revocation when Stripe refund fails during Phase 2 EEA withdrawal', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'FR', 'en', 'Europe/Paris');
      const { sessionId: lotSid } = await buyAndVerify(app, 'uid_b', 'CHARGE_TICKET_100', {
        euDigitalWaiverAccepted: false,
      });

      jest.spyOn(stripeGateway, 'createFullRefund').mockRejectedValueOnce(new Error('refund outage'));
      expect(
        (
          await request(app)
            .post('/api/v1/lounge/billing/eu-withdrawal')
            .set('Authorization', 'Bearer uid_b')
            .send({ targetType: 'CREDIT_LOT', targetId: lotSid, confirmedWithdrawal: true })
        ).status,
      ).toBe(500);
      expect((await cols.loungeCreditLots.doc(lotSid).get()).data()!.status).toBe('ACTIVE');
    });

    it('withdraws an EEA credit lot with statutory confirmationChannel and revokes its turns', async () => {
      const { app, cols } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'FR', 'en', 'Europe/Paris');
      const { sessionId: lotSid } = await buyAndVerify(app, 'uid_b', 'CHARGE_TICKET_100', {
        euDigitalWaiverAccepted: false,
      });

      const lotOk = await request(app)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({ targetType: 'CREDIT_LOT', targetId: lotSid, confirmedWithdrawal: true });
      expect(lotOk.status).toBe(200);
      expect(lotOk.body).toMatchObject({
        revokedTurns: 100,
        confirmationChannel: 'STRIPE_RECEIPT_AND_IN_APP',
      });
      expect((await cols.loungeCreditLots.doc(lotSid).get()).data()!.status).toBe('REVOKED');
    });

    it('withdraws an EEA subscription immediately with statutory confirmationChannel', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'FR', 'en', 'Europe/Paris');
      await buyAndVerify(app, 'uid_b', 'STANDARD_MONTHLY');
      const subId = (await cols.loungeSubscriptions.doc('uid_user_b').get()).data()!.stripeSubscriptionId!;
      const cancelSpy = jest.spyOn(stripeGateway, 'cancelSubscriptionImmediately');

      const subOk = await request(app)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({ targetType: 'SUBSCRIPTION', targetId: 'ACTIVE_SUBSCRIPTION', confirmedWithdrawal: true });
      expect(subOk.status).toBe(200);
      expect(cancelSpy).toHaveBeenCalledWith(subId);
      expect(subOk.body.confirmationChannel).toBe('STRIPE_RECEIPT_AND_IN_APP');
      expect(subOk.body.subscription).toMatchObject({ tier: 'FREE', status: 'CANCELED' });
    });

    it('suspends account on charge.dispute.created webhook', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness({ LOUNGE_PHASE2_EEA_ENABLED: 'true' });
      await signUp(app, 'uid_b', 'FR', 'en', 'Europe/Paris');
      const { sessionId } = await buyAndVerify(app, 'uid_b', 'CHARGE_TICKET_100');
      const session = await stripeGateway.retrieveCheckoutSession(sessionId);

      const dispute = createSignedStripeWebhookArgs({
        id: 'evt_dispute_b',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_1', payment_intent: session.paymentIntentId } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', dispute.signature)
        .set('Content-Type', 'application/json')
        .send(dispute.rawText);

      expect((await cols.loungeUsers.doc('uid_user_b').get()).data()!.status).toBe('SUSPENDED');
    });

    it('issues 60-day credit lots and 60-day Stripe Checkout submitMessage', async () => {
      const { app, cols, stripeGateway } = setupBillingAppHarness();
      const createSessionSpy = jest.spyOn(stripeGateway, 'createCheckoutSession');
      await signUp(app, 'uid_a', 'JP');

      const welcomeLot = (await cols.loungeCreditLots.doc('welcome_uid_user_a').get()).data()!;
      const welcomeDeltaDays = Math.round(
        (Date.parse(welcomeLot.expiresAt) - Date.parse(welcomeLot.purchasedAt)) /
          (24 * 60 * 60 * 1000),
      );
      expect(welcomeDeltaDays).toBe(60);

      const { sessionId } = await buyAndVerify(app, 'uid_a', 'TRIAL_TICKET_50');
      expect(createSessionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          locale: 'ja',
          submitMessage:
            '都度購入です。決済確定日から60日間有効で、自動更新はありません。法令に基づく場合を除き返金はできません。',
        }),
      );

      const paidLot = (await cols.loungeCreditLots.doc(sessionId).get()).data()!;
      const paidDeltaDays = Math.round(
        (Date.parse(paidLot.expiresAt) - Date.parse(paidLot.purchasedAt)) /
          (24 * 60 * 60 * 1000),
      );
      expect(paidDeltaDays).toBe(60);

      const catRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      expect(catRes.body.newPurchasesPaused).toBe(false);
      expect(
        catRes.body.products.find((p: { productId: string }) => p.productId === 'TRIAL_TICKET_50')
          .validityDays,
      ).toBe(60);
    });

    it('pauses new checkouts while preserving catalog precedence, verify, portal, history, receipts, and webhooks', async () => {
      const activeHarness = setupBillingAppHarness();
      await signUp(activeHarness.app, 'uid_a', 'JP');
      const { sessionId: completedSessionId } = await buyAndVerify(
        activeHarness.app,
        'uid_a',
        'TRIAL_TICKET_50',
      );
      const pendingCheckout = await request(activeHarness.app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const pendingSessionId = new URL(pendingCheckout.body.checkoutUrl).searchParams.get(
        'session_id',
      )!;
      const ordersBeforePause = await request(activeHarness.app)
        .get('/api/v1/lounge/billing/orders?limit=1')
        .set('Authorization', 'Bearer uid_a');
      const existingChargeId = ordersBeforePause.body.orders[0].chargeId as string;

      const pausedHarness = setupBillingAppHarness({
        LOUNGE_NEW_PURCHASES_PAUSED: 'true',
      });
      await signUp(pausedHarness.app, 'uid_a', 'JP');
      const priorUser = (await activeHarness.cols.loungeUsers.doc('uid_user_a').get()).data()!;
      const priorSub = (
        await activeHarness.cols.loungeSubscriptions.doc('uid_user_a').get()
      ).data()!;
      const priorLot = (
        await activeHarness.cols.loungeCreditLots.doc(completedSessionId).get()
      ).data()!;
      await pausedHarness.cols.loungeUsers.doc('uid_user_a').set(priorUser);
      await pausedHarness.cols.loungeSubscriptions.doc('uid_user_a').set(priorSub);
      await pausedHarness.cols.loungeCreditLots.doc(completedSessionId).set(priorLot);

      // Delegate individual Stripe read/list calls below to activeHarness.stripeGateway to reuse pre-pause sessions/charges.
      const ensureCustomerSpy = jest.spyOn(pausedHarness.stripeGateway, 'ensureCustomer');
      const createCheckoutSpy = jest.spyOn(pausedHarness.stripeGateway, 'createCheckoutSession');

      const configRes = await request(pausedHarness.app).get('/api/v1/lounge/config');
      expect(configRes.status).toBe(200);
      expect(configRes.body.newPurchasesPaused).toBe(true);

      const catRes = await request(pausedHarness.app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      expect(catRes.status).toBe(200);
      expect(catRes.body.newPurchasesPaused).toBe(true);
      expect(catRes.body.trialEligible).toBe(false);
      const byId = new Map<string, { eligible: boolean; ineligibleReason?: string }>(
        catRes.body.products.map(
          (p: { productId: string; eligible: boolean; ineligibleReason?: string }) => [
            p.productId,
            p,
          ],
        ),
      );
      expect(byId.get('TRIAL_TICKET_50')).toMatchObject({
        eligible: false,
        ineligibleReason: 'TRIAL_ALREADY_USED',
      });
      expect(byId.get('CHARGE_TICKET_100')).toMatchObject({
        eligible: false,
        ineligibleReason: 'NEW_PURCHASES_PAUSED',
      });
      expect(byId.get('STANDARD_MONTHLY')).toMatchObject({
        eligible: false,
        ineligibleReason: 'NEW_PURCHASES_PAUSED',
      });

      // Precedence: GEO_BLOCKED overrides NEW_PURCHASES_PAUSED
      const geoCatRes = await request(pausedHarness.app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'DE');
      expect(
        geoCatRes.body.products.every(
          (p: { ineligibleReason?: string }) => p.ineligibleReason === 'GEO_BLOCKED',
        ),
      ).toBe(true);

      // New checkout rejected before calling Stripe
      const blockedCheckout = await request(pausedHarness.app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(blockedCheckout.status).toBe(409);
      expect(blockedCheckout.body.code).toBe('NEW_PURCHASES_PAUSED');
      expect(ensureCustomerSpy).not.toHaveBeenCalled();
      expect(createCheckoutSpy).not.toHaveBeenCalled();

      // Existing read/manage endpoints remain operational while paused
      const subDetailRes = await request(pausedHarness.app)
        .get('/api/v1/lounge/billing/subscription')
        .set('Authorization', 'Bearer uid_a');
      expect(subDetailRes.status).toBe(200);
      expect(subDetailRes.body.subscription.purchasedRemainingTurns).toBe(70);

      const portalRes = await request(pausedHarness.app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'default' });
      expect(portalRes.status).toBe(200);
      expect(portalRes.body.portalUrl).toBeTruthy();

      // Existing Stripe orders, receipts, and in-flight verify work when sharing Stripe state
      const retrieveSpy = jest
        .spyOn(pausedHarness.stripeGateway, 'retrieveCheckoutSession')
        .mockImplementation((id) => activeHarness.stripeGateway.retrieveCheckoutSession(id));
      const listChargesSpy = jest
        .spyOn(pausedHarness.stripeGateway, 'listCharges')
        .mockImplementation((q) => activeHarness.stripeGateway.listCharges(q));
      const retrieveChargeSpy = jest
        .spyOn(pausedHarness.stripeGateway, 'retrieveCharge')
        .mockImplementation((id) => activeHarness.stripeGateway.retrieveCharge(id));

      const verifyRes = await request(pausedHarness.app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: pendingSessionId });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.verified).toBe(true);

      const ordersRes = await request(pausedHarness.app)
        .get('/api/v1/lounge/billing/orders?limit=5')
        .set('Authorization', 'Bearer uid_a');
      expect(ordersRes.status).toBe(200);
      expect(ordersRes.body.orders.length).toBeGreaterThanOrEqual(1);

      const receiptRes = await request(pausedHarness.app)
        .get(`/api/v1/lounge/billing/orders/${existingChargeId}/receipt`)
        .set('Authorization', 'Bearer uid_a');
      expect(receiptRes.status).toBe(200);

      // Precedence: COMING_SOON and SUBSCRIPTION_ALREADY_ACTIVE override NEW_PURCHASES_PAUSED
      const unconfiguredPaused = setupBillingAppHarness({
        LOUNGE_NEW_PURCHASES_PAUSED: 'true',
        STRIPE_PRICE_CHARGE_JPY: 'DISABLED',
      });
      await signUp(unconfiguredPaused.app, 'uid_a', 'JP');
      const unconfSub = (
        await unconfiguredPaused.cols.loungeSubscriptions.doc('uid_user_a').get()
      ).data()!;
      await unconfiguredPaused.cols.loungeSubscriptions.doc('uid_user_a').set({
        ...unconfSub,
        status: 'ACTIVE',
      });
      const precCatRes = await request(unconfiguredPaused.app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      const precById = new Map<string, { ineligibleReason?: string }>(
        precCatRes.body.products.map((p: { productId: string; ineligibleReason?: string }) => [
          p.productId,
          p,
        ]),
      );
      expect(precById.get('CHARGE_TICKET_100')?.ineligibleReason).toBe('COMING_SOON');
      expect(precById.get('STANDARD_MONTHLY')?.ineligibleReason).toBe(
        'SUBSCRIPTION_ALREADY_ACTIVE',
      );
      expect(precById.get('TRIAL_TICKET_50')?.ineligibleReason).toBe('NEW_PURCHASES_PAUSED');

      // Webhooks remain operational while paused (replayable Stripe event accepted)
      const webhookEvent = createSignedStripeWebhookArgs({
        id: 'evt_paused_webhook_ok',
        type: 'checkout.session.completed',
        data: { object: { id: pendingSessionId } },
      });
      const webhookRes = await request(pausedHarness.app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', webhookEvent.signature)
        .set('Content-Type', 'application/json')
        .send(webhookEvent.rawText);
      expect(webhookRes.status).toBe(200);
      expect(webhookRes.body.received).toBe(true);

      retrieveSpy.mockRestore();
      listChargesSpy.mockRestore();
      retrieveChargeSpy.mockRestore();
    });
  });
});
