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

const validConsent = createValidLoungeConsent;
const createSignedWebhookArgs = createSignedStripeWebhookArgs;

describe('Private Lounge Billing Checkout, Webhooks & Withdrawal', () => {
    it('validates billing input helpers thoroughly', () => {
      expect(maskCheckoutSessionId('cs_123')).toBe('***');
      expect(maskCheckoutSessionId('cs_test_1234567890')).toBe('cs_tes...7890');
      expect(() => parseAndValidateCreateCheckoutRequest(null)).toThrow(/JSON object/);
      expect(() => parseAndValidateCreateCheckoutRequest({ productId: 'NOPE' })).toThrow(/productId/);
      expect(() =>
        parseAndValidateCreateCheckoutRequest({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: false,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        }),
      ).toThrow(/statutory/);
      expect(() =>
        parseAndValidateCreateCheckoutRequest({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
          euDigitalWaiverAccepted: 'yes',
        }),
      ).toThrow(/boolean/);
      expect(() => parseAndValidateVerifyCheckoutRequest({ sessionId: 'bad' })).toThrow(/Checkout Session/);
      expect(() => parseAndValidatePortalRequest({ flow: 'bad' })).toThrow(/flow/);
      expect(() => parseAndValidateEuWithdrawalRequest({ targetType: 'BAD' })).toThrow(/SUBSCRIPTION/);
      expect(() => parseOrdersQueryParams({ limit: 0 })).toThrow(/positive integer/);
      expect(() => parseOrdersQueryParams({ startingAfter: 'bad' })).toThrow(/Charge ID/);
      expect(parseOrdersQueryParams({ limit: '50', startingAfter: 'ch_abc123' })).toEqual({
        limit: 30,
        startingAfter: 'ch_abc123',
      });
    });

    it('executes catalog, checkout, verify, trial race auto-refund across rotated HMAC keys, and orders/receipt', async () => {
      const { app, cols, stripeGateway, config } = setupBillingAppHarness();

      // Register User A via real route + LoungeAuthRepository
      const regRes = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      expect(regRes.status).toBe(201);
      expect(regRes.body.user.preferredCurrency).toBe('JPY');

      // Catalog shows JPY and Trial eligible
      const catRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'US'); // locked to JPY once created/JP
      expect(catRes.status).toBe(200);
      expect(catRes.body.currency).toBe('JPY');
      expect(catRes.body.trialEligible).toBe(true);

      // Phase 1 EEA geo-block verification across signup, catalog, and checkout
      const regBlockedDe = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'DE')
        .send({
          idToken: 'uid_b',
          language: 'de',
          timezone: 'Europe/Berlin',
          disclaimerConsent: validConsent(1),
        });
      expect(regBlockedDe.status).toBe(403);
      expect(regBlockedDe.body.code).toBe('GEO_BLOCKED');

      const regB = await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'US')
        .send({
          idToken: 'uid_b',
          language: 'en',
          timezone: 'America/New_York',
          disclaimerConsent: validConsent(1),
        });
      expect(regB.status).toBe(201);

      const eeaCat = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE');
      expect(eeaCat.body.products.every((p: { ineligibleReason?: string }) => p.ineligibleReason === 'GEO_BLOCKED')).toBe(
        true,
      );
      const eeaBlockedCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .set('x-client-country', 'DE')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(eeaBlockedCheckout.status).toBe(403);
      expect(eeaBlockedCheckout.body.code).toBe('GEO_BLOCKED');

      // User A buys Trial Ticket & verifies synchronously
      const trialCheckoutRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(trialCheckoutRes.status).toBe(200);
      const trialSessionId = new URL(trialCheckoutRes.body.checkoutUrl).searchParams.get('session_id')!;

      const verifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: trialSessionId });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.verified).toBe(true);
      expect(verifyRes.body.subscription.purchasedRemainingTurns).toBe(70); // +20 welcome + 50 trial
      expect(verifyRes.body.subscription.trialTicketUsed).toBe(true);

      // Outdated disclaimerVersion is rejected fail-closed with 403 DISCLAIMER_RECONSENT_REQUIRED on checkout and resume
      const staleConsentHarness = setupBillingAppHarness({ LOUNGE_DISCLAIMER_VERSION: '2' });
      await staleConsentHarness.cols.loungeUsers.doc('uid_user_a').set({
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
        disclaimerConsent: {
          disclaimerVersion: 1,
          agreedToGeminiTrainingUsage: true,
          agreedToZeroPiiProhibition: true,
          agreedToOneWayMemoryIsolation: true,
          agreedToNonEeaEligibility: true,
          scrolledToBottomAt: '2026-11-24T00:00:00.000Z',
          consentedAt: '2026-11-24T00:00:01.000Z',
        },
        createdAt: '2026-11-24T00:00:00.000Z',
        updatedAt: '2026-11-24T00:00:00.000Z',
        lastLoginAt: '2026-11-24T00:00:00.000Z',
      });
      await staleConsentHarness.cols.loungeSubscriptions.doc('uid_user_a').set({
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
      const staleCheckoutRes = await request(staleConsentHarness.app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(staleCheckoutRes.status).toBe(403);
      expect(staleCheckoutRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');
      const staleResumeRes = await request(staleConsentHarness.app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(staleResumeRes.status).toBe(403);
      expect(staleResumeRes.body.code).toBe('DISCLAIMER_RECONSENT_REQUIRED');

      // Cross-user verification rejected (403)
      const crossVerifyRes = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: trialSessionId });
      expect(crossVerifyRes.status).toBe(403);

      // Re-buying trial rejected (409 TRIAL_ALREADY_USED)
      const dupTrialRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'TRIAL_TICKET_50',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(dupTrialRes.status).toBe(409);
      expect(dupTrialRes.body.code).toBe('TRIAL_ALREADY_USED');

      // Trial race webhook across rotated key version (v1 hash already claimed on User A while sub temporarily reset)
      const oldV1Hash = computeTrialHmacDigest('x_999001', config.trialHmacKeyring.keys.get(1)!);
      const legacyGrant: LoungeTrialGrantDoc = {
        xUserIdHash: oldV1Hash,
        keyVersion: 1,
        riskStatus: 'OK',
        trialTicketGrantedAt: '2026-10-01T00:00:00.000Z',
        retainUntil: '2029-10-01T00:00:00.000Z',
      };
      await cols.loungeTrialGrants.doc(oldV1Hash).set(legacyGrant);

      const trialPriceId = config.stripePriceIds.JPY.TRIAL_TICKET_50;
      if (!trialPriceId) {
        throw new Error('Expected JPY TRIAL_TICKET_50 price ID');
      }
      const raceSession = await stripeGateway.createCheckoutSession({
        customerId: (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.stripeCustomerId!,
        uid: 'uid_user_a',
        productId: 'TRIAL_TICKET_50',
        mode: 'payment',
        priceId: trialPriceId,
        currency: 'JPY',
        successUrl: 'http://localhost:4300/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'http://localhost:4300/?checkout=cancel',
        allowPromotionCodes: false,
        enableInvoiceCreation: false,
        submitMessage: 'Trial',
        metadata: { uid: 'uid_user_a', productId: 'TRIAL_TICKET_50' },
      });
      // Reset local trialTicketUsed to simulate concurrent checkout race right before webhook
      const subBeforeRace = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      await cols.loungeSubscriptions.doc('uid_user_a').set({ ...subBeforeRace, trialTicketUsed: false });
      const refundSpy = jest.spyOn(stripeGateway, 'createFullRefund');

      const signedRace = createSignedWebhookArgs({
        id: 'evt_trial_race_1',
        type: 'checkout.session.completed',
        data: { object: { id: raceSession.id } },
      });
      const raceWebhookRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);
      expect(raceWebhookRes.status).toBe(200);
      expect(refundSpy).toHaveBeenCalledTimes(1);

      // Replaying same webhook idempotently returns ignored: true
      const replayRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', signedRace.signature)
        .set('Content-Type', 'application/json')
        .send(signedRace.rawText);
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.ignored).toBe(true);

      // Orders history & receipt retrieval
      const ordersRes = await request(app)
        .get('/api/v1/lounge/billing/orders?limit=1')
        .set('Authorization', 'Bearer uid_a');
      expect(ordersRes.status).toBe(200);
      expect(ordersRes.body.orders).toHaveLength(1);
      expect(ordersRes.body.hasMore).toBe(true);
      expect(ordersRes.body.orders[0].receiptAvailable).toBe(true);

      const receiptRes = await request(app)
        .get(`/api/v1/lounge/billing/orders/${ordersRes.body.orders[0].chargeId}/receipt`)
        .set('Authorization', 'Bearer uid_a');
      expect(receiptRes.status).toBe(200);
      expect(receiptRes.body.receiptUrl).toMatch(/^https:\/\/pay\.stripe\.com\/receipts\//);

      // User B lacks stripeCustomerId -> receipt 404
      const noCustomerReceipt = await request(app)
        .get(`/api/v1/lounge/billing/orders/${ordersRes.body.orders[0].chargeId}/receipt`)
        .set('Authorization', 'Bearer uid_b');
      expect(noCustomerReceipt.status).toBe(404);
    });

    it('processes subscription webhooks, cross-month refund guard, disputes, and fail-closed withdrawal', async () => {
      const { app, cols, stripeGateway, config } = setupBillingAppHarness();

      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });

      // Missing signature returns 400; invalid signature returns 401
      const missingSig = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .send('{}');
      expect(missingSig.status).toBe(400);

      const badSig = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', 't=123,v1=bad000')
        .set('Content-Type', 'application/json')
        .send('{"id":"evt_x"}');
      expect(badSig.status).toBe(401);

      // Subscribe STANDARD_MONTHLY
      const subCheckoutRes = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(subCheckoutRes.status).toBe(200);
      const subSessionId = new URL(subCheckoutRes.body.checkoutUrl).searchParams.get('session_id')!;

      const verifySub = await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSessionId });
      expect(verifySub.status).toBe(200);
      expect(verifySub.body.subscription.tier).toBe('STANDARD');
      expect(verifySub.body.subscription.dailyTurnQuota).toBe(50);

      // Duplicate subscription checkout rejected
      const dupSubCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      expect(dupSubCheckout.status).toBe(409);

      // Portal session for subscription_cancel succeeds
      const portalRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portalRes.status).toBe(200);
      expect(portalRes.body.portalUrl).toContain('portal_flow=subscription_cancel');

      // Retrieve subscription snapshot & issue invoice.paid for month 2 renewal
      const storedSub = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const stripeSubId = storedSub.stripeSubscriptionId!;
      const month2PeriodEnd = Math.floor((Date.now() + 60 * 86400_000) / 1000);
      const paidEvent = createSignedWebhookArgs({
        id: 'evt_inv_paid_m2',
        type: 'invoice.paid',
        data: {
          object: {
            id: 'in_month_2',
            subscription: stripeSubId,
            period_end: month2PeriodEnd,
          },
        },
      });
      const invPaidRes = await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', paidEvent.signature)
        .set('Content-Type', 'application/json')
        .send(paidEvent.rawText);
      expect(invPaidRes.status).toBe(200);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.lastProcessedInvoiceId).toBe(
        'in_month_2',
      );

      // Month-boundary protection: refunding OLD invoice in_month_1 does NOT revoke active month 2 subscription!
      jest.spyOn(stripeGateway, 'resolveInvoiceByPaymentIntent').mockResolvedValueOnce({
        id: 'in_month_1_old',
        subscriptionId: stripeSubId,
      });
      const oldRefundEvt = createSignedWebhookArgs({
        id: 'evt_refund_old_m1',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_old',
            customer: storedSub.stripeCustomerId,
            payment_intent: 'pi_old_sub',
            amount_captured: 1500,
            amount_refunded: 1500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', oldRefundEvt.signature)
        .set('Content-Type', 'application/json')
        .send(oldRefundEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('ACTIVE');

      // customer.subscription.updated with cancel_at_period_end transitions to CANCELING
      const subCancelEndEvt = createSignedWebhookArgs({
        id: 'evt_sub_canceling',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: stripeSubId,
            customer: storedSub.stripeCustomerId,
            status: 'active',
            cancel_at_period_end: true,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', subCancelEndEvt.signature)
        .set('Content-Type', 'application/json')
        .send(subCancelEndEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELING');

      // invoice.payment_failed transitions subscription to PAST_DUE
      const invFailEvt = createSignedWebhookArgs({
        id: 'evt_inv_fail',
        type: 'invoice.payment_failed',
        data: { object: { id: 'in_fail_1', subscription: stripeSubId } },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', invFailEvt.signature)
        .set('Content-Type', 'application/json')
        .send(invFailEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('PAST_DUE');

      // customer.subscription.deleted downgrades immediately to FREE / CANCELED
      const subDeletedEvt = createSignedWebhookArgs({
        id: 'evt_sub_del',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: stripeSubId,
            customer: storedSub.stripeCustomerId,
            status: 'canceled',
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', subDeletedEvt.signature)
        .set('Content-Type', 'application/json')
        .send(subDeletedEvt.rawText);
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe('CANCELED');

      // Portal return single-shot GET /billing/subscription syncs updated Stripe status
      await stripeGateway.cancelSubscriptionImmediately(stripeSubId);
      const portalSyncRes = await request(app)
        .get('/api/v1/lounge/billing/subscription?portalReturn=1')
        .set('Authorization', 'Bearer uid_a');
      expect(portalSyncRes.status).toBe(200);
      expect(portalSyncRes.body.subscription.status).toBe('CANCELED');

      // Buy Charge Ticket, partial refund skipped, then dispute locks account & DISPUTE_BLOCKED
      const chargeCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const chargeSessionId = new URL(chargeCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: chargeSessionId });
      const chargeSession = await stripeGateway.retrieveCheckoutSession(chargeSessionId);

      // Partial refund skipped, then full refund revokes lot cleanly
      const partialLotRefund = createSignedWebhookArgs({
        id: 'evt_partial_lot',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_p',
            payment_intent: chargeSession.paymentIntentId,
            amount_captured: 500,
            amount_refunded: 100,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', partialLotRefund.signature)
        .set('Content-Type', 'application/json')
        .send(partialLotRefund.rawText);
      expect((await cols.loungeCreditLots.doc(chargeSessionId).get()).data()!.status).toBe('ACTIVE');

      const fullLotRefund = createSignedWebhookArgs({
        id: 'evt_full_lot',
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_f',
            payment_intent: chargeSession.paymentIntentId,
            amount_captured: 500,
            amount_refunded: 500,
          },
        },
      });
      await request(app)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', fullLotRefund.signature)
        .set('Content-Type', 'application/json')
        .send(fullLotRefund.rawText);
      expect((await cols.loungeCreditLots.doc(chargeSessionId).get()).data()!.status).toBe('REVOKED');

      // Fail-closed withdrawal preserves DB when Stripe deletion fails, then succeeds on retry
      stripeGateway.forceFailures.cancelAndDeleteCustomer = true;
      const failWithdraw = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer uid_a')
        .send({
          confirmedIrreversibleDeletion: true,
          confirmedNoRefundForRemainingTurns: true,
        });
      expect(failWithdraw.status).toBe(502);
      expect(failWithdraw.body.code).toBe('STRIPE_CANCELLATION_FAILED');
      // Retrying succeeded once Stripe recovers (note DELETING user can retry DELETE safely)
      stripeGateway.forceFailures.cancelAndDeleteCustomer = false;
      const retryWithdraw = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer uid_a')
        .send({
          confirmedIrreversibleDeletion: true,
          confirmedNoRefundForRemainingTurns: true,
        });
      expect(retryWithdraw.status).toBe(204);
      expect((await cols.loungeUsers.doc('uid_user_a').get()).exists).toBe(false);
      // Re-registering same X account does NOT grant duplicate +20 welcome bonus!
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          xOAuthCode: 'x_oauth_test_code_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: validConsent(1),
        });
      const subAfterRejoin = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      expect(subAfterRejoin.purchasedRemainingTurns).toBe(0);

      // Now verify charge.dispute.created suspends User B with DISPUTE_BLOCKED
      const { app: p2App, cols: p2Cols, stripeGateway: p2Stripe } = setupBillingAppHarness({
        LOUNGE_PHASE2_EEA_ENABLED: 'true',
      });
      await request(p2App)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'FR')
        .send({
          idToken: 'uid_b',
          xOAuthCode: 'x_oauth_test_code_b',
          language: 'en',
          timezone: 'Europe/Paris',
          disclaimerConsent: validConsent(1),
        });
      const frCheckout = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
          euDigitalWaiverAccepted: false,
        });
      const frSid = new URL(frCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSid });

      // Failed Stripe refund rolls back provisional CREDIT_LOT revocation cleanly
      jest
        .spyOn(p2Stripe, 'createFullRefund')
        .mockRejectedValueOnce(new Error('Stripe transient refund outage'));
      const euWithdrawRollbackRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'CREDIT_LOT',
          targetId: frSid,
          confirmedWithdrawal: true,
        });
      expect(euWithdrawRollbackRes.status).toBe(500);
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.status).toBe('ACTIVE');
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.remainingTurns).toBe(100);

      // Phase 2 EEA withdrawal on CREDIT_LOT refunds 100% and revokes lot
      const euWithdrawRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'CREDIT_LOT',
          targetId: frSid,
          confirmedWithdrawal: true,
        });
      expect(euWithdrawRes.status).toBe(200);
      expect(euWithdrawRes.body.revokedTurns).toBe(100);
      expect(euWithdrawRes.body.refundId).toMatch(/^re_/);
      expect(euWithdrawRes.body.confirmationChannel).toBe('STRIPE_RECEIPT_AND_IN_APP');
      expect((await p2Cols.loungeCreditLots.doc(frSid).get()).data()!.status).toBe('REVOKED');

      // Phase 2 EEA withdrawal on STANDARD_MONTHLY subscription cancels immediately & downgrades
      const frSubCheckout = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const frSubSid = new URL(frSubCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSubSid });
      const frSubId = (await p2Cols.loungeSubscriptions.doc('uid_user_b').get()).data()!
        .stripeSubscriptionId!;
      const cancelSubSpy = jest.spyOn(p2Stripe, 'cancelSubscriptionImmediately');
      const euSubWithdrawRes = await request(p2App)
        .post('/api/v1/lounge/billing/eu-withdrawal')
        .set('Authorization', 'Bearer uid_b')
        .send({
          targetType: 'SUBSCRIPTION',
          targetId: 'ACTIVE_SUBSCRIPTION',
          confirmedWithdrawal: true,
        });
      expect(euSubWithdrawRes.status).toBe(200);
      expect(cancelSubSpy).toHaveBeenCalledWith(frSubId);
      cancelSubSpy.mockRestore();
      expect(euSubWithdrawRes.body.refundId).toMatch(/^re_/);
      expect(euSubWithdrawRes.body.confirmationChannel).toBe('STRIPE_RECEIPT_AND_IN_APP');
      expect(euSubWithdrawRes.body.subscription.tier).toBe('FREE');
      expect(euSubWithdrawRes.body.subscription.status).toBe('CANCELED');

      // Portal conflict (CANCELED sub) & validation error checks across billing endpoints
      expect(
        (
          await request(p2App)
            .post('/api/v1/lounge/billing/portal')
            .set('Authorization', 'Bearer uid_b')
            .send({ flow: 'subscription_cancel' })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(p2App)
            .get('/api/v1/lounge/billing/orders?limit=0')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);
      expect(
        (
          await request(p2App)
            .get('/api/v1/lounge/billing/orders/invalid_charge/receipt')
            .set('Authorization', 'Bearer uid_b')
        ).status,
      ).toBe(400);

      // Buy another lot and dispute it
      const frCheckout2 = await request(p2App)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_b')
        .send({
          productId: 'CHARGE_TICKET_100',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const frSid2 = new URL(frCheckout2.body.checkoutUrl).searchParams.get('session_id')!;
      await request(p2App)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_b')
        .send({ sessionId: frSid2 });
      const frSession2 = await p2Stripe.retrieveCheckoutSession(frSid2);

      const disputeEvt = createSignedWebhookArgs({
        id: 'evt_dispute_b',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_1', payment_intent: frSession2.paymentIntentId } },
      });
      await request(p2App)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', disputeEvt.signature)
        .set('Content-Type', 'application/json')
        .send(disputeEvt.rawText);

      expect((await p2Cols.loungeUsers.doc('uid_user_b').get()).data()!.status).toBe('SUSPENDED');
      // Unknown webhook event ignored cleanly
      const unknownEvt = createSignedWebhookArgs({
        id: 'evt_unknown',
        type: 'customer.created',
        data: { object: { id: 'cus_x' } },
      });
      const unknownRes = await request(p2App)
        .post('/api/v1/lounge/webhooks/stripe')
        .set('stripe-signature', unknownEvt.signature)
        .set('Content-Type', 'application/json')
        .send(unknownEvt.rawText);
      expect(unknownRes.status).toBe(200);
      expect(unknownRes.body.ignored).toBe(true);
      void chargeSession;
      void config;
    });
});
