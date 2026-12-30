import { formatDateInTimeZone } from './date-format.utils';

describe('formatDateInTimeZone', () => {
  it('formats full and short variants with hourCycle h23 across positive and negative offsets', () => {
    const sample = new Date('2026-12-27T05:30:45.000Z');
    expect(formatDateInTimeZone(sample, 'UTC', 'full')).toEqual({
      formatted: '2026/12/27 05:30:45',
      fellBackToUtc: false,
    });
    expect(formatDateInTimeZone(sample, 'Asia/Tokyo', 'full')).toEqual({
      formatted: '2026/12/27 14:30:45',
      fellBackToUtc: false,
    });
    expect(formatDateInTimeZone(sample, 'Asia/Tokyo', 'short')).toEqual({
      formatted: '2026-12-27 14:30',
      fellBackToUtc: false,
    });
    expect(formatDateInTimeZone(sample, 'America/Los_Angeles', 'short')).toEqual({
      formatted: '2026-12-26 21:30',
      fellBackToUtc: false,
    });
  });

  it('renders midnight as 00:00 (never 24:00)', () => {
    const jstMidnight = new Date('2026-12-26T15:00:00.000Z');
    expect(formatDateInTimeZone(jstMidnight, 'Asia/Tokyo', 'full')).toEqual({
      formatted: '2026/12/27 00:00:00',
      fellBackToUtc: false,
    });
    expect(formatDateInTimeZone(jstMidnight, 'Asia/Tokyo', 'short')).toEqual({
      formatted: '2026-12-27 00:00',
      fellBackToUtc: false,
    });
  });

  it('returns an explicit (UTC) suffix and fellBackToUtc=true on invalid timezone identifiers', () => {
    const sample = new Date('2026-12-27T05:30:45.000Z');
    expect(formatDateInTimeZone(sample, 'Invalid/Zone', 'short')).toEqual({
      formatted: '2026-12-27 05:30 (UTC)',
      fellBackToUtc: true,
    });
    expect(formatDateInTimeZone(sample, 'Invalid/Zone', 'full')).toEqual({
      formatted: '2026/12/27 05:30:45 (UTC)',
      fellBackToUtc: true,
    });
  });

  it('reuses cached Intl.DateTimeFormat instances for identical timezone and variant pairs', () => {
    const ctorSpy = jest.spyOn(Intl, 'DateTimeFormat');
    try {
      const uniqueTz = 'Europe/Dublin';
      const d1 = new Date('2026-06-01T10:00:00.000Z');
      const d2 = new Date('2026-06-02T12:15:00.000Z');
      formatDateInTimeZone(d1, uniqueTz, 'short');
      formatDateInTimeZone(d2, uniqueTz, 'short');
      expect(ctorSpy).toHaveBeenCalledTimes(1);
    } finally {
      ctorSpy.mockRestore();
    }
  });
});
