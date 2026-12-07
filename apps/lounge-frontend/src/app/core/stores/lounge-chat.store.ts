import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED,
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungeSession,
} from '@rebecca/types';
import { LoungeSessionPort } from '../ports/lounge-session.port';
import { assertNonEmptyChatMessage } from '../validators/lounge-business.validator';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeGalleryStore } from './lounge-gallery.store';
import { LoungeShellStore } from './lounge-shell.store';

/** Fixed page size for upward chat history pagination (`desc` windowing). */
export const LOUNGE_CHAT_PAGE_SIZE = 20;

/** Maximum allowed composer character count enforced on client and backend. */
export const MAX_LOUNGE_COMPOSER_LENGTH = 1500;

const DISCLAIMER_RECONSENT_REQUIRED_CODE: typeof LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED =
  'DISCLAIMER_RECONSENT_REQUIRED';

function isReconsentRequiredError(
  err: unknown,
): err is { readonly code: string; readonly requiredDisclaimerVersion?: number } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === DISCLAIMER_RECONSENT_REQUIRED_CODE
  );
}

/** Client-side staged attachment file paired with its local object-URL preview. */
export interface LoungePendingAttachment {
  readonly file: File;
  readonly previewUrl: string;
  readonly name: string;
}

function withoutRecordKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
}

/**
 * Feature store managing single-session chat messages, upward history pagination cursors,
 * composer drafts, staged image attachments, and mid-session re-consent detection during turn submission.
 */
@Injectable({ providedIn: 'root' })
export class LoungeChatStore {
  private readonly sessionPort = inject(LoungeSessionPort);
  private readonly shell = inject(LoungeShellStore);
  private readonly accountStore = inject(LoungeAccountOptionsStore);
  private readonly galleryStore = inject(LoungeGalleryStore);

  public readonly activeSession = signal<LoungeSession | null>(null);
  public readonly messages = signal<readonly LoungeMessage[]>([]);
  public readonly isLoadingOlderMessages = signal<boolean>(false);
  public readonly isSendingMessage = signal<boolean>(false);
  public readonly hasMoreMessages = signal<boolean>(false);
  public readonly oldestMessageCursor = signal<string | null>(null);
  public readonly messagesTotalItems = signal<number>(0);
  public readonly latestMessageAnchorSeq = signal<number>(0);
  public readonly composerDraft = signal<string>('');
  public readonly pendingAttachment = signal<LoungePendingAttachment | null>(null);
  public readonly optimisticAttachmentUrls = signal<Readonly<Record<string, string>>>({});

  public readonly composerCharCount = computed(() => this.composerDraft().length);

  /** Stages a validated user image attachment, replacing and revoking any prior pending preview URL. */
  public setPendingAttachment(file: File): void {
    const previous = this.pendingAttachment();
    if (previous) {
      URL.revokeObjectURL(previous.previewUrl);
    }
    this.pendingAttachment.set({
      file,
      previewUrl: URL.createObjectURL(file),
      name: file.name,
    });
  }

  /** Clears the currently staged attachment preview (optionally revoking its ObjectURL). */
  public clearPendingAttachment(revokePreviewUrl = true): void {
    const previous = this.pendingAttachment();
    if (previous && revokePreviewUrl) {
      URL.revokeObjectURL(previous.previewUrl);
    }
    this.pendingAttachment.set(null);
  }

  /** Applies session metadata and initial page of chat messages on authentication. */
  public hydrateInitialChat(
    session: LoungeSession,
    messagesPage: LoungeMessageListResponseDto,
  ): void {
    this.activeSession.set(session);
    this.messages.set(messagesPage.data);
    this.hasMoreMessages.set(messagesPage.meta.hasMore);
    this.oldestMessageCursor.set(messagesPage.meta.nextCursor);
    this.messagesTotalItems.set(messagesPage.meta.totalItems);
    this.latestMessageAnchorSeq.update((seq) => seq + 1);
  }

  /** Prepends the next older slice of conversation turns via `oldestMessageCursor`. */
  public async loadOlderMessages(): Promise<boolean> {
    if (this.isLoadingOlderMessages() || !this.hasMoreMessages()) {
      return false;
    }
    const cursor = this.oldestMessageCursor();
    if (!cursor) {
      this.hasMoreMessages.set(false);
      return false;
    }
    this.isLoadingOlderMessages.set(true);
    try {
      const page = await this.sessionPort.listMessages({
        limit: LOUNGE_CHAT_PAGE_SIZE,
        cursor,
      });
      this.messages.update((prev) => {
        const existingIds = new Set(prev.map((msg) => msg.id));
        const older = page.data.filter((msg) => !existingIds.has(msg.id));
        return older.length > 0 ? [...older, ...prev] : prev;
      });
      this.hasMoreMessages.set(page.meta.hasMore);
      this.oldestMessageCursor.set(page.meta.nextCursor);
      this.messagesTotalItems.set(page.meta.totalItems);
      return page.data.length > 0;
    } catch (err) {
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
      return false;
    } finally {
      this.isLoadingOlderMessages.set(false);
    }
  }

