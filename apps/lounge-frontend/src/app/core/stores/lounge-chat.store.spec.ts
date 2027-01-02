import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LoungeSendMessageResponseDto } from '@rebecca/types';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeAttachmentPort } from '../ports/lounge-attachment.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeGalleryPort } from '../ports/lounge-gallery.port';
import { LoungeSessionPort } from '../ports/lounge-session.port';
import { LoungeAttachmentBlobCacheService } from '../services/lounge-attachment-blob-cache.service';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticGalleryItem,
  createSyntheticMessage,
  createSyntheticSession,
} from '../../testing/lounge-test-fixtures.helpers';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeChatStore } from './lounge-chat.store';
import { LoungeGalleryStore } from './lounge-gallery.store';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeChatStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeChatStore;
  let shell: LoungeShellStore;
  let accountStore: LoungeAccountOptionsStore;
  let galleryStore: LoungeGalleryStore;

  beforeEach(() => {
    fakeBff = new InMemoryLoungeBffFake();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        { provide: LoungeSessionPort, useValue: fakeBff },
        { provide: LoungeGalleryPort, useValue: fakeBff },
        { provide: LoungeAttachmentPort, useValue: fakeBff },
        { provide: LoungeAuthService, useValue: { configure: jest.fn() } },
      ],
    });
    store = TestBed.inject(LoungeChatStore);
    shell = TestBed.inject(LoungeShellStore);
    accountStore = TestBed.inject(LoungeAccountOptionsStore);
    galleryStore = TestBed.inject(LoungeGalleryStore);
    accountStore.applyHydratedSummary(createSyntheticAccountSummary(), 2);
    store.hydrateInitialChat(createSyntheticSession(), {
      data: [createSyntheticMessage({ id: 'msg_001' })],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('ignores blank send when no attachment is staged', async () => {
    const sendSpy = jest.spyOn(fakeBff, 'sendMessage');
    await store.sendMessage('   ', jest.fn());
    expect(sendSpy).not.toHaveBeenCalled();
    expect(store.messages()).toHaveLength(1);
  });

  it('replaces optimistic message with authoritative response on send success', async () => {
    let resolveSend!: (res: LoungeSendMessageResponseDto) => void;
    jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(
      new Promise<LoungeSendMessageResponseDto>((resolve) => {
        resolveSend = resolve;
      }),
    );

    store.composerDraft.set('今夜も楽しみにしてるよ');
    const pending = store.sendMessage('今夜も楽しみにしてるよ', jest.fn());
    expect(store.composerDraft()).toBe('');
    expect(store.isSendingMessage()).toBe(true);
    expect(store.messages()).toHaveLength(2);
    expect(store.messages()[1].id.startsWith('optimistic_user_')).toBe(true);

    resolveSend({
      session: createSyntheticSession({ messageCount: 3 }),
      userMessage: createSyntheticMessage({ id: 'msg_u2', role: 'USER', content: '今夜も楽しみにしてるよ' }),
      assistantMessage: createSyntheticMessage({ id: 'msg_a2', role: 'ASSISTANT', content: '待ってたよ！' }),
      remainingChatTurns: 39,
    });
    await pending;

    expect(store.isSendingMessage()).toBe(false);
    expect(store.messages().map((m) => m.id)).toEqual(['msg_001', 'msg_u2', 'msg_a2']);
  });

  it('rolls back optimistic bubble and restores draft and pending attachment on failure', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:test/att-1');
    URL.revokeObjectURL = jest.fn();
    try {
      const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'sketch.png', {
        type: 'image/png',
      });
      store.setPendingAttachment(file);
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(new LoungeClientApiError(413, 'Too big', 'ATTACHMENT_TOO_LARGE'));

      await store.sendMessage('draft text', jest.fn());
      expect(store.messages().map((m) => m.id)).toEqual(['msg_001']);
      expect(store.composerDraft()).toBe('draft text');
      expect(store.pendingAttachment()?.name).toBe('sketch.png');
      expect(shell.errorMessage()).toBe(shell.t('errorAttachmentTooLarge'));
      expect(store.retryableSendError()).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('invokes onReconsentRequired and preserves draft on mid-session 428/reconsent error', async () => {
    const onReconsent = jest.fn();
    jest.spyOn(fakeBff, 'sendMessage').mockRejectedValueOnce({
      code: 'DISCLAIMER_RECONSENT_REQUIRED',
      requiredDisclaimerVersion: 2,
    });

    await store.sendMessage('preserved draft', onReconsent);
    expect(onReconsent).toHaveBeenCalledWith(2);
    expect(store.composerDraft()).toBe('preserved draft');
    expect(shell.errorMessage()).toBeNull();
  });

  it('reconciles server-persisted turns on status-0 disconnect and releases Screen Wake Lock', async () => {
    const releaseSpy = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const requestSpy = jest
      .fn<Promise<{ release: () => Promise<void> }>, [string]>()
      .mockResolvedValue({ release: releaseSpy });
    const origWakeLock = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestSpy },
      configurable: true,
    });
    try {
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(new LoungeClientApiError(0, 'Network request failed'));
      jest.spyOn(fakeBff, 'listMessages').mockResolvedValueOnce({
        data: [
          createSyntheticMessage({ id: 'msg_001' }),
          createSyntheticMessage({ id: 'u_rec_1', role: 'USER', content: 'Lunch?' }),
          createSyntheticMessage({ id: 'a_rec_1', role: 'ASSISTANT', content: '650 kcal!' }),
        ],
        meta: { currentPage: 1, limit: 20, totalItems: 3, totalPages: 1, nextCursor: null, hasMore: false },
      });

      await store.sendMessage('Lunch?', jest.fn());
      expect(requestSpy).toHaveBeenCalledWith('screen');
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(shell.errorMessage()).toBeNull();
      expect(store.messages().map((m) => m.id)).toEqual(['msg_001', 'u_rec_1', 'a_rec_1']);
      expect(store.messagesTotalItems()).toBe(3);
    } finally {
      if (origWakeLock) {
        Object.defineProperty(navigator, 'wakeLock', origWakeLock);
      } else {
        delete (navigator as unknown as Record<string, unknown>)['wakeLock'];
      }
    }
  });

  it('rolls back draft on status-0 disconnect when bounded reconcile finds no persisted turn', async () => {
    jest.useFakeTimers();
    try {
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(new LoungeClientApiError(0, 'Network request failed'));
      jest.spyOn(fakeBff, 'listMessages').mockResolvedValue({
        data: [createSyntheticMessage({ id: 'msg_001' })],
        meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
      });

      const pending = store.sendMessage('Lost before server', jest.fn());
      await jest.advanceTimersByTimeAsync(10_000);
      await pending;

      expect(store.composerDraft()).toBe('Lost before server');
      expect(store.messages().map((m) => m.id)).toEqual(['msg_001']);
      expect(shell.errorMessage()).toBeNull();
      expect(store.retryableSendError()).toBe(shell.t('errorNetwork'));
    } finally {
      jest.useRealTimers();
    }
  });

  it('handles upward cursor loading guards, deduplication, and error propagation', async () => {
    expect(await store.loadOlderMessages()).toBe(false);

    store.hasMoreMessages.set(true);
    store.oldestMessageCursor.set(null);
    expect(await store.loadOlderMessages()).toBe(false);
    expect(store.hasMoreMessages()).toBe(false);

    store.hasMoreMessages.set(true);
    store.oldestMessageCursor.set('msg_001');
    jest.spyOn(fakeBff, 'listMessages').mockResolvedValueOnce({
      data: [createSyntheticMessage({ id: 'msg_000' }), createSyntheticMessage({ id: 'msg_001' })],
      meta: { currentPage: 2, limit: 20, totalItems: 2, totalPages: 2, nextCursor: null, hasMore: false },
    });
    expect(await store.loadOlderMessages()).toBe(true);
    expect(store.messages().map((m) => m.id)).toEqual(['msg_000', 'msg_001']);

    fakeBff.shouldFailListMessages = true;
    store.hasMoreMessages.set(true);
    store.oldestMessageCursor.set('msg_000');
    expect(await store.loadOlderMessages()).toBe(false);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
    expect(store.isLoadingOlderMessages()).toBe(false);
  });

  it('syncs latest chat messages silently on resume after cooldown and revokes object URLs on reset', async () => {
    jest.spyOn(fakeBff, 'listMessages').mockResolvedValueOnce({
      data: [createSyntheticMessage({ id: 'u_resume_1', role: 'USER' })],
      meta: { currentPage: 1, limit: 20, totalItems: 2, totalPages: 1, nextCursor: null, hasMore: false },
    });
    await store.syncLatestMessagesOnResume(Date.now() + 5_000);
    expect(store.messages().map((m) => m.id)).toEqual(['msg_001', 'u_resume_1']);

    const revokeSpy = jest.spyOn(URL, 'revokeObjectURL');
    store.optimisticAttachmentUrls.set({ opt_1: 'blob:test/opt-1' });
    store.reset();
    expect(revokeSpy).toHaveBeenCalledWith('blob:test/opt-1');
    expect(store.messages()).toEqual([]);
    expect(store.activeSession()).toBeNull();
    expect(store.composerDraft()).toBe('');
  });

  it('waits for document visibility before reconciling status-0 send disconnect on hidden mobile tabs', async () => {
    const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(new LoungeClientApiError(0, 'Network request failed'));
      const listSpy = jest.spyOn(fakeBff, 'listMessages').mockResolvedValueOnce({
        data: [
          createSyntheticMessage({ id: 'msg_001' }),
          createSyntheticMessage({ id: 'u_wake_1', role: 'USER', content: 'Wake test' }),
        ],
        meta: { currentPage: 1, limit: 20, totalItems: 2, totalPages: 1, nextCursor: null, hasMore: false },
      });

      const pending = store.sendMessage('Wake test', jest.fn());
      await Promise.resolve();
      expect(listSpy).not.toHaveBeenCalled();

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await pending;

      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(store.messages().map((m) => m.id)).toEqual(['msg_001', 'u_wake_1']);
    } finally {
      if (origVis) {
        Object.defineProperty(document, 'visibilityState', origVis);
      } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
      }
    }
  });

  it('discards stale sendMessage resolution after reset() and swallows transient resume-sync errors', async () => {
    let resolveSend!: (res: LoungeSendMessageResponseDto) => void;
    jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(
      new Promise<LoungeSendMessageResponseDto>((resolve) => {
        resolveSend = resolve;
      }),
    );

    const pending = store.sendMessage('Before logout', jest.fn());
    store.reset();
    resolveSend({
      session: createSyntheticSession(),
      userMessage: createSyntheticMessage({ id: 'u_stale', role: 'USER' }),
      assistantMessage: createSyntheticMessage({ id: 'a_stale', role: 'ASSISTANT' }),
      remainingChatTurns: 39,
    });
    await pending;
    expect(store.messages()).toEqual([]);

    store.hydrateInitialChat(createSyntheticSession(), {
      data: [createSyntheticMessage({ id: 'msg_001' })],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });
    fakeBff.shouldFailListMessages = true;
    await store.syncLatestMessagesOnResume(Date.now() + 5_000);
    expect(shell.errorMessage()).toBeNull();
  });

  it('guards openDeleteMessageModal against optimistic, assistant, deleted, and suspended messages', () => {
    store.openDeleteMessageModal(createSyntheticMessage({ id: 'optimistic_user_123', role: 'USER' }));
    expect(store.pendingDeleteMessage()).toBeNull();

    store.openDeleteMessageModal(createSyntheticMessage({ id: 'msg_asst_1', role: 'ASSISTANT' }));
    expect(store.pendingDeleteMessage()).toBeNull();

    store.openDeleteMessageModal(
      createSyntheticMessage({
        id: 'msg_del_1',
        role: 'USER',
        content: '',
        deletedAt: '2026-12-27T00:00:00.000Z',
      }),
    );
    expect(store.pendingDeleteMessage()).toBeNull();

    accountStore.applyHydratedSummary(
      createSyntheticAccountSummary({
        user: { ...createSyntheticAccountSummary().user, status: 'SUSPENDED' },
      }),
      2,
    );
    store.openDeleteMessageModal(createSyntheticMessage({ id: 'msg_001', role: 'USER' }));
    expect(store.pendingDeleteMessage()).toBeNull();
  });

  it('deletes a message, invalidates attachment cache only after success, and does not bump scroll anchor', async () => {
    const cache = TestBed.inject(LoungeAttachmentBlobCacheService);
    const invalidateSpy = jest.spyOn(cache, 'invalidate');
    const targetMsg = createSyntheticMessage({
      id: 'msg_with_att',
      role: 'USER',
      content: 'Oops wrong photo',
      attachmentId: 'att_oops_1',
    });
    const tombstone = createSyntheticMessage({
      id: 'msg_with_att',
      role: 'USER',
      content: '',
      emotion: 'NEUTRAL',
      deletedAt: '2026-12-27T01:00:00.000Z',
    });
    store.hydrateInitialChat(createSyntheticSession(), {
      data: [targetMsg, createSyntheticMessage({ id: 'msg_reply', role: 'ASSISTANT', content: 'Hi' })],
      meta: { currentPage: 1, limit: 20, totalItems: 2, totalPages: 1, nextCursor: null, hasMore: false },
    });
    const anchorBefore = store.latestMessageAnchorSeq();

    store.openDeleteMessageModal(targetMsg);
    expect(store.pendingDeleteMessage()?.id).toBe('msg_with_att');

    let resolveDelete!: (res: typeof tombstone) => void;
    jest.spyOn(fakeBff, 'deleteMessage').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelete = resolve;
      }),
    );

    const deletePromise = store.confirmDeleteMessage();
    expect(store.deletingMessageId()).toBe('msg_with_att');
    // Closing modal and sending messages are locked while deletion is in flight.
    store.closeDeleteMessageModal();
    expect(store.pendingDeleteMessage()?.id).toBe('msg_with_att');
    const sendSpy = jest.spyOn(fakeBff, 'sendMessage');
    await store.sendMessage('blocked while deleting', jest.fn());
    expect(sendSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();

    resolveDelete(tombstone);
    expect(await deletePromise).toBe(true);
    expect(store.deletingMessageId()).toBeNull();
    expect(store.pendingDeleteMessage()).toBeNull();
    expect(store.messages()[0]).toEqual(tombstone);
    expect(store.latestMessageAnchorSeq()).toBe(anchorBefore);
    expect(invalidateSpy).toHaveBeenCalledWith('att_oops_1');
    expect(store.messageDeletedNotice()).toBe(shell.t('deleteMessageSuccessToast'));
  });

  it('keeps delete modal open with inline error and preserves local state when DELETE fails', async () => {
    const cache = TestBed.inject(LoungeAttachmentBlobCacheService);
    const invalidateSpy = jest.spyOn(cache, 'invalidate');
    const targetMsg = createSyntheticMessage({
      id: 'msg_fail_del',
      role: 'USER',
      content: 'Keep me on error',
      attachmentId: 'att_keep_err',
    });
    store.hydrateInitialChat(createSyntheticSession(), {
      data: [targetMsg],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });
    jest
      .spyOn(fakeBff, 'deleteMessage')
      .mockRejectedValueOnce(new LoungeClientApiError(409, 'Turn active', 'TURN_IN_PROGRESS'));

    store.openDeleteMessageModal(targetMsg);
    expect(await store.confirmDeleteMessage()).toBe(false);
    expect(store.pendingDeleteMessage()?.id).toBe('msg_fail_del');
    expect(store.deleteMessageError()).toBe(shell.t('errorTurnInProgress'));
    expect(store.messages()[0]).toEqual(targetMsg);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('detects deletedAt and attachmentId diffs on overlapping IDs during resume sync without scrolling to bottom', async () => {
    const cache = TestBed.inject(LoungeAttachmentBlobCacheService);
    const invalidateSpy = jest.spyOn(cache, 'invalidate');
    const localMsg = createSyntheticMessage({
      id: 'msg_overlap',
      role: 'USER',
      content: 'Deleted in another tab',
      attachmentId: 'att_other_tab',
    });
    store.hydrateInitialChat(createSyntheticSession(), {
      data: [localMsg],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });
    const anchorBefore = store.latestMessageAnchorSeq();

    const serverTombstone = createSyntheticMessage({
      id: 'msg_overlap',
      role: 'USER',
      content: '',
      emotion: 'NEUTRAL',
      deletedAt: '2026-12-27T02:00:00.000Z',
    });
    jest.spyOn(fakeBff, 'listMessages').mockResolvedValueOnce({
      data: [serverTombstone],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });

    await store.syncLatestMessagesOnResume(Date.now() + 5_000);
    expect(store.messages()[0]).toEqual(serverTombstone);
    expect(store.latestMessageAnchorSeq()).toBe(anchorBefore);
    expect(invalidateSpy).toHaveBeenCalledWith('att_other_tab');
  });

  it('sets retryableSendError on HTTP 503 preserving draft and attachment, and clears on retry or dismiss', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:test/att-503');
    URL.revokeObjectURL = jest.fn();
    try {
      const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'photo.png', {
        type: 'image/png',
      });
      store.setPendingAttachment(file);
      store.composerDraft.set('keep me safe');
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(
          new LoungeClientApiError(503, 'AI overloaded', 'AI_TEMPORARILY_UNAVAILABLE'),
        );

      await store.sendMessage('keep me safe', jest.fn());
      expect(store.composerDraft()).toBe('keep me safe');
      expect(store.pendingAttachment()?.name).toBe('photo.png');
      expect(store.retryableSendError()).toBe(shell.t('errorAiTemporarilyUnavailable'));
      expect(shell.errorMessage()).toBeNull();

      store.dismissRetryableSendError();
      expect(store.retryableSendError()).toBeNull();

      // Re-trigger and confirm next send start clears retryableSendError automatically.
      jest
        .spyOn(fakeBff, 'sendMessage')
        .mockRejectedValueOnce(new LoungeClientApiError(503, 'Still busy'));
      await store.sendMessage('keep me safe', jest.fn());
      expect(store.retryableSendError()).toBe(shell.t('errorAiTemporarilyUnavailable'));

      jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
        session: createSyntheticSession({ messageCount: 3 }),
        userMessage: createSyntheticMessage({ id: 'u_ok', role: 'USER', content: 'keep me safe' }),
        assistantMessage: createSyntheticMessage({ id: 'a_ok', role: 'ASSISTANT', content: 'Back!' }),
        remainingChatTurns: 39,
      });
      await store.sendMessage('keep me safe', jest.fn());
      expect(store.retryableSendError()).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('tracks transient crisis support directives by assistant message ID and clears on dismiss/hydrate/reset', async () => {
    store.hydrateInitialChat(createSyntheticSession({ messageCount: 1 }), {
      data: [],
      meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
    });

    jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
      session: createSyntheticSession({ messageCount: 3 }),
      userMessage: createSyntheticMessage({ id: 'u_crisis', role: 'USER', content: 'crisis msg' }),
      assistantMessage: createSyntheticMessage({ id: 'a_crisis', role: 'ASSISTANT', content: 'care reply' }),
      remainingChatTurns: 38,
      supportResource: { show: true, tier: 'crisis', regionHint: 'JP' },
    });
    await store.sendMessage('crisis msg', jest.fn());
    expect(store.supportResourcesByMessageId()['a_crisis']).toEqual({
      show: true,
      tier: 'crisis',
      regionHint: 'JP',
    });

    store.dismissSupportResource('a_crisis');
    expect(store.supportResourcesByMessageId()['a_crisis']).toBeUndefined();

    jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
      session: createSyntheticSession({ messageCount: 5 }),
      userMessage: createSyntheticMessage({ id: 'u_crisis_2', role: 'USER', content: 'crisis msg 2' }),
      assistantMessage: createSyntheticMessage({ id: 'a_crisis_2', role: 'ASSISTANT', content: 'care reply 2' }),
      remainingChatTurns: 37,
      supportResource: { show: true, tier: 'crisis', regionHint: 'US' },
    });
    await store.sendMessage('crisis msg 2', jest.fn());
    expect(store.supportResourcesByMessageId()['a_crisis_2']?.regionHint).toBe('US');

    store.hydrateInitialChat(createSyntheticSession({ messageCount: 5 }), {
      data: [],
      meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
    });
    expect(store.supportResourcesByMessageId()).toEqual({});

    jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
      session: createSyntheticSession({ messageCount: 7 }),
      userMessage: createSyntheticMessage({ id: 'u_crisis_3', role: 'USER', content: 'crisis msg 3' }),
      assistantMessage: createSyntheticMessage({ id: 'a_crisis_3', role: 'ASSISTANT', content: 'care reply 3' }),
      remainingChatTurns: 36,
      supportResource: { show: true, tier: 'crisis', regionHint: 'GLOBAL' },
    });
    await store.sendMessage('crisis msg 3', jest.fn());
    store.reset();
    expect(store.supportResourcesByMessageId()).toEqual({});
  });

  it('forwards authoritative unlock payload and messageId into gallery and account stores only on first-time unlock', async () => {
    galleryStore.hydrateInitialGallery(
      {
        data: [createSyntheticGalleryItem({ id: 'u1_img_1', assetId: 'img_1', unlocked: true })],
        meta: { currentPage: 1, limit: 12, totalItems: 15, totalPages: 2, nextCursor: null, hasMore: true },
        summary: { unlockedCount: 12, totalCount: 15 },
      },
      15,
    );
    accountStore.syncGalleryTotals(12, 15);
    const applySpy = jest.spyOn(galleryStore, 'applyUnlockedItem');
    const syncAccountSpy = jest.spyOn(accountStore, 'syncAfterChatTurn');

    const unlockedItem = createSyntheticGalleryItem({
      id: 'u1_img_14',
      assetId: 'img_14',
      unlocked: true,
    });
    jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
      session: createSyntheticSession({ messageCount: 3 }),
      userMessage: createSyntheticMessage({ id: 'u_unlock', role: 'USER', content: 'show me' }),
      assistantMessage: createSyntheticMessage({
        id: 'a_unlock',
        role: 'ASSISTANT',
        content: 'here!',
        imageAssetId: 'img_14',
      }),
      remainingChatTurns: 39,
      unlockedGalleryItem: unlockedItem,
      galleryUnlockedCount: 14,
    });

    await store.sendMessage('show me', jest.fn());
    expect(applySpy).toHaveBeenCalledWith(unlockedItem, 14, 'a_unlock');
    expect(syncAccountSpy).toHaveBeenCalledWith(14, 15, 39, undefined);
    expect(galleryStore.galleryUnlockedCount()).toBe(14);
    expect(accountStore.accountSummary()?.unlockedGalleryCount).toBe(14);
    expect(galleryStore.isNewlyUnlockedMessage('a_unlock')).toBe(true);

    jest.spyOn(fakeBff, 'sendMessage').mockResolvedValueOnce({
      session: createSyntheticSession({ messageCount: 5 }),
      userMessage: createSyntheticMessage({ id: 'u_repeat', role: 'USER', content: 'again' }),
      assistantMessage: createSyntheticMessage({
        id: 'a_repeat',
        role: 'ASSISTANT',
        content: 'same pic!',
        imageAssetId: 'img_14',
      }),
      remainingChatTurns: 38,
    });

    await store.sendMessage('again', jest.fn());
    expect(applySpy).toHaveBeenCalledWith(undefined, undefined, 'a_repeat');
    expect(syncAccountSpy).toHaveBeenCalledWith(14, 15, 38, undefined);
    expect(galleryStore.galleryUnlockedCount()).toBe(14);
    expect(accountStore.accountSummary()?.unlockedGalleryCount).toBe(14);
    expect(galleryStore.isNewlyUnlockedMessage('a_repeat')).toBe(false);
  });
});
