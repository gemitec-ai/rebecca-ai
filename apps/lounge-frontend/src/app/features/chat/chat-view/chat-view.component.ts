import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { LoungeEmotionState, LoungeMessage } from '@rebecca/types';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  LOUNGE_CHAT_PAGE_SIZE,
  MAX_LOUNGE_COMPOSER_LENGTH,
} from '../../../core/stores/lounge-chat.store';
import { CrisisSupportCardComponent } from '../crisis-support-card/crisis-support-card.component';
import type { DeleteMessageModalCloseEvent } from '../delete-message-modal/delete-message-modal.component';
import { LoungeAttachmentThumbComponent } from '../lounge-attachment-thumb/lounge-attachment-thumb.component';
import { LoungeGalleryImagePipe } from '../../../shared/pipes/lounge-gallery-image.pipe';

/** Image preview selection payload emitted when a user taps an inline illustration. */
export interface LoungeImagePreviewEvent {
  readonly imageUrl: string;
  readonly event?: Event;
}

/**
 * Primary single-session chat workspace featuring the PC companion showcase panel,
 * lazy upward history pagination, emotion-mapped circular avatars, inline gallery previews,
 * quota/past-due HUD banners, and auto-growing message composer.
 */
@Component({
  selector: 'app-chat-view',
  imports: [CrisisSupportCardComponent, LoungeAttachmentThumbComponent, LoungeGalleryImagePipe],
  templateUrl: './chat-view.component.html',
  styleUrl: './chat-view.component.css',
})
export class ChatViewComponent {
  public readonly facade = inject(LoungeFacadeService);
  private readonly injector = inject(Injector);

  public readonly unlockedGalleryCount = input.required<number>();
  public readonly totalGalleryCount = input.required<number>();

  public readonly imagePreviewRequested = output<LoungeImagePreviewEvent>();

  public readonly showJumpToLatest = signal<boolean>(false);
  private readonly brokenImageUrls = signal<ReadonlySet<string>>(new Set());
  public readonly maxComposerLength = MAX_LOUNGE_COMPOSER_LENGTH;
  public readonly chatPageSize = LOUNGE_CHAT_PAGE_SIZE;

  private readonly chatStreamRef = viewChild<ElementRef<HTMLElement>>('chatStream');
  private readonly composerInputRef = viewChild<ElementRef<HTMLTextAreaElement>>('composerInput');
  private readonly attachmentInputRef = viewChild<ElementRef<HTMLInputElement>>('attachmentInput');

  constructor() {
    effect(() => {
      const anchorSeq = this.facade.latestMessageAnchorSeq();
      const view = this.facade.activeView();
      if (view === 'CHAT' && anchorSeq > 0) {
        afterNextRender(
          () => {
            this.showJumpToLatest.set(false);
            this.scrollChatToBottom();
          },
          { injector: this.injector },
        );
      }
    });
  }

  /** Scrolls the chat stream cleanly to the bottom, including after inline illustration image decode. */
  public scrollChatToBottom(): void {
    const el = this.chatStreamRef()?.nativeElement;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }

  /** Tracks chat scroll position to toggle Jump-to-latest pill and upward lazy-load older turns. */
  public onChatScroll(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
    this.showJumpToLatest.set(distanceFromBottom > 80);

    if (
      target.scrollTop <= 40 &&
      this.facade.hasMoreMessages() &&
      !this.facade.isLoadingOlderMessages()
    ) {
      void this.triggerLoadOlderMessages();
    }
  }

  /**
   * Prepends the next older page of conversation turns and preserves viewport scroll offset
   * (`prevScrollTop + (newScrollHeight - prevScrollHeight)`) strictly after Zoneless DOM commit.
   */
  public async triggerLoadOlderMessages(): Promise<void> {
    const el = this.chatStreamRef()?.nativeElement;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;
    const loaded = await this.facade.loadOlderMessages();
    if (!loaded || !el) {
      return;
    }
    afterNextRender(
      () => {
        const delta = el.scrollHeight - prevScrollHeight;
        el.scrollTop = Math.max(0, prevScrollTop + delta);
        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        this.showJumpToLatest.set(distanceFromBottom > 80);
      },
      { injector: this.injector },
    );
  }

