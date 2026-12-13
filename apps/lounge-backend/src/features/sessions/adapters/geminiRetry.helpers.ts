import { ApiError } from '@google/genai';
import { LoungeUpstreamUnavailableError } from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';

const GEMINI_STATUS_RATE_LIMITED = 429;
const GEMINI_STATUS_UNAVAILABLE = 503;

/** Exponential backoff delays (ms) for transient Gemini 503 overload spikes (max 2 retries = 3 attempts). */
export const DEFAULT_GEMINI_RETRY_DELAYS_MS: readonly number[] = [600, 1800];

/**
 * Executes an async Gemini SDK call with bounded exponential backoff strictly on HTTP 503 spikes,
 * translating exhausted 503 and immediate 429 rate-limit failures into `LoungeUpstreamUnavailableError`.
 * Non-transient client or contract errors propagate immediately without retry or wrapping.
 *
 * @throws LoungeUpstreamUnavailableError When Gemini returns 429 immediately or exhausts 503 retries.
 */
export async function executeWithGeminiRetry<T>(params: {
  readonly operation: string;
  readonly run: () => Promise<T>;
  readonly retryDelaysMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<T> {
  const delays = params.retryDelaysMs ?? DEFAULT_GEMINI_RETRY_DELAYS_MS;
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
      if (err.status !== GEMINI_STATUS_UNAVAILABLE) {
        throw err;
      }
      if (attempt >= delays.length) {
        throw new LoungeUpstreamUnavailableError(
          'AI service is temporarily experiencing high demand; please retry shortly',
          GEMINI_STATUS_UNAVAILABLE,
          { cause: err },
        );
      }
      const delayMs = delays[attempt];
      loungeLogger.warn('Transient Gemini 503 error; retrying operation', {
        operation: params.operation,
        status: err.status,
        attempt: attempt + 1,
        maxRetries: delays.length,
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
