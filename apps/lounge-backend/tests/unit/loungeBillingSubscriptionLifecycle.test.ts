
import request from 'supertest';
import Stripe from 'stripe';

import { DisabledLoungeStripeGatewayAdapter } from '../../src/features/billing/adapters/disabledLoungeStripeGateway.adapter';

import { StripeSdkGatewayAdapter } from '../../src/features/billing/adapters/stripeSdkGateway.adapter';

import { LoungeConflictError } from '../../src/utils/errors';

import { createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';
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

describe('Private Lounge Billing Subscription Cancellation & Resume Lifecycle', () => {
    it('reconciles Stripe cancel_at on GET /billing/subscription, maps portal already-canceling to 409, and prevents duplicate cancel portals', async () => {
      const mockStripeCancel = {
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_cancel_at_active',
              customer: 'cus_cancel_at',
              status: 'active',
              cancel_at_period_end: false,
              cancel_at: 1798821105,
              currency: 'jpy',
              items: { data: [{ current_period_end: 1799999999 }] },
            })
            .mockResolvedValueOnce({
              id: 'sub_cancel_at_terminal',
              customer: 'cus_cancel_at',
              status: 'canceled',
              cancel_at_period_end: false,
              cancel_at: 1798821105,
              currency: 'jpy',
              items: { data: [{ current_period_end: 1798821105 }] },
            }),
        },
        billingPortal: {
          sessions: {
            create: jest.fn().mockRejectedValueOnce(
              Object.assign(
                new Error(
                  'The subscription sub_cancel_test is already set to be canceled at period end.',
                ),
                { statusCode: 400, type: 'StripeInvalidRequestError' },
              ),
            ),
          },
        },
      };

      const adapter = new StripeSdkGatewayAdapter(
        'sk_test_cancel_check',
        mockStripeCancel as unknown as Stripe,
      );
      const cancelAtActive = await adapter.retrieveSubscription('sub_cancel_at_active');
      expect(cancelAtActive.status).toBe('active');
      expect(cancelAtActive.cancelAtPeriodEnd).toBe(true);
      expect(cancelAtActive.currentPeriodEndIso).toBe(new Date(1798821105 * 1000).toISOString());

      const cancelAtTerminal = await adapter.retrieveSubscription('sub_cancel_at_terminal');
      expect(cancelAtTerminal.status).toBe('canceled');
      expect(cancelAtTerminal.cancelAtPeriodEnd).toBe(false);

      await expect(
        adapter.createPortalSession({
          customerId: 'cus_cancel_at',
          returnUrl: 'http://localhost:4300/?portal_return=1',
          flow: 'subscription_cancel',
          subscriptionId: 'sub_cancel_test',
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'SUBSCRIPTION_ALREADY_CANCELING',
      });

      // Integration checks: stale ACTIVE Firestore syncs cleanly on plain GET /billing/subscription
      // and on 409 SUBSCRIPTION_ALREADY_CANCELING from Stripe Portal
      const { app, cols, stripeGateway } = setupBillingAppHarness();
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

      const subCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      const storedActive = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      expect(storedActive.status).toBe('ACTIVE');

      // 1. Simulate portal already-canceling race (Firestore still ACTIVE, Stripe throws 409 conflict)
      jest.spyOn(stripeGateway, 'createPortalSession').mockRejectedValueOnce(
        new LoungeConflictError('Subscription is already scheduled for cancellation', {
          code: 'SUBSCRIPTION_ALREADY_CANCELING',
        }),
      );
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });

      const portalConflictRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portalConflictRes.status).toBe(409);
      expect(portalConflictRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );

      // 2. Subsequent subscription_cancel call short-circuits in use case without calling Stripe gateway
      const createPortalSpy = jest.spyOn(stripeGateway, 'createPortalSession');
      createPortalSpy.mockClear();
      const duplicateCancelRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(duplicateCancelRes.status).toBe(409);
      expect(duplicateCancelRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELING');
      expect(createPortalSpy).not.toHaveBeenCalled();

      // 3. Reset Firestore to stale ACTIVE and verify plain GET /billing/subscription (no portalReturn)
      // reconciles cancelAtPeriodEnd: true -> CANCELING from Stripe
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...storedActive,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });
      const syncedGetRes = await request(app)
        .get('/api/v1/lounge/billing/subscription')
        .set('Authorization', 'Bearer uid_a');
      expect(syncedGetRes.status).toBe(200);
      expect(syncedGetRes.body.subscription.status).toBe('CANCELING');
      expect(syncedGetRes.body.subscription.cancelAtPeriodEnd).toBe(true);

      // 4. Reset Firestore to stale ACTIVE and verify GET /billing/catalog also reconciles
      // cancelAtPeriodEnd: true -> CANCELING from Stripe immediately on opening Billing Hub
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...storedActive,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: storedActive.stripeSubscriptionId!,
        customerId: storedActive.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: storedActive.currentPeriodEnd,
      });
      const syncedCatalogRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      expect(syncedCatalogRes.status).toBe(200);
      expect(syncedCatalogRes.body.subscriptionStatus).toBe('CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );
    });

    it('resumes a cancel-scheduled Stripe subscription with zero immediate charge and enforces terminal/geo/disabled guards', async () => {
      // 1. StripeSdkGatewayAdapter sequentially clears both cancel_at_period_end and cancel_at without
      // passing mutually-exclusive fields in a single subscriptions.update request
      const updateSpy = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: false,
          cancel_at: 1798821105,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: false,
          cancel_at: null,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        });
      const retrieveSpy = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'sub_resume_both',
          customer: 'cus_resume_1',
          status: 'active',
          cancel_at_period_end: true,
          cancel_at: 1798821105,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockResolvedValueOnce({
          id: 'sub_resume_terminal',
          customer: 'cus_resume_1',
          status: 'canceled',
          cancel_at_period_end: false,
          cancel_at: null,
          currency: 'jpy',
          items: { data: [{ current_period_end: 1798821105 }] },
        })
        .mockRejectedValueOnce(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }));

      const sdkAdapter = new StripeSdkGatewayAdapter('sk_test_resume', {
        subscriptions: {
          retrieve: retrieveSpy,
          update: updateSpy,
        },
      } as unknown as Stripe);

      const resumedSnapshot = await sdkAdapter.resumeCancelingSubscription('sub_resume_both');
      expect(updateSpy).toHaveBeenNthCalledWith(1, 'sub_resume_both', {
        cancel_at_period_end: false,
        expand: ['schedule', 'latest_invoice'],
      });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'sub_resume_both', {
        cancel_at: '',
        expand: ['schedule', 'latest_invoice'],
      });
      expect(resumedSnapshot.status).toBe('active');
      expect(resumedSnapshot.cancelAtPeriodEnd).toBe(false);

      const terminalSnapshot = await sdkAdapter.resumeCancelingSubscription('sub_resume_terminal');
      expect(terminalSnapshot.status).toBe('canceled');
      expect(updateSpy).toHaveBeenCalledTimes(2);

      await expect(sdkAdapter.resumeCancelingSubscription('sub_missing')).rejects.toMatchObject({
        statusCode: 404,
      });

      // 2. Full Express BFF flow: CANCELING -> ACTIVE -> idempotent retry -> PAST_DUE / CANCELED / GEO / COMING_SOON
      const { app, cols, stripeGateway } = setupBillingAppHarness();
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

      // Missing Stripe subscription fails 409 SUBSCRIPTION_ALREADY_CANCELED
      const noSubRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(noSubRes.status).toBe(409);
      expect(noSubRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');

      const subCheckout = await request(app)
        .post('/api/v1/lounge/billing/checkout')
        .set('Authorization', 'Bearer uid_a')
        .send({
          productId: 'STANDARD_MONTHLY',
          acceptedPurchaseDisclosure: true,
          acceptedAutoRenewalOptIn: true,
          confirmedAdultOrParentalConsent: true,
        });
      const subSid = new URL(subCheckout.body.checkoutUrl).searchParams.get('session_id')!;
      await request(app)
        .post('/api/v1/lounge/billing/checkout/verify')
        .set('Authorization', 'Bearer uid_a')
        .send({ sessionId: subSid });

      const activeDoc = (await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
      const existingStripeSub = await stripeGateway.retrieveSubscription(activeDoc.stripeSubscriptionId!);
      stripeGateway.seedTestSubscriptionState({
        ...existingStripeSub,
        cancelAtPeriodEnd: true,
      });
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      });

      const ordersBefore = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');

      const resumeRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(resumeRes.status).toBe(200);
      expect(resumeRes.body.resumed).toBe(true);
      expect(resumeRes.body.subscription.status).toBe('ACTIVE');
      expect(resumeRes.body.subscription.cancelAtPeriodEnd).toBe(false);
      expect(resumeRes.body.subscription.currentPeriodEnd).toBe(activeDoc.currentPeriodEnd);

      // Verify zero extra charges were created
      const ordersAfter = await request(app)
        .get('/api/v1/lounge/billing/orders')
        .set('Authorization', 'Bearer uid_a');
      expect(ordersAfter.body.orders.length).toBe(ordersBefore.body.orders.length);

      // Idempotent call while already ACTIVE
      const idempotentRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(idempotentRes.status).toBe(200);
      expect(idempotentRes.body.resumed).toBe(false);
      expect(idempotentRes.body.subscription.status).toBe('ACTIVE');

      // PAST_DUE rejection
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'PAST_DUE',
        cancelAtPeriodEnd: false,
      });
      const pastDueRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(pastDueRes.status).toBe(409);
      expect(pastDueRes.body.code).toBe('SUBSCRIPTION_PAST_DUE');

      // Race condition: local DB says CANCELING, Stripe says terminal canceled -> syncs DB to CANCELED and returns 409
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      });
      stripeGateway.seedTestSubscriptionState({
        ...existingStripeSub,
        status: 'canceled',
        cancelAtPeriodEnd: false,
      });
      const canceledRaceRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(canceledRaceRes.status).toBe(409);
      expect(canceledRaceRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELED',
      );

      // Phase 1 EEA Geo block
      const eeaRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'DE');
      expect(eeaRes.status).toBe(403);
      expect(eeaRes.body.code).toBe('GEO_BLOCKED');

      // Coming Soon disabled Stripe gateway rejection
      const disabledGateway = new DisabledLoungeStripeGatewayAdapter();
      await expect(disabledGateway.resumeCancelingSubscription()).rejects.toMatchObject({
        statusCode: 409,
        code: 'COMING_SOON',
      });
    });
});
