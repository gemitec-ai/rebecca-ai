/**
 * @fileoverview Public HTTP Controller for the supporter tipping system.
 *
 * Handles:
 * - `GET /api/support/verify-session`: Instant reward delivery with Stripe payment_status verification and Signed URL issuance.
 * - `GET /api/support/credits`: Public Hall of Fame credit roster for website display.
 * - `POST /api/webhooks/stripe`: Stripe checkout.session.completed webhook processing & task queuing.
 */

import { Request, Response } from 'express';
import Stripe from 'stripe';
import { AppDependencies } from '../../types';
import { PublicSupportConfig } from './types';
import {
  SUPPORT_TIER_CONFIG,
  resolveSupportTierFromAmount,
  SupportTransactionDoc,
  RewardImageDoc,
  VerifySessionSuccessResponse,
  VerifiedSupportRewardInfo,
} from '@rebecca/types';
import { logger } from '../../utils/logger';
import {
  deriveSupportTransactionId,
  maskSessionId,
  sanitizeTransactionIdForLog,
} from './transactionId.utils';

const REWARD_TICKET_COOKIE_NAME = '__session';
const MAX_WINDOW_MINUTES = 30;
/** Shape of a Stripe Checkout Session ID (e.g. `cs_test_a1b2...` / `cs_live_a1b2...`). */
const SESSION_ID_PATTERN = /^cs_[A-Za-z0-9_]{1,250}$/;
/** Stripe `expand` list so the paid session carries `payment_intent.created` (authoritative payment time). */
const PAYMENT_INTENT_EXPAND: string[] = ['payment_intent'];

/**
 * Parses a specific cookie value from the HTTP `Cookie` request header.
 */
function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Controller managing public-facing support endpoints.
 */
export class PublicSupportController {
  private readonly stripeClient: Stripe | null;

  /**
   * Initializes PublicSupportController.
   *
   * @param deps - Injected application dependencies.
   * @param config - Injected support runtime configuration.
   * @param stripeClient - Optional pre-configured Stripe client (allows test mocking).
   */
  constructor(
    private readonly deps: AppDependencies,
    private readonly config: PublicSupportConfig,
    stripeClient?: Stripe,
  ) {
    if (stripeClient) {
      this.stripeClient = stripeClient;
    } else if (this.config.stripeSecretKey) {
      this.stripeClient = new Stripe(this.config.stripeSecretKey);
    } else {
      this.stripeClient = null;
    }
  }

  /**
   * Enqueues the appreciation post task via Cloud Tasks.
   */
  private triggerAppreciationPost(transactionId: string): void {
    this.deps.tasks.enqueueSupportTask({ transactionId }).catch((taskErr) => {
      logger.error('[PublicSupportController] Cloud Tasks enqueue failed for support transaction', taskErr, {
        transactionId: sanitizeTransactionIdForLog(transactionId),
      });
    });
  }

