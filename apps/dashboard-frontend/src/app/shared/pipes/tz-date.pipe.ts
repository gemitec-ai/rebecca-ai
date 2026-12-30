import { Pipe, PipeTransform, inject } from '@angular/core';
import { SettingsService } from '../../core/services/settings.service';
import type { DateFormatVariant } from '../../core/utils/date-format.utils';

/**
 * Pure standalone Angular Pipe formatting date strings/objects into uniform
 * `YYYY/MM/DD HH:mm:ss` (`'full'`) or `YYYY-MM-DD HH:mm` (`'short'`) representations
 * honoring the dashboard's selected IANA timezone (pass `selectedTz()` explicitly as
 * the fourth argument to stay reactive under a pure pipe).
 */
@Pipe({
  name: 'tzDate',
  standalone: true,
  pure: true
})
export class TzDatePipe implements PipeTransform {
  private settingsService = inject(SettingsService);

  transform(
    value: string | Date | null | undefined,
    fallback = 'Never',
    variant: DateFormatVariant = 'full',
    timeZone?: string,
  ): string {
    if (value === null || value === undefined) {
      return fallback;
    }
    if (value === 'Never' || value === 'N/A' || value === 'System Deploy') {
      return value;
    }
    if (typeof value === 'string' && value.length === 0) {
      return '';
    }
    const formatted = this.settingsService.formatDate(value, variant, timeZone);
    if (formatted === 'Invalid Date') {
      return String(value);
    }
    return formatted;
  }
}
