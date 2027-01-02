import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED,
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungeSession,
  LoungeSupportResourceDirective,
} from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeSessionPort } from '../ports/lounge-session.port';
import { LoungeAttachmentBlobCacheService } from '../services/lounge-attachment-blob-cache.service';
import { assertNonEmptyChatMessage } from '../validators/lounge-business.validator';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeGalleryStore } from './lounge-gallery.store';
import { LoungeShellStore } from './lounge-shell.store';

/** Fixed page size for upward chat history pagination (`desc` windowing). */
export const LOUNGE_CHAT_PAGE_SIZE = 20;

/** Maximum allowed composer character count enforced on client and backend. */
export const MAX_LOUNGE_COMPOSER_LENGTH = 1500;

/** Minimum interval between routine tab-visibility chat history syncs on mobile wake-up. */
export const LOUNGE_CHAT_RESUME_SYNC_COOLDOWN_MS = 3_000;

/** Bounded retry delays (ms) when reconciling an interrupted send after mobile sleep/disconnect. */
const INTERRUPTED_SEND_RECONCILE_DELAYS_MS: readonly number[] = [0, 1500, 2000, 2500];

const DISCLAIMER_RECONSENT_REQUIRED_CODE: typeof LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED =
  'DISCLAIMER_RECONSENT_REQUIRED';

interface ScreenWakeLockSentinelLike {
  release(): Promise<void>;
}

interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    request(type: 'screen'): Promise<ScreenWakeLockSentinelLike>;
  };
}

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

function isTransientNetworkDisconnectError(err: unknown): boolean {
  return err instanceof LoungeClientApiError && err.statusCode === 0;
}

function isRetryableSendError(err: unknown): boolean {
  return (
    err instanceof LoungeClientApiError &&
    (err.statusCode === 0 ||
      err.statusCode === 503 ||
      err.code === 'AI_TEMPORARILY_UNAVAILABLE')
  );
}

function mergeLatestMessages(
  current: readonly LoungeMessage[],
  latestPage: readonly LoungeMessage[],
  optimisticIdToDrop?: string,
): readonly LoungeMessage[] {
  const latestIds = new Set(latestPage.map((msg) => msg.id));
  const preservedOlder = current.filter(
    (msg) => msg.id !== optimisticIdToDrop && !latestIds.has(msg.id),
  );
  return [...preservedOlder, ...latestPage];
}

async function acquireScreenWakeLock(): Promise<ScreenWakeLockSentinelLike | null> {
  if (typeof navigator === 'undefined') {
    return null;
  }
  const nav = navigator as NavigatorWithWakeLock;
  if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
    return null;
  }
  try {
    return await nav.wakeLock.request('screen');
  } catch {
    // Wake Lock rejection (hidden tab, battery saver, or unsupported platform) is non-fatal.
    return null;
  }
}