  /**
   * Returns the Stripe Checkout Session ID only if it has the expected shape, otherwise `null`.
   * Rejects malformed values before any Firestore / Stripe lookup is attempted.
   */
  private normalizeSessionId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return SESSION_ID_PATTERN.test(trimmed) ? trimmed : null;
  }

  /**
   * Extracts the Stripe Checkout Session ID from the `HttpOnly` `reward_ticket` cookie.
   *
   * @remarks
   * The cookie value is the Stripe session ID itself. It is not signed on purpose: the ID is already an
   * unguessable bearer credential, and authorization (payment status and the 30-minute window anchored to
   * Stripe's payment time) is enforced against Firestore and the Stripe API on every request.
   */
  private extractSessionIdFromCookie(req: Request): string | null {
    const cookieHeader = typeof req.headers?.cookie === 'string' ? req.headers.cookie : undefined;
    return this.normalizeSessionId(parseCookieValue(cookieHeader, REWARD_TICKET_COOKIE_NAME));
  }

  /**
   * Extracts the Stripe Checkout Session ID for `verify-session`, the only endpoint that may receive it
   * explicitly. Priority:
   * 1. `x-stripe-session-id` request header (sent once by the thank-you page right after the Stripe redirect)
   * 2. `HttpOnly` cookie (`reward_ticket`), used for subsequent reloads
   *
   * The session ID is intentionally NOT accepted from the URL query string, so it can never be recorded in
   * browser history, proxies or infrastructure access logs through API requests.
   */
  private extractSessionIdFromRequest(req: Request): string | null {
    const headerVal = req.headers?.['x-stripe-session-id'];
    return this.normalizeSessionId(headerVal) ?? this.extractSessionIdFromCookie(req);
  }

  /**
   * Resolves the authoritative payment time from Stripe (`PaymentIntent.created`, in epoch ms).
   *
   * @remarks
   * This is the single source of truth for the 30-minute reward download window. It is intentionally
   * independent of when this server first observed or recorded the payment (webhook delay, auto-sync,
   * re-created records), so the window can never be extended. There is deliberately no fallback to
   * `session.created` or `Date.now()`: callers must pass a session retrieved with
   * `expand: ['payment_intent']`, and an unavailable timestamp is surfaced as an error (fail closed).
   *
   * @param session - Paid Stripe Checkout Session retrieved with `payment_intent` expanded.
   * @throws Error when the expanded PaymentIntent or its `created` timestamp is unavailable.
   */
  private resolvePaidAtMs(session: Stripe.Checkout.Session): number {
    const paymentIntent = session.payment_intent;
    if (!paymentIntent || typeof paymentIntent === 'string' || typeof paymentIntent.created !== 'number') {
      throw new Error('PaymentIntent.created is unavailable for the paid checkout session');
    }
    return paymentIntent.created * 1000;
  }

  /**
   * Constructs a canonical SupportTransactionDoc from a verified Stripe Checkout Session.
   *
   * @remarks
   * Privacy / Security:
   * Only reads supporter nickname from `session.custom_fields` (`supporter_name`).
   * Never accesses `customer_details` (billing cardholder name) to prevent accidental PII leakage.
   *
   * `createdAt` is set from Stripe's payment time (`paidAtMs`), never from the local clock.
   */
  private buildTransactionDoc(
    session: Stripe.Checkout.Session,
    paidAtMs: number,
    activeRewardId?: string,
  ): SupportTransactionDoc {
    const customFields = session.custom_fields || [];
    const rawNameField = customFields.find((f) => f.key === 'supporter_name');
    const rawName = rawNameField?.text?.value?.trim() || '';
    const visibilityField = customFields.find((f) => f.key === 'credit_visibility');
    const creditVisibility = visibilityField?.dropdown?.value === 'hide' ? 'hide' : 'show';
    const amount = session.amount_total ?? 0;
    const { tier, itemLabel } = resolveSupportTierFromAmount(amount);
    const transactionId = deriveSupportTransactionId(session.id);
    const paymentIntentId =
      typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;

    return {
      id: transactionId,
      stripeSessionId: session.id,
      stripePaymentIntentId: paymentIntentId,
      rawName,
      safeName: rawName || this.config.fallbackName,
      isNameSanitized: false,
      creditVisibility,
      amount,
      currency: 'jpy',
      tier,
      itemLabel,
      rewardImageId: activeRewardId || 'none',
      status: 'pending',
      isBanned: false,
      createdAt: new Date(paidAtMs).toISOString(),
    };
  }


  /**
   * Verifies Stripe checkout session completion and generates a time-limited Signed Download URL.
   *
   * @remarks
   * Security Invariant:
   * Rejects any request where `payment_status !== 'paid'` with HTTP 403 Forbidden.
   * Only authenticated paying supporters receive high-resolution signed download links.
   *
   * @param req - Express Request carrying the session ID in the `x-stripe-session-id` header or the `reward_ticket` cookie.
   * @param res - Express Response.
   */
  verifySession = async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const sessionId = this.extractSessionIdFromRequest(req);
      if (!sessionId) {
        res.status(400).json({ error: 'Missing or invalid session' });
        return;
      }

      if (!this.stripeClient) {
        logger.error('[PublicSupportController] Stripe is not configured (missing stripeSecretKey)');
        res.status(500).json({ error: 'Payment gateway configuration error' });
        return;
      }

      // Step 1: Retrieve session from Stripe API and verify payment completion
      let session: Stripe.Checkout.Session;
      try {
        session = await this.stripeClient.checkout.sessions.retrieve(sessionId, {
          expand: PAYMENT_INTENT_EXPAND,
        });
      } catch (stripeErr) {
        logger.warn('[PublicSupportController] Failed to retrieve Stripe session', {
          maskedSessionId: maskSessionId(sessionId),
          error: stripeErr instanceof Error ? stripeErr.message : String(stripeErr),
        });
        res.status(404).json({ valid: false, error: 'Checkout session not found' });
        return;
      }

      // Step 2: Strict Payment Guard
      if (session.payment_status !== 'paid') {
        logger.warn('[PublicSupportController] Session payment incomplete', {
          maskedSessionId: maskSessionId(sessionId),
          status: session.payment_status,
        });
        res.status(403).json({
          valid: false,
          error: 'Payment has not been completed or verified.',
        });
        return;
      }

      if (session.currency && session.currency.toLowerCase() !== 'jpy') {
        logger.warn('[PublicSupportController] Rejecting session with unsupported currency', {
          maskedSessionId: maskSessionId(sessionId),
          currency: session.currency,
        });
        res.status(403).json({
          valid: false,
          error: 'Unsupported payment currency.',
        });
        return;
      }

      // Step 3: Resolve the authoritative payment time from Stripe (no local-clock / session.created fallback)
      let paidAtMs: number;
      try {
        paidAtMs = this.resolvePaidAtMs(session);
      } catch (paidAtErr) {
        logger.error('[PublicSupportController] Unable to determine payment time for paid session', paidAtErr, {
          maskedSessionId: maskSessionId(sessionId),
        });
        res.status(502).json({ valid: false, error: 'Unable to determine payment time. Please retry.' });
        return;
      }

      // Step 4: Fetch transaction record (if already created by webhook)
      let transaction = await this.deps.supportRepo.getSupportTransactionBySessionId(sessionId);

      // If webhook has not recorded it yet (e.g. local environment or delayed webhook), auto-sync from verified paid session
      if (!transaction) {
        try {
          const activeRewardForSync = await this.deps.supportRepo.getActiveRewardImage();
          const transactionDoc = this.buildTransactionDoc(session, paidAtMs, activeRewardForSync?.id);

          const created = await this.deps.supportRepo.createSupportTransaction(transactionDoc);
          if (created) {
            transaction = transactionDoc;
            if (activeRewardForSync?.id) {
              try {
                await this.deps.supportRepo.incrementRewardImageDistributedCount(
                  activeRewardForSync.id,
                );
              } catch (telemetryErr) {
                logger.warn(
                  '[PublicSupportController] Failed to increment reward distribution count during auto-sync',
                  { rewardImageId: activeRewardForSync.id, error: telemetryErr },
                );
              }
            }
            logger.info('[PublicSupportController] Auto-created support transaction on session verification', {
              transactionId: sanitizeTransactionIdForLog(transactionDoc.id),
            });

            this.triggerAppreciationPost(transactionDoc.id);
          } else {
            transaction = (await this.deps.supportRepo.getSupportTransactionBySessionId(sessionId)) ?? transactionDoc;
          }
        } catch (syncErr) {
          logger.warn('[PublicSupportController] Failed to auto-sync transaction from session', { syncErr });
        }
      }

      // Enforce 30-minute reward download window, anchored to Stripe's payment time
      const createdAtMs = paidAtMs;
      const ageMinutes = (Date.now() - createdAtMs) / (60 * 1000);
      const isExpired = ageMinutes > MAX_WINDOW_MINUTES;

      // Step 5: Fetch supporter reward illustration asset (only if within 30-minute window)
      let activeReward: RewardImageDoc | null = null;
      if (!isExpired) {
        if (transaction?.rewardImageId && transaction.rewardImageId !== 'none') {
          activeReward = await this.deps.supportRepo.getRewardImageById(transaction.rewardImageId);
        } else if (!transaction?.rewardImageId) {
          activeReward = await this.deps.supportRepo.getActiveRewardImage();
        }
      }

      let rewardPayload: VerifiedSupportRewardInfo | null = null;
      if (activeReward && !isExpired) {
        const expiresAtMs = createdAtMs + MAX_WINDOW_MINUTES * 60 * 1000;
        const maxAgeSeconds = Math.max(1, Math.floor((expiresAtMs - Date.now()) / 1000));
        const cookieAttributes = [
          `${REWARD_TICKET_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
          'Path=/api/v1/support',
          `Max-Age=${maxAgeSeconds}`,
          'HttpOnly',
          'SameSite=Lax',
        ];
        if (this.config.isProduction) {
          cookieAttributes.push('Secure');
        }
        res.setHeader('Set-Cookie', cookieAttributes.join('; '));

        // Secure by Default: Do not embed session_id or bearer credentials in download URLs
        // so infrastructure access logs, proxy logs, and browser history never record the identifier.
        const downloadUrl = '/api/v1/support/rewards/download?type=master';
        const thumbnailUrl = '/api/v1/support/rewards/download?type=thumbnail';

        rewardPayload = {
          title: activeReward.title,
          thumbnailUrl,
          downloadUrl,
          expiresAt: new Date(expiresAtMs).toISOString(),
        };
      }

      const amount = session.amount_total ?? 0;
      const tierInfo = resolveSupportTierFromAmount(amount);

      // Privacy Guard: If supporter opted to hide credit visibility ('hide'),
      // do not expose supporterName in the public verify-session response to prevent
      // disclosure if sessionId is leaked or intercepted via browser history/referrer.
      const isCreditHidden = transaction?.creditVisibility === 'hide';
      const supporterName = isCreditHidden ? null : (transaction?.safeName || null);

      const responsePayload: VerifySessionSuccessResponse = {
        valid: true,
        tier: transaction?.tier ?? tierInfo.tier,
        itemLabel: transaction?.itemLabel ?? tierInfo.itemLabel,
        supporterName,
        reward: rewardPayload,
        isExpired,
      };
      res.status(200).json(responsePayload);
    } catch (error) {
      logger.error('[PublicSupportController] Error verifying support session', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };

  /**
   * Retrieves public credits for display in the official Special Thanks roster.
   *
   * @param req - Express Request.
   * @param res - Express Response.
   */
  getCredits = async (req: Request, res: Response): Promise<void> => {
    try {
      const page = parseInt(String(req.query.page || '1'), 10) || 1;
      const limit = parseInt(String(req.query.limit || '120'), 10) || 120;
      const result = await this.deps.supportRepo.getPublicSupporters(page, limit);
      res.status(200).json(result);
    } catch (error) {
      logger.error('[PublicSupportController] Error retrieving public credits', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };

  /**
   * Retrieves active supporter sponsorship plans, pricing, and dynamic payment links.
   *
   * @remarks
   * Serves as the authoritative Single Source of Truth (SSOT) combining in-universe
   * tier metadata with environment-specific Stripe payment links (Test vs Live mode).
   *
   * @param _req - Express Request.
   * @param res - Express Response returning the plans list.
   */
  getSupportPlans = async (_req: Request, res: Response): Promise<void> => {
    try {
      const paymentLinks = this.config.paymentLinks || { bronze: '', silver: '', gold: '' };

      const plans = [
        {
          tier: SUPPORT_TIER_CONFIG.bronze.tier,
          amount: SUPPORT_TIER_CONFIG.bronze.amount,
          currency: 'jpy',
          itemLabel: SUPPORT_TIER_CONFIG.bronze.itemLabel,
          displayName: SUPPORT_TIER_CONFIG.bronze.displayName,
          paymentUrl: paymentLinks.bronze || null,
          available: Boolean(paymentLinks.bronze),
        },
        {
          tier: SUPPORT_TIER_CONFIG.silver.tier,
          amount: SUPPORT_TIER_CONFIG.silver.amount,
          currency: 'jpy',
          itemLabel: SUPPORT_TIER_CONFIG.silver.itemLabel,
          displayName: SUPPORT_TIER_CONFIG.silver.displayName,
          paymentUrl: paymentLinks.silver || null,
          available: Boolean(paymentLinks.silver),
        },
        {
          tier: SUPPORT_TIER_CONFIG.gold.tier,
          amount: SUPPORT_TIER_CONFIG.gold.amount,
          currency: 'jpy',
          itemLabel: SUPPORT_TIER_CONFIG.gold.itemLabel,
          displayName: SUPPORT_TIER_CONFIG.gold.displayName,
          paymentUrl: paymentLinks.gold || null,
          available: Boolean(paymentLinks.gold),
        },
      ];

      const rawEmail = (this.config.contactEmail || '').trim();
      const contactEmail = rawEmail ? rawEmail.replace(/@/g, ' [at mark] ') : null;
      res.status(200).json({ plans, contactEmail });
    } catch (error) {
      logger.error('[PublicSupportController] Error retrieving support plans', {
        error: (error as Error).message,
      });
      res.status(500).json({ error: 'Failed to retrieve support plans' });
    }
  };

  /**
   * Handles Stripe asynchronous webhook notifications (specifically `checkout.session.completed`).
   *
   * @param req - Express Request containing rawBody and stripe-signature header.
   * @param res - Express Response.
   */
  handleWebhook = async (req: Request, res: Response): Promise<void> => {
    const signature = req.headers['stripe-signature'];
    const webhookSecret = this.config.stripeWebhookSecret;

    // Fail-Closed: Strictly require server webhook secret configuration
    if (!webhookSecret) {
      logger.error('[PublicSupportController] Stripe webhook secret is not configured on this server');
      res.status(500).json({ error: 'Webhook Error: Server webhook secret is not configured' });
      return;
    }

    // Fail-Closed: Strictly require Stripe-Signature header
    if (!signature || typeof signature !== 'string') {
      logger.warn('[PublicSupportController] Missing or invalid stripe-signature header on webhook request');
      res.status(400).json({ error: 'Webhook Error: Missing stripe-signature header' });
      return;
    }

    const rawBody = (req as { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      logger.warn('[PublicSupportController] Missing rawBody for Stripe webhook signature verification');
      res.status(400).json({ error: 'Webhook Error: Missing raw request body' });
      return;
    }

    let event: Stripe.Event;
    try {
      const webhookClient = this.stripeClient || Stripe;
      event = webhookClient.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn('[PublicSupportController] Stripe webhook signature verification failed', {
        error: errMsg,
      });
      res.status(400).json({ error: `Webhook Error: ${errMsg}` });
      return;
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      logger.info('[PublicSupportController] Processing checkout.session.completed webhook', {
        maskedSessionId: maskSessionId(session.id),
        amount: session.amount_total,
      });

      try {
        // Idempotency: Skip if already recorded
        const existingTx = await this.deps.supportRepo.getSupportTransactionBySessionId(session.id);
        if (existingTx) {
          logger.info('[PublicSupportController] Transaction already recorded. Skipping webhook', {
            maskedSessionId: maskSessionId(session.id),
            transactionId: sanitizeTransactionIdForLog(existingTx.id),
          });
          res.status(200).json({ received: true, status: 'already_processed' });
          return;
        }

        const amount = session.amount_total ?? 0;
        if (amount <= 0) {
          logger.warn('[PublicSupportController] Non-positive amount in checkout session', {
            maskedSessionId: maskSessionId(session.id),
            amount,
          });
          res.status(400).json({ error: 'Invalid payment amount' });
          return;
        }

        // Resolve the authoritative payment time from Stripe. The webhook payload only carries the
        // PaymentIntent ID, so re-retrieve the session with `payment_intent` expanded. On failure the
        // handler returns 500 and Stripe retries delivery (fail closed, no local-clock fallback).
        if (!this.stripeClient) {
          throw new Error('Stripe client is not configured; cannot resolve payment time');
        }
        const paidSession = await this.stripeClient.checkout.sessions.retrieve(session.id, {
          expand: PAYMENT_INTENT_EXPAND,
        });
        if (paidSession.payment_status !== 'paid') {
          logger.warn('[PublicSupportController] Ignoring webhook for unpaid checkout session', {
            maskedSessionId: maskSessionId(session.id),
            paymentStatus: paidSession.payment_status,
          });
          res.status(400).json({ error: 'Payment has not been completed or verified.' });
          return;
        }
        const sessionCurrency = (paidSession.currency ?? session.currency ?? 'jpy').toLowerCase();
        if (sessionCurrency !== 'jpy') {
          logger.warn('[PublicSupportController] Rejecting webhook with unsupported currency', {
            maskedSessionId: maskSessionId(session.id),
            currency: sessionCurrency,
          });
          res.status(400).json({ error: 'Unsupported payment currency' });
          return;
        }
        const paidAtMs = this.resolvePaidAtMs(paidSession);

        const activeReward = await this.deps.supportRepo.getActiveRewardImage();
        const mergedSession: Stripe.Checkout.Session = { ...session, ...paidSession };
        const transactionDoc = this.buildTransactionDoc(mergedSession, paidAtMs, activeReward?.id);

        const created = await this.deps.supportRepo.createSupportTransaction(transactionDoc);
        if (!created) {
          res.status(200).json({ received: true, status: 'already_processed' });
          return;
        }
        if (activeReward?.id) {
          try {
            await this.deps.supportRepo.incrementRewardImageDistributedCount(activeReward.id);
          } catch (telemetryErr) {
            logger.warn(
              '[PublicSupportController] Failed to increment reward distribution count on webhook',
              { rewardImageId: activeReward.id, error: telemetryErr },
            );
          }
        }
        logger.info('[PublicSupportController] Created support transaction', {
          transactionId: sanitizeTransactionIdForLog(transactionDoc.id),
        });

        // Enqueue autonomous appreciation post task via Cloud Tasks
        this.triggerAppreciationPost(transactionDoc.id);

        res.status(200).json({ received: true, transactionId: transactionDoc.id });
        return;
      } catch (txError) {
        logger.error('[PublicSupportController] Failed to record support transaction', txError, {
          maskedSessionId: maskSessionId(session.id),
        });
        res.status(500).json({ error: 'Failed to record transaction' });
        return;
      }
    }

    res.status(200).json({ received: true });
  };
  /**
   * Streams the reward image asset securely through the Bot Backend (BFF proxy).
   *
   * @remarks
   * Security Invariants:
   * 1. Direct GCS bucket access is completely forbidden; all media is streamed via backend ADC credentials.
   * 2. Strict Payment Guard: Requires verified Stripe session (`payment_status === 'paid'`).
   * 3. 30-Minute Download Window: Allowed only within 30 minutes from the Stripe payment time.
   *    Requests beyond 30 minutes return HTTP 410 Gone.
   * 4. Cookie-only credential: The session ID is accepted solely from the `HttpOnly` `reward_ticket` cookie
   *    issued by `verifySession`. It is never accepted from the URL query string or request headers here.
   *
   * @param req - Express Request with the `reward_ticket` cookie and optional `type` ('thumbnail' | 'master') query.
   * @param res - Express Response streaming the image binary.
   */
  downloadReward = async (req: Request, res: Response): Promise<void> => {
    try {
      const sessionId = this.extractSessionIdFromCookie(req);
      if (!sessionId) {
        res.status(400).json({ error: 'Missing or invalid session' });
        return;
      }

      const type = req.query.type === 'thumbnail' ? 'thumbnail' : 'master';

      // Step 1: Verify payment and retrieve transaction record
      const transaction = await this.deps.supportRepo.getSupportTransactionBySessionId(sessionId);
      let sessionPaidAtMs: number | null = null;

      if (!transaction) {
        if (!this.stripeClient) {
          logger.error('[PublicSupportController] Stripe is not configured (missing stripeSecretKey)');
          res.status(500).json({ error: 'Payment gateway configuration error' });
          return;
        }
        let paidSession: Stripe.Checkout.Session;
        try {
          paidSession = await this.stripeClient.checkout.sessions.retrieve(sessionId, {
            expand: PAYMENT_INTENT_EXPAND,
          });
        } catch (stripeErr) {
          logger.warn('[PublicSupportController] Failed to retrieve Stripe session for download', {
            maskedSessionId: maskSessionId(sessionId),
            stripeErr,
          });
          res.status(404).json({ error: 'Checkout session not found' });
          return;
        }
        if (paidSession.payment_status !== 'paid') {
          res.status(403).json({ error: 'Payment has not been completed or verified.' });
          return;
        }
        try {
          sessionPaidAtMs = this.resolvePaidAtMs(paidSession);
        } catch (paidAtErr) {
          logger.error('[PublicSupportController] Unable to determine payment time for download', paidAtErr, {
            maskedSessionId: maskSessionId(sessionId),
          });
          res.status(502).json({ error: 'Unable to determine payment time. Please retry.' });
          return;
        }
      }

      // Step 2: Enforce strict 30-minute time window, anchored to Stripe's payment time
      const createdAtMs = transaction?.createdAt
        ? new Date(transaction.createdAt).getTime()
        : sessionPaidAtMs;

      if (!createdAtMs || isNaN(createdAtMs)) {
        logger.warn('[PublicSupportController] Missing valid creation timestamp for download verification', {
          maskedSessionId: maskSessionId(sessionId),
        });
        res.status(400).json({ error: 'Unable to determine checkout session timestamp.' });
        return;
      }

      const ageMinutes = (Date.now() - createdAtMs) / (60 * 1000);

      if (ageMinutes > MAX_WINDOW_MINUTES) {
        res.status(410).json({
          error: 'Reward download link has expired. Downloads are available for 30 minutes after checkout.',
          expired: true,
        });
        return;
      }

      // Step 3: Resolve reward image record (do not fall back to a newer reward if a pinned rewardImageId was deleted)
      let rewardDoc: RewardImageDoc | null = null;
      if (transaction?.rewardImageId && transaction.rewardImageId !== 'none') {
        rewardDoc = await this.deps.supportRepo.getRewardImageById(transaction.rewardImageId);
      } else if (!transaction?.rewardImageId) {
        rewardDoc = await this.deps.supportRepo.getActiveRewardImage();
      }

      if (!rewardDoc) {
        res.status(404).json({ error: 'Reward asset not found' });
        return;
      }

      const targetPath =
        type === 'thumbnail' && rewardDoc.thumbnailStoragePath
          ? rewardDoc.thumbnailStoragePath
          : rewardDoc.storagePath;

      if (!targetPath) {
        res.status(404).json({ error: 'Reward asset file path not configured' });
        return;
      }

      // Step 4: Stream binary buffer via backend ADC
      const buffer = await this.deps.storage.downloadImage(targetPath);

      const ext = targetPath.toLowerCase().split('.').pop() || 'png';
      const contentType =
        ext === 'jpg' || ext === 'jpeg'
          ? 'image/jpeg'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/png';

      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Cache-Control',
        type === 'thumbnail' ? 'private, max-age=1800' : 'private, no-transform, max-age=1800',
      );

      if (type === 'master') {
        const downloadFilename = `rebecca-exclusive-supporter-artwork.${ext}`;
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${downloadFilename}"`,
        );
      } else {
        res.setHeader('Content-Disposition', 'inline');
      }

      res.status(200).send(buffer);
    } catch (error) {
      logger.error('[PublicSupportController] downloadReward failed', error);
      res.status(500).json({ error: 'Failed to download reward image' });
    }
  };
}
