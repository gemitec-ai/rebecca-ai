import {
  checkAndIncrementRateLimits,
  getRateLimitTimeKeys,
  type RateLimitConfig,
} from '../../src/core/rateLimiter';
import { getZonedDateParts } from '@rebecca/prompt';
import { createMockDeps } from './core/testUtils';

jest.mock('@rebecca/prompt', () => {
  const actual = jest.requireActual('@rebecca/prompt');
  return {
    ...actual,
    getZonedDateParts: jest.fn(),
  };
});

describe('rateLimiter.ts', () => {
  const rateLimitConfig: RateLimitConfig = {
    timezone: 'Asia/Tokyo',
    globalDailyLimit: 45,
    userDailyLimit: 5,
    spamMinuteLimit: 3,
  };

  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    jest.clearAllMocks();
    deps = createMockDeps();
    (getZonedDateParts as jest.Mock).mockReturnValue({
      year: '2024',
      month: '01',
      day: '01',
      hour: '12',
      minute: '30',
      second: '00',
      numericYear: 2024,
      numericMonth: 1,
      numericDay: 1,
      numericHour: 12,
      numericMinute: 30,
    });
  });

  it('should generate formatted rate limit time keys from explicit timezone', () => {
    const keys = getRateLimitTimeKeys(new Date('2024-01-01T03:30:00Z'), 'Asia/Tokyo');
    expect(keys.dateStr).toBe('2024-01-01');
    expect(keys.monthStr).toBe('2024-01');
    expect(keys.minuteStr).toBe('2024-01-01T12:30');
    expect(getZonedDateParts).toHaveBeenCalledWith(expect.any(Date), 'Asia/Tokyo');
  });

  it('should allow request when under all limits (normal case)', async () => {
    deps.userRepo.checkAndConsumeRateLimit.mockResolvedValueOnce({ allowed: true });

    const result = await checkAndIncrementRateLimits(deps.userRepo, 'user1', rateLimitConfig);

    expect(result).toEqual({ allowed: true });
    expect(deps.userRepo.checkAndConsumeRateLimit).toHaveBeenCalledWith(
      'user1',
      '2024-01-01',
      '2024-01',
      '2024-01-01T12:30',
      { globalDaily: 45, userDaily: 5, spamMinute: 3 },
    );
  });

  it('should block if user minute limit is exceeded (boundary case)', async () => {
    deps.userRepo.checkAndConsumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      reason: 'user_minute_spam',
    });

    const result = await checkAndIncrementRateLimits(deps.userRepo, 'user1', rateLimitConfig);
    expect(result).toEqual({ allowed: false, reason: 'user_minute_spam' });
  });

  it('should block if global daily limit is exceeded (boundary case)', async () => {
    deps.userRepo.checkAndConsumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      reason: 'global_daily',
    });

    const result = await checkAndIncrementRateLimits(deps.userRepo, 'user1', rateLimitConfig);
    expect(result).toEqual({ allowed: false, reason: 'global_daily' });
  });

  it('should block if dynamic user daily limit is exceeded (boundary case)', async () => {
    deps.userRepo.checkAndConsumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      reason: 'user_daily',
    });

    const result = await checkAndIncrementRateLimits(deps.userRepo, 'user1', rateLimitConfig);
    expect(result).toEqual({ allowed: false, reason: 'user_daily' });
  });

  it('should pass configured limits to userRepo checkAndConsumeRateLimit', async () => {
    deps.userRepo.checkAndConsumeRateLimit.mockResolvedValueOnce({ allowed: true });
    await checkAndIncrementRateLimits(deps.userRepo, 'user_test', rateLimitConfig);

    expect(deps.userRepo.checkAndConsumeRateLimit).toHaveBeenCalledWith(
      'user_test',
      expect.any(String),
      expect.any(String),
      expect.any(String),
      { globalDaily: 45, userDaily: 5, spamMinute: 3 },
    );
  });
});
