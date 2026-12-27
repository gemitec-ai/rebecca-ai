import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  output,
  viewChild,
} from '@angular/core';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { LoungeAttachmentThumbComponent } from '../lounge-attachment-thumb/lounge-attachment-thumb.component';

/** Focus-restoration payload emitted when the delete-message confirmation dialog closes. */
export interface DeleteMessageModalCloseEvent {
  readonly reason: 'deleted' | 'cancelled';
  readonly messageId: string;
}

/**
 * Accessible native `<dialog role="alertdialog">` confirming permanent deletion of a single
 * user-sent chat message, showing a sanitized preview card, plain-language scope notices,
 * inline failure alerts, and in-flight close locking.
 */
@Component({
  selector: 'app-delete-message-modal',
  imports: [LoungeAttachmentThumbComponent],
  templateUrl: './delete-message-modal.component.html',
  styleUrl: './delete-message-modal.component.css',
})
export class DeleteMessageModalComponent {
  public readonly facade = inject(LoungeFacadeService);

  public readonly closed = output<DeleteMessageModalCloseEvent>();

  public readonly isDeleting = computed(() => this.facade.deletingMessageId() !== null);

  private readonly dialogRef = viewChild<ElementRef<HTMLDialogElement>>('deleteMessageDialog');
  private readonly cancelButtonRef =
    viewChild<ElementRef<HTMLButtonElement>>('cancelDeleteButton');

  private activeMessageId: string | null = null;
  private lastCloseReason: 'deleted' | 'cancelled' = 'cancelled';

  constructor() {
    effect(() => {
      const target = this.facade.pendingDeleteMessage();
      const dialogEl = this.dialogRef()?.nativeElement;

      if (target && dialogEl && !dialogEl.open) {
        this.activeMessageId = target.id;
        this.lastCloseReason = 'cancelled';
        dialogEl.showModal();
        queueMicrotask(() => {
          this.cancelButtonRef()?.nativeElement.focus();
        });
        return;
      }

      if (!target && this.activeMessageId !== null) {
        const closedId = this.activeMessageId;
        const reason = this.lastCloseReason;
        this.activeMessageId = null;
        this.lastCloseReason = 'cancelled';
        if (dialogEl && dialogEl.open) {
          dialogEl.close();
          dialogEl.returnValue = '';
        }
        this.closed.emit({ reason, messageId: closedId });
      }
    });
  }

  /** Confirms deletion and tags the upcoming close reason as `'deleted'` for tombstone focus return. */
  public async onConfirmDelete(): Promise<void> {
    this.lastCloseReason = 'deleted';
    const deleted = await this.facade.confirmDeleteMessage();
    if (!deleted) {
      this.lastCloseReason = 'cancelled';
    }
  }

  /** Handles Cancel button click cleanly when no deletion request is in flight. */
  public onCancelClick(): void {
    if (this.isDeleting()) {
      return;
    }
    this.lastCloseReason = 'cancelled';
    this.facade.closeDeleteMessageModal();
  }

  /** Blocks Escape dismissal while `DELETE` is in flight; otherwise closes cleanly. */
  public onDialogCancel(event: Event): void {
    event.preventDefault();
    this.onCancelClick();
  }

  /** Synchronizes native `<dialog>` close events back to store state. */
  public onDialogClose(): void {
    const dialogEl = this.dialogRef()?.nativeElement;
    if (dialogEl) {
      dialogEl.returnValue = '';
    }
    if (this.facade.pendingDeleteMessage() !== null && !this.isDeleting()) {
      this.lastCloseReason = 'cancelled';
      this.facade.closeDeleteMessageModal();
    }
  }

  /** Dismisses the modal when clicking directly on the backdrop margin while idle. */
  public onBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget && !this.isDeleting()) {
      this.onCancelClick();
    }
  }

  /** Formats the target message timestamp in the user's active locale and timezone. */
  public formatTargetTime(isoTimestamp: string): string {
    const parsed = new Date(isoTimestamp);
    if (Number.isNaN(parsed.getTime())) {
      return '';
    }
    try {
      return new Intl.DateTimeFormat(this.facade.lang(), {
        timeZone: this.facade.timezone(),
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(parsed);
    } catch {
      return parsed.toISOString().slice(11, 16);
    }
  }
}
