const DEFAULT_ZONED_TIMEZONE = 'Asia/Tokyo';

const parseValidDate = (isoOrDate?: string | Date | null): Date | null => {
  if (!isoOrDate) return null;
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Formats a Date or ISO-8601 string into a human-readable zoned timestamp with an explicit localized
 * weekday (`YYYY-MM-DD HH:mm TZ (〇曜日)` for `'ja'`, `YYYY-MM-DD HH:mm TZ (Weekday)` for `'en'`).
 * Always embedding the weekday prevents calendar-weekday hallucinations in lightweight LLMs.
 *
 * @param isoOrDate - ISO-8601 string or Date object representing the timestamp.
 * @param timezone - Target IANA time zone identifier (defaults to `'Asia/Tokyo'`).
 * @param lang - Target locale (`'ja'` or `'en'`). Defaults to `'ja'`.
 * @returns Formatted timestamp with weekday, or `''` if input is empty or invalid.
 * @throws RangeError if `timezone` is not a valid IANA time zone identifier when formatting a valid date.
 */
export const formatZonedDateTime = (
  isoOrDate?: string | Date | null,
  timezone: string = DEFAULT_ZONED_TIMEZONE,
  lang: 'ja' | 'en' = 'ja',
): string => {
  const date = parseValidDate(isoOrDate);
  if (!date) return '';

  const dateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  });
  const weekdayFormatter = new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ja-JP', {
    timeZone: timezone,
    weekday: 'long',
  });

  const formattedDateTime = dateTimeFormatter.format(date).replace(/\//g, '-');
  const formattedWeekday = weekdayFormatter.format(date);
  return `${formattedDateTime} (${formattedWeekday})`;
};
