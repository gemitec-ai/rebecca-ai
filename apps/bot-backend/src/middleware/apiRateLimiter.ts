import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';

/**
 * Creates rate limiter middleware for public-facing support endpoints (credits, rewards, verify-session, plans).
 * Stripe webhooks are intentionally mounted before this limiter in the composition root.
 *
 * @param maxRequests - Maximum requests permitted per IP inside each 15-minute window.
 */
export const createPublicRateLimiter = (maxRequests: number): RateLimitRequestHandler =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests from this IP, please try again later.' },
  });

/**
 * Rate limiter middleware for batch processing endpoints triggered by Cloud Scheduler.
 */
export const batchRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many batch requests.' },
});

/**
 * High-threshold circuit breaker for Cloud Tasks worker endpoints.
 */
export const workerRateLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 5000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Worker circuit breaker triggered.' },
});
