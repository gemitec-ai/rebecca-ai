import { ApiError } from '@google/genai';
import {
  DEFAULT_GEMINI_BASE_DELAY_MS,
  DEFAULT_GEMINI_MAX_DELAY_MS,
  DEFAULT_GEMINI_MAX_RETRIES,
  executeWithGeminiRetry,
} from '../../src/features/sessions/adapters/geminiRetry.helpers';
import { loungeLogger } from '../../src/utils/logger';

describe('executeWithGeminiRetry (Exponential Backoff + Full Jitter)', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retries transient 503 and 504 errors using bounded Full Jitter delays and recovers', async () => {
    const observedDelays: number[] = [];
    const sleep = jest.fn<Promise<void>, [number]>(async (ms) => {
      observedDelays.push(ms);
    });
    const randomValues = [0.5, 0.9];
    const random = jest.fn(() => randomValues.shift() ?? 0.5);
    const run = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new ApiError({ message: 'overload 503', status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: 'timeout 504', status: 504 }))
      .mockResolvedValueOnce('recovered');

    await expect(
      executeWithGeminiRetry({
        operation: 'generateReply',
        run,
        random,
        sleep,
      }),
    ).resolves.toBe('recovered');

    expect(DEFAULT_GEMINI_MAX_RETRIES).toBe(2);
    expect(DEFAULT_GEMINI_BASE_DELAY_MS).toBe(500);
    expect(DEFAULT_GEMINI_MAX_DELAY_MS).toBe(3000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(observedDelays).toEqual([
      Math.floor(0.5 * Math.min(3000, 500 * 1)),
      Math.floor(0.9 * Math.min(3000, 500 * 2)),
    ]);
  });

  it('caps Full Jitter ceiling at maxDelayMs (3000ms) and respects lower bound 0ms', async () => {
    const observedDelays: number[] = [];
    const sleep = jest.fn<Promise<void>, [number]>(async (ms) => {
      observedDelays.push(ms);
    });
    const randomValues = [0, 0.999999, 0.999999, 0.999999];
    const random = jest.fn(() => randomValues.shift() ?? 0.999999);
    const run = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new ApiError({ message: 'a0', status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: 'a1', status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: 'a2', status: 504 }))
      .mockRejectedValueOnce(new ApiError({ message: 'a3', status: 503 }))
      .mockResolvedValueOnce('ok');

    await expect(
      executeWithGeminiRetry({
        operation: 'capTest',
        run,
        maxRetries: 4,
        random,
        sleep,
      }),
    ).resolves.toBe('ok');

    expect(observedDelays).toEqual([0, 999, 1999, 2999]);
    for (let attempt = 0; attempt < observedDelays.length; attempt += 1) {
      const cap = Math.min(3000, 500 * Math.pow(2, attempt));
      expect(observedDelays[attempt]).toBeGreaterThanOrEqual(0);
      expect(observedDelays[attempt]).toBeLessThan(cap);
    }
  });

  it('throws LoungeUpstreamUnavailableError after exhausting 504 retries', async () => {
    const err504 = new ApiError({ message: 'gateway timeout', status: 504 });
    const run = jest.fn<Promise<string>, []>().mockRejectedValue(err504);

    await expect(
      executeWithGeminiRetry({
        operation: 'timeoutExhaust',
        run,
        random: () => 0,
        sleep: async () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'LoungeUpstreamUnavailableError',
      statusCode: 503,
      upstreamStatus: 504,
      code: 'AI_TEMPORARILY_UNAVAILABLE',
      cause: err504,
    });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('throws LoungeUpstreamUnavailableError with upstreamStatus 503 after exhausting 503 retries', async () => {
    const err503 = new ApiError({ message: 'persistent overload', status: 503 });
    const run = jest.fn<Promise<string>, []>().mockRejectedValue(err503);

    await expect(
      executeWithGeminiRetry({
        operation: 'overloadExhaust',
        run,
        maxRetries: 1,
        random: () => 0.2,
        sleep: async () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'LoungeUpstreamUnavailableError',
      statusCode: 503,
      upstreamStatus: 503,
      code: 'AI_TEMPORARILY_UNAVAILABLE',
      cause: err503,
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('fails fast without retrying on HTTP 429 rate limit', async () => {
    const sleep = jest.fn<Promise<void>, [number]>(async () => undefined);
    const run = jest
      .fn<Promise<string>, []>()
      .mockRejectedValue(new ApiError({ message: 'quota exceeded', status: 429 }));

    await expect(
      executeWithGeminiRetry({
        operation: 'rateLimited',
        run,
        sleep,
      }),
    ).rejects.toMatchObject({
      name: 'LoungeUpstreamUnavailableError',
      statusCode: 503,
      upstreamStatus: 429,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('propagates HTTP 400 and non-ApiError failures immediately without wrapping', async () => {
    const sleep = jest.fn<Promise<void>, [number]>(async () => undefined);
    const err400 = new ApiError({ message: 'bad request', status: 400 });
    const run400 = jest.fn<Promise<string>, []>().mockRejectedValue(err400);

    await expect(
      executeWithGeminiRetry({
        operation: 'clientError',
        run: run400,
        sleep,
      }),
    ).rejects.toBe(err400);
    expect(run400).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();

    const rawError = new TypeError('unexpected parse error');
    const runRaw = jest.fn<Promise<string>, []>().mockRejectedValue(rawError);
    await expect(
      executeWithGeminiRetry({
        operation: 'nonApiError',
        run: runRaw,
        sleep,
      }),
    ).rejects.toBe(rawError);
    expect(runRaw).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
