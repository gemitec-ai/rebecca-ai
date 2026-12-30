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

async function setupActiveSubscriptionHarness() {
  const harness = setupBillingAppHarness();
  await request(harness.app)
    .post('/api/v1/lounge/auth/signup')
    .set('x-client-country', 'JP')
    .send({
      idToken: 'uid_a',
      xOAuthCode: 'x_oauth_a',
      language: 'ja',
      timezone: 'Asia/Tokyo',
      disclaimerConsent: createValidLoungeConsent(1),
    });

  const checkout = await request(harness.app)
    .post('/api/v1/lounge/billing/checkout')
    .set('Authorization', 'Bearer uid_a')
    .send({
      productId: 'STANDARD_MONTHLY',
      acceptedPurchaseDisclosure: true,
      acceptedAutoRenewalOptIn: true,
      confirmedAdultOrParentalConsent: true,
    });
  const sid = new URL(checkout.body.checkoutUrl).searchParams.get('session_id')!;
  await request(harness.app)
    .post('/api/v1/lounge/billing/checkout/verify')
    .set('Authorization', 'Bearer uid_a')
    .send({ sessionId: sid });

  const activeDoc = (await harness.cols.loungeSubscriptions.doc('uid_user_a').get()).data()!;
  return { ...harness, activeDoc };
}