function createVisibleWaiter(): { readonly promise: Promise<void>; readonly cancel: () => void } {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    return { promise: Promise.resolve(), cancel: () => undefined };
  }
  let cleanup: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        cleanup();
      }
    };
    cleanup = (): void => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resolve();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
  });
  return { promise, cancel: cleanup };
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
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
  private readonly attachmentBlobCache = inject(LoungeAttachmentBlobCacheService);

  private resetSeq = 0;
  private lastMessagesSyncAtMs = 0;
  private resumeSyncPromise: Promise<void> | null = null;
  private cancelPendingVisibleWait: (() => void) | null = null;

  public readonly activeSession = signal<LoungeSession | null>(null);
  public readonly messages = signal<readonly LoungeMessage[]>([]);
  public readonly isLoadingOlderMessages = signal<boolean>(false);
  public readonly isSendingMessage = signal<boolean>(false);
  public readonly deletingMessageId = signal<string | null>(null);
  public readonly pendingDeleteMessage = signal<LoungeMessage | null>(null);
  public readonly deleteMessageError = signal<string | null>(null);
  public readonly messageDeletedNotice = signal<string | null>(null);
  public readonly retryableSendError = signal<string | null>(null);
  public readonly hasMoreMessages = signal<boolean>(false);
  public readonly oldestMessageCursor = signal<string | null>(null);
  public readonly messagesTotalItems = signal<number>(0);
  public readonly latestMessageAnchorSeq = signal<number>(0);
  public readonly composerDraft = signal<string>('');
  public readonly pendingAttachment = signal<LoungePendingAttachment | null>(null);
  public readonly optimisticAttachmentUrls = signal<Readonly<Record<string, string>>>({});
  /** Ephemeral per-turn crisis support directives keyed by assistant message ID (never persisted). */
  public readonly supportResourcesByMessageId = signal<
    Readonly<Record<string, LoungeSupportResourceDirective>>
  >({});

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
    this.supportResourcesByMessageId.set({});
    this.lastMessagesSyncAtMs = Date.now();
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

  /**
   * Submits a new chat turn (text, image, or both) with optimistic echo, temporary Screen Wake Lock
   * during AI generation, server reconciliation on mobile sleep/network disconnects (`status === 0`),
   * and deterministic rollback on confirmed failures.
   */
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
      this.isSendingMessage() ||
      this.deletingMessageId() !== null
    ) {
      return;
    }
    const currentResetSeq = this.resetSeq;
    const baselineServerIds = new Set(this.messages().map((msg) => msg.id));
    const previousTotalItems = this.messagesTotalItems();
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
    this.retryableSendError.set(null);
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

    const wakeLock = await acquireScreenWakeLock();
    try {
      const res = await this.sessionPort.sendMessage(
        { content: trimmed },
        pending?.file,
      );
      if (currentResetSeq !== this.resetSeq) {
        if (pending) {
          URL.revokeObjectURL(pending.previewUrl);
        }
        return;
      }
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
      if (res.supportResource?.show) {
        const supportResource = res.supportResource;
        this.supportResourcesByMessageId.update((prev) => ({
          ...prev,
          [res.assistantMessage.id]: supportResource,
        }));
      }
      this.messagesTotalItems.update((count) => Math.max(count + 2, this.messages().length));
      this.latestMessageAnchorSeq.update((seq) => seq + 1);
      this.lastMessagesSyncAtMs = Date.now();

      const { nextUnlockedCount, nextCatalogTotal } = this.galleryStore.applyUnlockedItem(
        res.unlockedGalleryItem,
        res.galleryUnlockedCount,
        res.assistantMessage.id,
      );
      this.accountStore.syncAfterChatTurn(
        nextUnlockedCount,
        nextCatalogTotal,
        res.remainingChatTurns,
        res.subscription,
      );
    } catch (err) {
      if (currentResetSeq !== this.resetSeq) {
        if (pending) {
          URL.revokeObjectURL(pending.previewUrl);
        }
        return;
      }
      if (isTransientNetworkDisconnectError(err)) {
        const reconciled = await this.reconcileInterruptedSend({
          currentResetSeq,
          optimisticId,
          pending,
          baselineServerIds,
          previousTotalItems,
        });
        if (reconciled || currentResetSeq !== this.resetSeq) {
          return;
        }
      }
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
      const uiError = this.shell.mapUiError(err, 'errorGeneric');
      if (isRetryableSendError(err)) {
        this.shell.errorMessage.set(null);
        this.retryableSendError.set(uiError);
      } else {
        this.shell.errorMessage.set(uiError);
      }
    } finally {
      void wakeLock?.release().catch(() => undefined);
      if (currentResetSeq === this.resetSeq) {
        this.isSendingMessage.set(false);
        this.shell.isLoading.set(false);
      }
    }
  }

  /** Opens the destructive confirmation dialog for an owned, persisted, non-deleted `USER` message. */
  public openDeleteMessageModal(message: LoungeMessage): void {
    const userStatus = this.accountStore.accountSummary()?.user.status;
    if (
      message.role !== 'USER' ||
      message.deletedAt !== undefined ||
      message.id.startsWith('optimistic_user_') ||
      userStatus === 'SUSPENDED' ||
      this.isSendingMessage() ||
      this.deletingMessageId() !== null
    ) {
      return;
    }
    this.deleteMessageError.set(null);
    this.pendingDeleteMessage.set(message);
  }

  /** Closes the delete-message dialog unless the deletion request is currently in flight. */
  public closeDeleteMessageModal(): void {
    if (this.deletingMessageId() !== null) {
      return;
    }
    this.deleteMessageError.set(null);
    this.pendingDeleteMessage.set(null);
  }

  /** Clears the polite message-deleted completion toast notice. */
  public dismissMessageDeletedNotice(): void {
    this.messageDeletedNotice.set(null);
  }

  /** Clears the inline retry recovery banner shown above the composer after 503/network send errors. */
  public dismissRetryableSendError(): void {
    this.retryableSendError.set(null);
  }

  /** Dismisses the transient inline crisis support card attached to an assistant message. */
  public dismissSupportResource(messageId: string): void {
    this.supportResourcesByMessageId.update((prev) => {
      if (!(messageId in prev)) {
        return prev;
      }
      return Object.fromEntries(Object.entries(prev).filter(([entryKey]) => entryKey !== messageId));
    });
  }

  /**
   * Executes `DELETE /session/messages/:messageId`, replaces the local message with the returned
   * content-free tombstone without jumping scroll position, and invalidates attachment blob cache
   * strictly after the BFF confirms deletion. Keeps the dialog open with an inline error on failure.
   */
  public async confirmDeleteMessage(): Promise<boolean> {
    const target = this.pendingDeleteMessage();
    if (!target || this.deletingMessageId() !== null || this.isSendingMessage()) {
      return false;
    }
    const previousAttachmentId = target.attachmentId;
    const currentResetSeq = this.resetSeq;
    this.deletingMessageId.set(target.id);
    this.deleteMessageError.set(null);

    try {
      const tombstone = await this.sessionPort.deleteMessage(target.id);
      if (currentResetSeq !== this.resetSeq) {
        return false;
      }
      this.messages.update((prev) =>
        prev.map((msg) => (msg.id === target.id ? tombstone : msg)),
      );
      if (previousAttachmentId) {
        this.attachmentBlobCache.invalidate(previousAttachmentId);
      }
      this.pendingDeleteMessage.set(null);
      this.messageDeletedNotice.set(this.shell.t('deleteMessageSuccessToast'));
      this.lastMessagesSyncAtMs = Date.now();
      return true;
    } catch (err) {
      if (currentResetSeq !== this.resetSeq) {
        return false;
      }
      this.deleteMessageError.set(this.shell.mapUiError(err, 'errorGeneric'));
      return false;
    } finally {
      if (currentResetSeq === this.resetSeq) {
        this.deletingMessageId.set(null);
      }
    }
  }

  /**
   * Silently reconciles the latest chat messages when returning from mobile sleep or a background
   * browser tab after the short cooldown elapses, preventing stale chat state without error toasts.
   */
  public async syncLatestMessagesOnResume(nowMs = Date.now()): Promise<void> {
    if (
      !this.activeSession() ||
      this.isSendingMessage() ||
      this.deletingMessageId() !== null ||
      this.isLoadingOlderMessages() ||
      nowMs - this.lastMessagesSyncAtMs < LOUNGE_CHAT_RESUME_SYNC_COOLDOWN_MS
    ) {
      return;
    }
    if (this.resumeSyncPromise) {
      return this.resumeSyncPromise;
    }
    const currentResetSeq = this.resetSeq;
    const run = (async () => {
      try {
        const [latestSession, latestPage] = await Promise.all([
          this.sessionPort.getSession(),
          this.sessionPort.listMessages({ limit: LOUNGE_CHAT_PAGE_SIZE }),
        ]);
        if (
          currentResetSeq !== this.resetSeq ||
          !this.activeSession() ||
          this.isSendingMessage() ||
          this.deletingMessageId() !== null
        ) {
          return;
        }
        this.lastMessagesSyncAtMs = Date.now();
        const currentMessages = this.messages();
        const currentById = new Map(currentMessages.map((msg) => [msg.id, msg]));
        const removedAttachmentIds: string[] = [];
        let hasOverlapDiff = false;
        for (const serverMsg of latestPage.data) {
          const localMsg = currentById.get(serverMsg.id);
          if (!localMsg) {
            continue;
          }
          if (
            localMsg.deletedAt !== serverMsg.deletedAt ||
            localMsg.attachmentId !== serverMsg.attachmentId
          ) {
            hasOverlapDiff = true;
            if (localMsg.attachmentId && localMsg.attachmentId !== serverMsg.attachmentId) {
              removedAttachmentIds.push(localMsg.attachmentId);
            }
          }
        }
        const currentLatestId = currentMessages[currentMessages.length - 1]?.id;
        const serverLatestId = latestPage.data[latestPage.data.length - 1]?.id;
        const hasNewTurns =
          latestPage.meta.totalItems !== this.messagesTotalItems() ||
          serverLatestId !== currentLatestId;
        if (hasNewTurns || hasOverlapDiff) {
          this.applySyncedLatestPage(latestSession, latestPage, undefined, hasNewTurns);
          for (const attachmentId of removedAttachmentIds) {
            this.attachmentBlobCache.invalidate(attachmentId);
          }
        }
      } catch {
        // Fault-isolation: silent background chat sync never surfaces error toasts or interrupts typing.
      } finally {
        if (currentResetSeq === this.resetSeq) {
          this.resumeSyncPromise = null;
        }
      }
    })();
    this.resumeSyncPromise = run;
    return run;
  }

  /**
   * Resets all chat session history, staged attachments, cursor state, and composer draft on logout or deletion.
   */
  public reset(): void {
    this.resetSeq += 1;
    this.lastMessagesSyncAtMs = 0;
    this.resumeSyncPromise = null;
    this.cancelPendingVisibleWait?.();
    this.cancelPendingVisibleWait = null;
    this.clearPendingAttachment(true);
    for (const url of Object.values(this.optimisticAttachmentUrls())) {
      URL.revokeObjectURL(url);
    }
    this.optimisticAttachmentUrls.set({});
    this.supportResourcesByMessageId.set({});
    this.activeSession.set(null);
    this.messages.set([]);
    this.isLoadingOlderMessages.set(false);
    this.isSendingMessage.set(false);
    this.deletingMessageId.set(null);
    this.pendingDeleteMessage.set(null);
    this.deleteMessageError.set(null);
    this.messageDeletedNotice.set(null);
    this.retryableSendError.set(null);
    this.hasMoreMessages.set(false);
    this.oldestMessageCursor.set(null);
    this.messagesTotalItems.set(0);
    this.latestMessageAnchorSeq.set(0);
    this.composerDraft.set('');
  }

  private applySyncedLatestPage(
    latestSession: LoungeSession,
    latestPage: LoungeMessageListResponseDto,
    optimisticIdToDrop?: string,
    shouldAnchorToLatest = true,
  ): void {
    this.activeSession.set(latestSession);
    this.messages.set(mergeLatestMessages(this.messages(), latestPage.data, optimisticIdToDrop));
    this.messagesTotalItems.set(latestPage.meta.totalItems);
    if (shouldAnchorToLatest) {
      this.latestMessageAnchorSeq.update((seq) => seq + 1);
    }
    this.lastMessagesSyncAtMs = Date.now();
    void this.accountStore.refreshSubscriptionSummarySilently();
  }

  private async reconcileInterruptedSend(params: {
    readonly currentResetSeq: number;
    readonly optimisticId: string;
    readonly pending: LoungePendingAttachment | null;
    readonly baselineServerIds: ReadonlySet<string>;
    readonly previousTotalItems: number;
  }): Promise<boolean> {
    const waiter = createVisibleWaiter();
    this.cancelPendingVisibleWait = waiter.cancel;
    try {
      await waiter.promise;
    } finally {
      if (this.cancelPendingVisibleWait === waiter.cancel) {
        this.cancelPendingVisibleWait = null;
      }
    }
    for (const delayMs of INTERRUPTED_SEND_RECONCILE_DELAYS_MS) {
      if (params.currentResetSeq !== this.resetSeq) {
        return false;
      }
      await sleepMs(delayMs);
      if (params.currentResetSeq !== this.resetSeq) {
        return false;
      }
      try {
        const [latestSession, latestPage] = await Promise.all([
          this.sessionPort.getSession(),
          this.sessionPort.listMessages({ limit: LOUNGE_CHAT_PAGE_SIZE }),
        ]);
        if (params.currentResetSeq !== this.resetSeq) {
          return false;
        }
        const hasNewServerTurn =
          latestPage.meta.totalItems > params.previousTotalItems ||
          latestPage.data.some((msg) => !params.baselineServerIds.has(msg.id));
        if (hasNewServerTurn) {
          if (params.pending) {
            this.optimisticAttachmentUrls.update((prev) =>
              withoutRecordKey(prev, params.optimisticId),
            );
            URL.revokeObjectURL(params.pending.previewUrl);
          }
          this.applySyncedLatestPage(latestSession, latestPage, params.optimisticId);
          return true;
        }
      } catch {
        // Mobile radio may still be reconnecting immediately after screen unlock; continue bounded retries.
      }
    }
    return false;
  }
}
