/** Output format variant for timezone-aware dashboard timestamp rendering. */
export type DateFormatVariant = 'full' | 'short';

/** Formatted timestamp paired with whether an invalid timezone triggered UTC fallback. */
export interface FormattedDateResult {
  readonly formatted: string;
  readonly fellBackToUtc: boolean;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getOrCreateFormatter(timeZone: string, variant: DateFormatVariant): Intl.DateTimeFormat {
  const cacheKey = `${timeZone}|${variant}`;
  const cached = formatterCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(variant === 'full' ? { second: '2-digit' } : {}),
    hourCycle: 'h23',
  });
  formatterCache.set(cacheKey, formatter);
  return formatter;
}

function formatWithFormatter(
  date: Date,
  formatter: Intl.DateTimeFormat,
  variant: DateFormatVariant,
): string {
  const partMap = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const year = partMap.get('year');
  const month = partMap.get('month');
  const day = partMap.get('day');
  const hour = partMap.get('hour');
  const minute = partMap.get('minute');
  if (variant === 'short') {
    return `${year}-${month}-${day} ${hour}:${minute}`;
  }
  const second = partMap.get('second');
  return `${year}/${month}/${day} ${hour}:${minute}:${second}`;
}

/**
 * Formats a valid `Date` in the explicitly provided IANA `timeZone` using cached
 * `Intl.DateTimeFormat` instances with `hourCycle: 'h23'` (avoiding `24:00` midnight output).
 * If `timeZone` is invalid (`RangeError`), formats in `UTC` with an explicit `' (UTC)'`
 * suffix and sets `fellBackToUtc: true` so callers log a warning and never mislead operators.
 */
export function formatDateInTimeZone(
  date: Date,
  timeZone: string,
  variant: DateFormatVariant,
): FormattedDateResult {
  try {
    const formatter = getOrCreateFormatter(timeZone, variant);
    return { formatted: formatWithFormatter(date, formatter, variant), fellBackToUtc: false };
  } catch (err) {
    if (err instanceof RangeError) {
      const utcFormatter = getOrCreateFormatter('UTC', variant);
      return {
        formatted: `${formatWithFormatter(date, utcFormatter, variant)} (UTC)`,
        fellBackToUtc: true,
      };
    }
    throw err;
  }
}