describe('Private Lounge Billing Subscription Cancellation & Resume Lifecycle', () => {
  describe('Stripe cancel_at reconciliation and portal conflicts', () => {
    it('maps active cancel_at to cancelAtPeriodEnd=true and terminal canceled to false', async () => {
      const mockStripe = {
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
      };
      const adapter = new StripeSdkGatewayAdapter('sk_test_cancel', mockStripe as unknown as Stripe);

      const active = await adapter.retrieveSubscription('sub_cancel_at_active');
      expect(active).toMatchObject({
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: new Date(1798821105 * 1000).toISOString(),
      });

      const terminal = await adapter.retrieveSubscription('sub_cancel_at_terminal');
      expect(terminal).toMatchObject({ status: 'canceled', cancelAtPeriodEnd: false });
    });

    it('maps Stripe already-canceling portal error to 409 SUBSCRIPTION_ALREADY_CANCELING', async () => {
      const adapter = new StripeSdkGatewayAdapter('sk_test_cancel', {
        billingPortal: {
          sessions: {
            create: jest.fn().mockRejectedValueOnce(
              Object.assign(
                new Error('The subscription sub_cancel_test is already set to be canceled at period end.'),
                { statusCode: 400, type: 'StripeInvalidRequestError' },
              ),
            ),
          },
        },
      } as unknown as Stripe);

      await expect(
        adapter.createPortalSession({
          customerId: 'cus_cancel_at',
          returnUrl: 'http://localhost:4300/?portal_return=1',
          flow: 'subscription_cancel',
          subscriptionId: 'sub_cancel_test',
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'SUBSCRIPTION_ALREADY_CANCELING' });
    });

    it('syncs stale ACTIVE to CANCELING on portal 409 conflict and short-circuits duplicate cancel calls', async () => {
      const { app, cols, stripeGateway, activeDoc } = await setupActiveSubscriptionHarness();
      const createPortalSpy = jest.spyOn(stripeGateway, 'createPortalSession');
      createPortalSpy.mockRejectedValueOnce(
        new LoungeConflictError('Subscription is already scheduled for cancellation', {
          code: 'SUBSCRIPTION_ALREADY_CANCELING',
        }),
      );
      if (activeDoc.currentPeriodEnd === null) {
        throw new Error('Expected activeDoc.currentPeriodEnd to be non-null');
      }
      const activePeriodEnd = activeDoc.currentPeriodEnd;
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: activeDoc.stripeSubscriptionId!,
        customerId: activeDoc.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: activePeriodEnd,
      });

      const conflictRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );

      createPortalSpy.mockClear();
      const dupRes = await request(app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(dupRes.status).toBe(409);
      expect(createPortalSpy).not.toHaveBeenCalled();
    });

    it('reconciles stale ACTIVE subscriptions on GET /billing/subscription and GET /billing/catalog', async () => {
      const { app, cols, stripeGateway, activeDoc } = await setupActiveSubscriptionHarness();

      if (activeDoc.currentPeriodEnd === null) {
        throw new Error('Expected activeDoc.currentPeriodEnd to be non-null');
      }
      const activePeriodEnd = activeDoc.currentPeriodEnd;
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: activeDoc.stripeSubscriptionId!,
        customerId: activeDoc.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: activePeriodEnd,
      });
      const subRes = await request(app)
        .get('/api/v1/lounge/billing/subscription')
        .set('Authorization', 'Bearer uid_a');
      expect(subRes.status).toBe(200);
      expect(subRes.body.subscription).toMatchObject({ status: 'CANCELING', cancelAtPeriodEnd: true });

      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      jest.spyOn(stripeGateway, 'retrieveSubscription').mockResolvedValueOnce({
        id: activeDoc.stripeSubscriptionId!,
        customerId: activeDoc.stripeCustomerId!,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEndIso: activePeriodEnd,
      });
      const catRes = await request(app)
        .get('/api/v1/lounge/billing/catalog')
        .set('Authorization', 'Bearer uid_a');
      expect(catRes.status).toBe(200);
      expect(catRes.body.subscriptionStatus).toBe('CANCELING');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELING',
      );
    });
  });

  describe('StripeSdkGatewayAdapter.resumeCancelingSubscription', () => {
    it('clears cancel_at_period_end and cancel_at sequentially without mixing mutually exclusive fields', async () => {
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
      const adapter = new StripeSdkGatewayAdapter('sk_test_resume', {
        subscriptions: {
          retrieve: jest.fn().mockResolvedValueOnce({
            id: 'sub_resume_both',
            customer: 'cus_resume_1',
            status: 'active',
            cancel_at_period_end: true,
            cancel_at: 1798821105,
            currency: 'jpy',
            items: { data: [{ current_period_end: 1798821105 }] },
          }),
          update: updateSpy,
        },
      } as unknown as Stripe);

      const resumed = await adapter.resumeCancelingSubscription('sub_resume_both');
      expect(updateSpy).toHaveBeenNthCalledWith(1, 'sub_resume_both', {
        cancel_at_period_end: false,
        expand: ['schedule', 'latest_invoice'],
      });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'sub_resume_both', {
        cancel_at: '',
        expand: ['schedule', 'latest_invoice'],
      });
      expect(resumed).toMatchObject({ status: 'active', cancelAtPeriodEnd: false });
    });

    it('returns canceled snapshot unchanged and maps missing subscription to 404', async () => {
      const updateSpy = jest.fn();
      const adapter = new StripeSdkGatewayAdapter('sk_test_resume', {
        subscriptions: {
          retrieve: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sub_resume_terminal',
              customer: 'cus_resume_1',
              status: 'canceled',
              cancel_at_period_end: false,
              cancel_at: null,
              currency: 'jpy',
              items: { data: [{ current_period_end: 1798821105 }] },
            })
            .mockRejectedValueOnce(
              Object.assign(new Error('No such subscription'), { code: 'resource_missing' }),
            ),
          update: updateSpy,
        },
      } as unknown as Stripe);

      expect((await adapter.resumeCancelingSubscription('sub_resume_terminal')).status).toBe(
        'canceled',
      );
      expect(updateSpy).not.toHaveBeenCalled();
      await expect(adapter.resumeCancelingSubscription('sub_missing')).rejects.toMatchObject({
        statusCode: 404,
      });
    });
  });

  describe('POST /billing/subscription/resume HTTP flow', () => {
    it('returns 409 SUBSCRIPTION_ALREADY_CANCELED when user has no Stripe subscription', async () => {
      const { app } = setupBillingAppHarness();
      await request(app)
        .post('/api/v1/lounge/auth/signup')
        .set('x-client-country', 'JP')
        .send({
          idToken: 'uid_a',
          language: 'ja',
          timezone: 'Asia/Tokyo',
          disclaimerConsent: createValidLoungeConsent(1),
        });

      const res = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');
    });

    it('resumes a CANCELING subscription with zero extra charge and handles idempotent retry', async () => {
      const { app, cols, stripeGateway, activeDoc } = await setupActiveSubscriptionHarness();
      const existingStripeSub = await stripeGateway.retrieveSubscription(
        activeDoc.stripeSubscriptionId!,
      );
      stripeGateway.seedTestSubscriptionState({ ...existingStripeSub, cancelAtPeriodEnd: true });
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'CANCELING',
        cancelAtPeriodEnd: true,
      });

      const ordersBefore = (
        await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_a')
      ).body.orders.length;

      const resumeRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(resumeRes.status).toBe(200);
      expect(resumeRes.body.resumed).toBe(true);
      expect(resumeRes.body.subscription).toMatchObject({
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: activeDoc.currentPeriodEnd,
      });

      const ordersAfter = (
        await request(app).get('/api/v1/lounge/billing/orders').set('Authorization', 'Bearer uid_a')
      ).body.orders.length;
      expect(ordersAfter).toBe(ordersBefore);

      const retryRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(retryRes.status).toBe(200);
      expect(retryRes.body.resumed).toBe(false);
    });

    it('rejects resume for PAST_DUE subscriptions with 409 SUBSCRIPTION_PAST_DUE', async () => {
      const { app, cols, activeDoc } = await setupActiveSubscriptionHarness();
      await cols.loungeSubscriptions.doc('uid_user_a').set({
        ...activeDoc,
        status: 'PAST_DUE',
        cancelAtPeriodEnd: false,
      });

      const res = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SUBSCRIPTION_PAST_DUE');
    });

    it('syncs stale CANCELING to CANCELED when Stripe reports terminal canceled state', async () => {
      const { app, cols, stripeGateway, activeDoc } = await setupActiveSubscriptionHarness();
      const existingStripeSub = await stripeGateway.retrieveSubscription(
        activeDoc.stripeSubscriptionId!,
      );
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

      const raceRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(raceRes.status).toBe(409);
      expect(raceRes.body.code).toBe('SUBSCRIPTION_ALREADY_CANCELED');
      expect((await cols.loungeSubscriptions.doc('uid_user_a').get()).data()!.status).toBe(
        'CANCELED',
      );
    });

    it('rejects resume with 403 GEO_BLOCKED for EEA geo headers', async () => {
      const { app } = await setupActiveSubscriptionHarness();
      const eeaRes = await request(app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a')
        .set('x-client-country', 'DE');
      expect(eeaRes.status).toBe(403);
      expect(eeaRes.body.code).toBe('GEO_BLOCKED');
    });

    it('fails closed with 409 COMING_SOON on DisabledLoungeStripeGatewayAdapter.resumeCancelingSubscription', async () => {
      await expect(new DisabledLoungeStripeGatewayAdapter().resumeCancelingSubscription()).rejects.toMatchObject({
        statusCode: 409,
        code: 'COMING_SOON',
      });
    });

    it('rejects resume with 409 NEW_PURCHASES_PAUSED without calling Stripe while keeping portal cancel active', async () => {
      const pausedHarness = setupBillingAppHarness({ LOUNGE_NEW_PURCHASES_PAUSED: 'true' });
      const activeHarness = await setupActiveSubscriptionHarness();
      const userDoc = (await activeHarness.cols.loungeUsers.doc('uid_user_a').get()).data()!;
      const subDoc = {
        ...(await activeHarness.cols.loungeSubscriptions.doc('uid_user_a').get()).data()!,
        status: 'CANCELING' as const,
        cancelAtPeriodEnd: true,
      };
      await pausedHarness.cols.loungeUsers.doc('uid_user_a').set(userDoc);
      await pausedHarness.cols.loungeSubscriptions.doc('uid_user_a').set(subDoc);

      const resumeSpy = jest.spyOn(pausedHarness.stripeGateway, 'resumeCancelingSubscription');
      const resumeRes = await request(pausedHarness.app)
        .post('/api/v1/lounge/billing/subscription/resume')
        .set('Authorization', 'Bearer uid_a');
      expect(resumeRes.status).toBe(409);
      expect(resumeRes.body.code).toBe('NEW_PURCHASES_PAUSED');
      expect(resumeSpy).not.toHaveBeenCalled();

      // Customer Portal flows remain available for existing subscribers
      await pausedHarness.cols.loungeSubscriptions.doc('uid_user_a').set({
        ...subDoc,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
      });
      const portalRes = await request(pausedHarness.app)
        .post('/api/v1/lounge/billing/portal')
        .set('Authorization', 'Bearer uid_a')
        .send({ flow: 'subscription_cancel' });
      expect(portalRes.status).toBe(200);
      expect(portalRes.body.portalUrl).toBeTruthy();
    });
  });
});
