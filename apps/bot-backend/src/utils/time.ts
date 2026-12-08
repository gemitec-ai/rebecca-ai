import {
  formatZonedDateTime as formatZonedDateTimeCore,
  getZonedDateParts as getZonedDatePartsCore,
  type ZonedDateParts,
} from '@rebecca/prompt';
import config from '../config';

export type { ZonedDateParts };

/**
 * Extracts localized calendar and clock components for a given date in the target timezone.
 * Uses ECMA-402 Intl.DateTimeFormat for strict and DST-aware calculations.
 *
 * @param date - The Date instance to evaluate (defaults to current time).
 * @param timezone - Target IANA time zone identifier (defaults to config.appTimezone).
 * @returns Localized date parts with string (zero-padded) and numeric values.
 * @throws RangeError if `timezone` is not a valid IANA time zone identifier or `date` is invalid.
 */
export const getZonedDateParts = (
  date: Date = new Date(),
  timezone: string = config.appTimezone,
): ZonedDateParts => {
  return getZonedDatePartsCore(date, timezone);
};

/**
 * Formats a Date or ISO-8601 string into a human-readable zoned timestamp with localized weekday:
 * `YYYY-MM-DD HH:mm TZ (Weekday)`.
 *
 * @param isoOrDate - ISO-8601 string or Date object representing the timestamp.
 * @param timezone - Target IANA time zone identifier (defaults to config.appTimezone).
 * @param lang - Target locale (`'ja'` or `'en'`). Defaults to `'ja'`.
 * @returns Formatted date string with timezone abbreviation and weekday (e.g. `"2026-09-13 07:30 JST (日曜日)"`),
 *          or an empty string if input is falsy or invalid.
 * @throws RangeError if `timezone` is not a valid IANA time zone identifier when formatting a valid date.
 */
export const formatZonedDateTime = (
  isoOrDate?: string | Date | null,
  timezone: string = config.appTimezone,
  lang: 'ja' | 'en' = 'ja',
): string => {
  return formatZonedDateTimeCore(isoOrDate, timezone, lang);
};

