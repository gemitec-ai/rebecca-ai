import { Component, ElementRef, computed, effect, inject, output, viewChild } from '@angular/core';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { AnnouncementMarkdownPipe } from '../../../shared/pipes/announcement-markdown.pipe';

/**
 * Shared native `<dialog>.showModal()` viewer for Private Lounge announcements.
 * Used both as the startup unread stepper (`1 / N`, `IMPORTANT` first) and as the
 * single-item detail modal opened from the paginated Announcements history view.
 *
 * Slip-resistant actions (WAI-ARIA APG compliant):
 * - Primary CTA marks read (and advances stepper when more unread items remain).
 * - Secondary "Read later", top-right close button, Escape key, and backdrop click
 *   all uniformly close safely without marking unread items as read.
 */
@Component({
  selector: 'app-announcement-modal',
  imports: [AnnouncementMarkdownPipe],
  templateUrl: './announcement-modal.component.html',
  styleUrl: './announcement-modal.component.css',
})
export class AnnouncementModalComponent {
  public readonly facade = inject(LoungeFacadeService);
  public readonly viewAllRequested = output();

  private readonly dialogRef = viewChild<ElementRef<HTMLDialogElement>>('announcementDialog');

  public readonly activeItem = this.facade.activeAnnouncementModalItem;
  public readonly isOpen = computed(() => this.activeItem() !== null);

  public readonly htmlLangAttr = computed(() => {
    const locale = this.activeItem()?.contentLocale;
    if (!locale || locale === 'bilingual') {
      return null;
    }
    return locale;
  });

  public readonly showCrossLocaleNote = computed(() => {
    const locale = this.activeItem()?.contentLocale;
    if (!locale || locale === 'bilingual') {
      return false;
    }
    return locale !== this.facade.lang();
  });

  public readonly formattedPublishedAt = computed(() => {
    const iso = this.activeItem()?.publishedAt;
    if (!iso) {
      return '';
    }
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
  });

  constructor() {
    effect(() => {
      const open = this.isOpen();
      const dialogEl = this.dialogRef()?.nativeElement;
      if (!dialogEl) {
        return;
      }
      if (open) {
        if (!dialogEl.open) {
          if (typeof dialogEl.showModal === 'function') {
            dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        }
      } else if (dialogEl.open || dialogEl.hasAttribute('open')) {
        if (typeof dialogEl.close === 'function') {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
      }
    });
  }

  /** Escape key uniformly acts as "Read later" without invoking any mark-read mutation. */
  public onCancel(event: Event): void {
    event.preventDefault();
    this.facade.closeAnnouncementModal();
  }

  /** Dimmed outer backdrop click uniformly acts as "Read later". */
  public onBackdropClick(event: MouseEvent): void {
    const dialogEl = this.dialogRef()?.nativeElement;
    if (dialogEl && event.target === dialogEl) {
      this.facade.closeAnnouncementModal();
    }
  }

  /** Closes the popup and navigates directly to the full paginated Announcements history view. */
  public onViewAll(): void {
    this.facade.closeAnnouncementModal();
    this.viewAllRequested.emit();
  }
}