  /** Submits a new chat turn (text, image, or both) with optimistic echo and rollback on failure. */
  public async sendMessage(
    content: string,
    onReconsentRequired: (requiredVersion?: number) => void,
  ): Promise<void> {
    const session = this.activeSession();
    const pending = this.pendingAttachment();
    if (
      (!content.trim() && !pending) ||
      !session ||
      this.shell.isLoading() ||
      this.isSendingMessage()
    ) {
      return;
    }
    const trimmed = pending
      ? content.trim().slice(0, MAX_LOUNGE_COMPOSER_LENGTH)
      : assertNonEmptyChatMessage(content).slice(0, MAX_LOUNGE_COMPOSER_LENGTH);
    const optimisticId = `optimistic_user_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const optimisticUserMessage: LoungeMessage = {
      id: optimisticId,
      sessionId: session.id,
      uid: session.uid,
      role: 'USER',
      content: trimmed,
      emotion: 'NEUTRAL',
      ...(pending ? { attachmentId: optimisticId } : {}),
      createdAt: new Date().toISOString(),
    };

    this.shell.isLoading.set(true);
    this.isSendingMessage.set(true);
    this.shell.errorMessage.set(null);
    this.composerDraft.set('');
    if (pending) {
      this.clearPendingAttachment(false);
      if (pending.previewUrl) {
        this.optimisticAttachmentUrls.update((prev) => ({
          ...prev,
          [optimisticId]: pending.previewUrl,
        }));
      }
    }
    this.messages.update((prev) => [...prev, optimisticUserMessage]);
    this.latestMessageAnchorSeq.update((seq) => seq + 1);

    try {
      const res = await this.sessionPort.sendMessage(
        { content: trimmed },
        pending?.file,
      );
      this.activeSession.set(res.session);
      if (pending) {
        this.optimisticAttachmentUrls.update((prev) => withoutRecordKey(prev, optimisticId));
        URL.revokeObjectURL(pending.previewUrl);
      }
      this.messages.update((prev) => [
        ...prev.filter((msg) => msg.id !== optimisticId),
        res.userMessage,
        res.assistantMessage,
      ]);
      this.messagesTotalItems.update((count) => Math.max(count + 2, this.messages().length));
      this.latestMessageAnchorSeq.update((seq) => seq + 1);

      const { nextUnlockedCount, nextCatalogTotal } = this.galleryStore.applyUnlockedItem(
        res.unlockedGalleryItem,
      );
      this.accountStore.syncAfterChatTurn(
        nextUnlockedCount,
        nextCatalogTotal,
        res.remainingChatTurns,
        res.subscription,
      );
    } catch (err) {
      this.messages.update((prev) => prev.filter((msg) => msg.id !== optimisticId));
      this.composerDraft.set(trimmed);
      if (pending) {
        this.optimisticAttachmentUrls.update((prev) => withoutRecordKey(prev, optimisticId));
        this.pendingAttachment.set(pending);
      }
      if (isReconsentRequiredError(err)) {
        onReconsentRequired(err.requiredDisclaimerVersion);
        return;
      }
      this.shell.errorMessage.set(this.shell.mapUiError(err, 'errorGeneric'));
    } finally {
      this.isSendingMessage.set(false);
      this.shell.isLoading.set(false);
    }
  }

  /** Resets all chat session history, staged attachments, cursor state, and composer draft on logout or deletion. */
  public reset(): void {
    this.clearPendingAttachment(true);
    for (const url of Object.values(this.optimisticAttachmentUrls())) {
      URL.revokeObjectURL(url);
    }
    this.optimisticAttachmentUrls.set({});
    this.activeSession.set(null);
    this.messages.set([]);
    this.isLoadingOlderMessages.set(false);
    this.isSendingMessage.set(false);
    this.hasMoreMessages.set(false);
    this.oldestMessageCursor.set(null);
    this.messagesTotalItems.set(0);
    this.latestMessageAnchorSeq.set(0);
    this.composerDraft.set('');
  }
}
