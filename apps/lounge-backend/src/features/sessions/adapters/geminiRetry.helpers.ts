import { ApiError } from '@google/genai';
import { LoungeUpstreamUnavailableError } from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';

const GEMINI_STATUS_RATE_LIMITED = 429;
const GEMINI_STATUS_UNAVAILABLE = 503;
const GEMINI_STATUS_GATEWAY_TIMEOUT = 504;

/** Default bounded retry count for transient Gemini 503/504 spikes (max 2 retries = 3 attempts). */
export const DEFAULT_GEMINI_MAX_RETRIES = 2;
/** Base backoff ceiling (ms) doubled on each retry attempt before clamping to `DEFAULT_GEMINI_MAX_DELAY_MS`. */
export const DEFAULT_GEMINI_BASE_DELAY_MS = 500;
/** Upper backoff ceiling (ms) for transient Gemini 503/504 Full Jitter delays. */
export const DEFAULT_GEMINI_MAX_DELAY_MS = 3000;

/**
 * Executes an async Gemini SDK call with bounded Exponential Backoff + Full Jitter strictly on
 * HTTP `503` and `504` transient spikes, translating exhausted `503`/`504` and immediate `429`
 * rate-limit failures into `LoungeUpstreamUnavailableError`.
 * Non-transient client or contract errors propagate immediately without retry or wrapping.
 *
 * Delay formula per attempt (`0`-indexed):
 * `Math.floor(random() * Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt)))`
 *
 * @throws LoungeUpstreamUnavailableError When Gemini returns `429` immediately or exhausts `503`/`504` retries.
 */
export async function executeWithGeminiRetry<T>(params: {
  readonly operation: string;
  readonly run: () => Promise<T>;
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly random?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<T> {
  const maxRetries = params.maxRetries ?? DEFAULT_GEMINI_MAX_RETRIES;
  const baseDelayMs = params.baseDelayMs ?? DEFAULT_GEMINI_BASE_DELAY_MS;
  const maxDelayMs = params.maxDelayMs ?? DEFAULT_GEMINI_MAX_DELAY_MS;
  const random = params.random ?? Math.random;
  const wait = params.sleep ?? defaultSleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await params.run();
    } catch (err) {
      if (!(err instanceof ApiError)) {
        throw err;
      }
      if (err.status === GEMINI_STATUS_RATE_LIMITED) {
        throw new LoungeUpstreamUnavailableError(
          'AI service is temporarily rate-limited; please retry shortly',
          GEMINI_STATUS_RATE_LIMITED,
          { cause: err },
        );
      }
      if (
        err.status !== GEMINI_STATUS_UNAVAILABLE &&
        err.status !== GEMINI_STATUS_GATEWAY_TIMEOUT
      ) {
        throw err;
      }
      if (attempt >= maxRetries) {
        throw new LoungeUpstreamUnavailableError(
          'AI service is temporarily experiencing high demand; please retry shortly',
          err.status,
          { cause: err },
        );
      }
      const capMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const delayMs = Math.floor(random() * capMs);
      loungeLogger.warn(`Transient Gemini ${err.status} error; retrying operation`, {
        operation: params.operation,
        status: err.status,
        attempt: attempt + 1,
        maxRetries,
        delayMs,
        reason: toSingleLineLog(err.message),
      });
      await wait(delayMs);
    }
  }
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}
