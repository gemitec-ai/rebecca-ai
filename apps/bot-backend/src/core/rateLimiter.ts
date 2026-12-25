import { getZonedDateParts } from '@rebecca/prompt';
import type { IUserAndRateLimitRepository } from '../types';

/** Explicit rate-limit configuration injected from the composition root. */
export interface RateLimitConfig {
  readonly timezone: string;
  readonly globalDailyLimit: number;
  readonly userDailyLimit: number;
  readonly spamMinuteLimit: number;
}

/**
 * Generates rate limit time window keys (daily, monthly, per-minute)
 * localized to the explicit target time zone.
 */
export const getRateLimitTimeKeys = (
  date: Date,
  timezone: string,
): { dateStr: string; monthStr: string; minuteStr: string } => {
  const { year, month, day, hour, minute } = getZonedDateParts(date, timezone);
  return {
    dateStr: `${year}-${month}-${day}`,
    monthStr: `${year}-${month}`,
    minuteStr: `${year}-${month}-${day}T${hour}:${minute}`,
  };
};

/**
 * Checks if a user is within acceptable rate limits and increments their usage counters if allowed.
 * Uses atomic transactions via the narrow `IUserAndRateLimitRepository` port.
 */
export const checkAndIncrementRateLimits = async (
  userRepo: Pick<IUserAndRateLimitRepository, 'checkAndConsumeRateLimit'>,
  userId: string,
  rateLimitConfig: RateLimitConfig,
): Promise<{ allowed: boolean; reason?: string }> => {
  const { dateStr, monthStr, minuteStr } = getRateLimitTimeKeys(
    new Date(),
    rateLimitConfig.timezone,
  );

  return userRepo.checkAndConsumeRateLimit(userId, dateStr, monthStr, minuteStr, {
    globalDaily: rateLimitConfig.globalDailyLimit,
    userDaily: rateLimitConfig.userDailyLimit,
    spamMinute: rateLimitConfig.spamMinuteLimit,
  });
};
