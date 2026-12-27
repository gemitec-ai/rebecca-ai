import { Component, inject, output } from '@angular/core';
import type { LoungeAnnouncementItemDto } from '@rebecca/types';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { LOUNGE_ANNOUNCEMENTS_PAGE_SIZE } from '../../../core/stores/lounge-announcement.store';
import { LoungePaginationComponent } from '../../../shared/components/molecules/lounge-pagination/lounge-pagination.component';

/**
 * Paginated Private Lounge announcement history view allowing `ACTIVE` and `SUSPENDED` users
 * to inspect past maintenance, feature update, and Terms amendment announcements.
 */
@Component({
  selector: 'app-announcements-view',
  imports: [LoungePaginationComponent],
  templateUrl: './announcements-view.component.html',
  styleUrl: './announcements-view.component.css',
})
export class AnnouncementsViewComponent {
  public readonly facade = inject(LoungeFacadeService);
  public readonly pageSize = LOUNGE_ANNOUNCEMENTS_PAGE_SIZE;
  public readonly pageChange = output<number>();

  /** Opens a selected announcement card in the shared detail modal. */
  public openItem(item: LoungeAnnouncementItemDto): void {
    this.facade.openAnnouncementDetail(item);
  }

  /** Strips Markdown syntax into a concise plain-text excerpt for history cards. */
  public getExcerpt(content: string): string {
    const plain = content
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*_`~|-]+/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    return plain.length > 140 ? `${plain.slice(0, 140)}…` : plain;
  }

  /** Formats published timestamp in the user's locale and IANA timezone. */
  public formatPublishedAt(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) {
      return iso;
    }
    try {
      return new Intl.DateTimeFormat(this.facade.lang(), {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: this.facade.timezone(),
      }).format(parsed);
    } catch {
      return parsed.toISOString().slice(0, 16).replace('T', ' ');
    }
  }
}