  /** Returns the chat viewport immediately to the latest message and hides the jump pill. */
  public jumpToLatestMessage(): void {
    this.showJumpToLatest.set(false);
    this.scrollChatToBottom();
  }

  /** Scrolls to bottom after inline image load only while anchored near latest messages. */
  public onInlineImageLoad(): void {
    if (!this.showJumpToLatest()) {
      this.scrollChatToBottom();
    }
  }

  /** Returns true when an inline illustration URL failed to load (e.g., recently deleted asset). */
  public isImageBroken(imageUrl: string | undefined): boolean {
    return Boolean(imageUrl && this.brokenImageUrls().has(imageUrl));
  }

  /** Hides broken inline illustration frames cleanly when GCS returns 404 during async purge lag. */
  public onInlineImageError(imageUrl: string): void {
    this.brokenImageUrls.update((current) => {
      if (current.has(imageUrl)) {
        return current;
      }
      const next = new Set(current);
      next.add(imageUrl);
      return next;
    });
  }

  /** Updates the message draft signal and auto-grows the composer textarea cleanly. */
  public onComposerInput(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) {
      return;
    }
    if (this.facade.isLoading() || this.facade.isSendingMessage() || this.facade.deletingMessageId() !== null) {
      const currentDraft = this.facade.composerDraft();
      if (target.value !== currentDraft) {
        target.value = currentDraft;
      }
      return;
    }
    const clamped = target.value.slice(0, MAX_LOUNGE_COMPOSER_LENGTH);
    if (target.value !== clamped) {
      target.value = clamped;
    }
    if (clamped !== this.facade.composerDraft() && this.facade.retryableSendError() !== null) {
      this.facade.dismissRetryableSendError();
    }
    this.facade.composerDraft.set(clamped);
    target.style.height = 'auto';
    if (target.scrollHeight > 0) {
      target.style.height = `${Math.min(target.scrollHeight, 128)}px`;
    }
  }

  /** Submits composer message on Enter while ignoring active IME composition and Shift+Enter newlines. */
  public onComposerKeydown(event: KeyboardEvent): void {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      void this.onSendMessage();
    }
  }

  /** Opens the hidden native file picker for image attachment selection. */
  public openAttachmentPicker(): void {
    if (this.facade.isSuspended()) {
      return;
    }
    this.attachmentInputRef()?.nativeElement.click();
  }

  /** Handles file input changes, validates attachment selection, and resets input value for re-selection. */
  public async onAttachmentInputChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    await this.facade.selectAttachmentFiles(input.files);
    input.value = '';
  }

  /** Enables drag-and-drop image staging on the composer bar. */
  public onComposerDragOver(event: DragEvent): void {
    if (this.facade.isSuspended()) {
      return;
    }
    if (event.dataTransfer?.types.includes('Files')) {
      event.preventDefault();
    }
  }

  /** Handles image files dropped onto the composer area. */
  public async onComposerDrop(event: DragEvent): Promise<void> {
    if (this.facade.isSuspended()) {
      return;
    }
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) {
      return;
    }
    event.preventDefault();
    await this.facade.selectAttachmentFiles(files);
  }

  /** Handles images pasted from clipboard into the composer textarea. */
  public async onComposerPaste(event: ClipboardEvent): Promise<void> {
    if (this.facade.isSuspended()) {
      return;
    }
    const items = event.clipboardData?.items;
    if (!items) {
      return;
    }
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          imageFiles.push(file);
        }
      }
    }
    if (imageFiles.length > 0) {
      event.preventDefault();
      await this.facade.selectAttachmentFiles(imageFiles);
    }
  }

  /** Submits the trimmed composer message and synchronizes textarea value and height across clear/rollback. */
  public async onSendMessage(event?: Event): Promise<void> {
    event?.preventDefault();
    const draft = this.facade.composerDraft();
    const hasPendingAttachment = Boolean(this.facade.pendingAttachment());
    const inputEl = this.composerInputRef()?.nativeElement;
    if (
      (!draft.trim() && !hasPendingAttachment) ||
      this.facade.isLoading() ||
      this.facade.isSendingMessage() ||
      this.facade.deletingMessageId() !== null
    ) {
      return;
    }
    if (inputEl) {
      inputEl.value = '';
      inputEl.style.height = 'auto';
    }
    await this.facade.sendMessage(draft);
    if (inputEl) {
      const nextDraft = this.facade.composerDraft();
      if (inputEl.value !== nextDraft) {
        inputEl.value = nextDraft;
      }
      if (!nextDraft) {
        inputEl.style.height = 'auto';
      } else if (inputEl.scrollHeight > 0) {
        inputEl.style.height = `${Math.min(inputEl.scrollHeight, 128)}px`;
      }
    }
  }

  /**
   * Resolves the persona avatar icon URL matching the current assistant emotion, falling back
   * cleanly to the configured default chat icon path.
   */
  public getEmotionAvatarPath(emotion?: LoungeEmotionState): string {
    const branding = this.facade.personaBranding();
    if (!emotion) {
      return branding.chatIconPath;
    }
    return branding.emotionAvatarPaths[emotion] ?? branding.chatIconPath;
  }

  /** Formats the next local daily quota reset timestamp in user's selected timezone. */
  public formatResetTimestamp(isoTimestamp: string | undefined): string {
    if (!isoTimestamp) {
      return '';
    }
    const parsed = new Date(isoTimestamp);
    if (Number.isNaN(parsed.getTime())) {
      return '';
    }
    try {
      return new Intl.DateTimeFormat(this.facade.lang(), {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: this.facade.timezone(),
      }).format(parsed);
    } catch {
      return parsed.toISOString().slice(11, 16);
    }
  }

  /** Returns whether a message ID corresponds to an unsaved local optimistic user turn. */
  public isOptimisticMessage(messageId: string): boolean {
    return messageId.startsWith('optimistic_user_');
  }

  /** Returns whether the signed-in account is suspended (disabling message deletion upfront). */
  public isAccountSuspended(): boolean {
    return this.facade.accountSummary()?.user.status === 'SUSPENDED';
  }

  /** Builds a unique contextual `aria-label` starting with the action verb for each delete button. */
  public getDeleteMessageAriaLabel(msg: LoungeMessage): string {
    const timeLabel = this.formatMessageTime(msg.createdAt);
    const trimmedContent = msg.content.replace(/\s+/g, ' ').trim();
    const snippet = trimmedContent
      ? trimmedContent.length > 24
        ? `${trimmedContent.slice(0, 24)}…`
        : trimmedContent
      : msg.attachmentId
        ? this.facade.t('deleteMessageAttachmentLabel')
        : '';
    const context = [timeLabel, snippet].filter(Boolean).join(': ');
    return this.facade.t('deleteMessageAriaTemplate').replace('{context}', context);
  }

  /** Dismisses a transient crisis support card and restores focus to the composer (or stream fallback when disabled). */
  public onDismissSupportResource(messageId: string): void {
    this.facade.dismissSupportResource(messageId);
    const composerEl = this.composerInputRef()?.nativeElement;
    const fallbackEl = this.chatStreamRef()?.nativeElement;
    queueMicrotask(() => {
      if (composerEl && !composerEl.disabled) {
        composerEl.focus();
      } else {
        fallbackEl?.focus({ preventScroll: true });
      }
    });
  }

  /** Restores keyboard focus cleanly after the delete-message confirmation modal closes. */
  public restoreFocusAfterDeleteModal(event: DeleteMessageModalCloseEvent): void {
    const streamEl = this.chatStreamRef()?.nativeElement;
    if (!streamEl) {
      return;
    }
    queueMicrotask(() => {
      const attrName =
        event.reason === 'deleted' ? 'data-tombstone-id' : 'data-delete-trigger-id';
      const target = Array.from(streamEl.querySelectorAll<HTMLElement>(`[${attrName}]`)).find(
        (el) => el.getAttribute(attrName) === event.messageId,
      );
      target?.focus();
    });
  }

  /** Formats an ISO-8601 message timestamp into `HH:mm` (`h23`) in the active locale and timezone. */
  public formatMessageTime(isoTimestamp: string): string {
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
