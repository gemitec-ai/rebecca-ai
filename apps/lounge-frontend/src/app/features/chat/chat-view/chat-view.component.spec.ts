import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { LoungeEmotionState, LoungeSendMessageResponseDto } from '@rebecca/types';
import { LoungeClientApiError } from '../../../core/errors/lounge-client.errors';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { MAX_LOUNGE_COMPOSER_LENGTH } from '../../../core/stores/lounge-chat.store';
import {
  InMemoryLoungeBffFake,
  createSyntheticMessage,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { ChatViewComponent } from './chat-view.component';

describe('ChatViewComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<ChatViewComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [ChatViewComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.submitLoginWithX();

    fixture = TestBed.createComponent(ChatViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 1);
    fixture.componentRef.setInput('totalGalleryCount', 2);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('maps every emotion state to its avatar path and falls back for undefined', () => {
    const cmp = fixture.componentInstance;
    const emotions: LoungeEmotionState[] = [
      'NEUTRAL',
      'HAPPY',
      'TEASING',
      'SHY',
      'EXCITED',
      'THOUGHTFUL',
      'SURPRISED',
    ];
    for (const emotion of emotions) {
      expect(cmp.getEmotionAvatarPath(emotion)).toContain(emotion.toLowerCase());
    }
    expect(cmp.getEmotionAvatarPath(undefined)).toBe('assets/avatars/persona_icon.png');
    expect(queryRequired<HTMLImageElement>(fixture, '.from-assistant .ai-chat-avatar').getAttribute('src')).toBe(
      'assets/avatars/persona_surprised.png',
    );
  });

  it('formats midnight as 00:xx (h23) and guards invalid dates or timezones', () => {
    const cmp = fixture.componentInstance;
    facade.lang.set('en');
    facade.timezone.set('Asia/Tokyo');
    expect(cmp.formatMessageTime('2026-11-22T15:00:00.000Z')).toBe('00:00');
    expect(cmp.formatMessageTime('not-a-date')).toBe('');
    expect(cmp.formatResetTimestamp(undefined)).toBe('');
    expect(cmp.formatResetTimestamp('invalid-iso')).toBe('');
    expect(cmp.formatResetTimestamp('2026-11-25T15:30:00.000Z').length).toBeGreaterThan(0);

    facade.timezone.set('Invalid/Zone_Test');
    expect(cmp.formatMessageTime('2026-11-22T12:08:00.000Z')).toBe('12:08');
  });

  it('omits emotion text badges, redundant user sender names, and sort toggles', () => {
    const stream = queryRequired<HTMLElement>(fixture, '#chat-message-stream');
    expect(stream.textContent).not.toContain('SURPRISED');
    expect((fixture.nativeElement as HTMLElement).querySelector('.from-user .sender-name')).toBeNull();
    expect(queryRequired<HTMLElement>(fixture, '.from-user .message-time').textContent?.trim().length).toBeGreaterThan(0);
    expect(queryRequired<HTMLElement>(fixture, '.chat-panel').textContent ?? '').not.toMatch(
      /古い順|新しい順|Sort order/i,
    );
  });

  it('clamps composer at 1500 chars, auto-grows height, and handles Shift+Enter and IME composition safely', async () => {
    const cmp = fixture.componentInstance;
    cmp.onComposerInput(new Event('input'));

    const textarea = queryRequired<HTMLTextAreaElement>(fixture, '#chat-composer-input');
    Object.defineProperty(textarea, 'scrollHeight', { value: 96, configurable: true });
    textarea.value = 'a'.repeat(MAX_LOUNGE_COMPOSER_LENGTH + 50);
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(facade.composerDraft()).toHaveLength(MAX_LOUNGE_COMPOSER_LENGTH);
    expect(textarea.style.height).toBe('96px');
    expect(queryRequired<HTMLElement>(fixture, '#composer-char-counter').textContent?.trim()).toBe('1500/1500');

    const sendSpy = jest.spyOn(fakeBff, 'sendMessage');
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    expect(sendSpy).not.toHaveBeenCalled();

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('synchronously clears textarea on submit, ignores stale in-flight IME inputs, and restores on failure', async () => {
    const textarea = queryRequired<HTMLTextAreaElement>(fixture, '#chat-composer-input');
    const form = queryRequired<HTMLFormElement>(fixture, 'form.composer-bar');

    let rejectFail!: (reason: unknown) => void;
    jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(
      new Promise<LoungeSendMessageResponseDto>((_resolve, reject) => {
        rejectFail = reject;
      }),
    );

    textarea.value = 'レベッカの誕生日は？';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    form.dispatchEvent(new Event('submit'));
    expect(textarea.value).toBe('');
    expect(facade.composerDraft()).toBe('');

    textarea.value = 'stale IME commit';
    textarea.dispatchEvent(new Event('input'));
    expect(textarea.value).toBe('');
    expect(facade.composerDraft()).toBe('');

    rejectFail(new Error('Network error'));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.composerDraft()).toBe('レベッカの誕生日は？');
    expect(textarea.value).toBe('レベッカの誕生日は？');
  });

  it('handles attachment staging via file picker, drag-drop, and clipboard paste', async () => {
    const selectSpy = jest.spyOn(facade, 'selectAttachmentFiles').mockResolvedValue(undefined);
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'clip.png', {
      type: 'image/png',
    });

    const inputEl = queryRequired<HTMLInputElement>(fixture, '#chat-attachment-input');
    Object.defineProperty(inputEl, 'files', { value: [pngFile], configurable: true });
    inputEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();
    expect(selectSpy).toHaveBeenCalledTimes(1);

    const dragEvent = new Event('dragover', { cancelable: true }) as DragEvent;
    Object.defineProperty(dragEvent, 'dataTransfer', { value: { types: ['Files'], files: [pngFile] } });
    fixture.componentInstance.onComposerDragOver(dragEvent);
    expect(dragEvent.defaultPrevented).toBe(true);

    const dropEvent = new Event('drop', { cancelable: true }) as DragEvent;
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files: [pngFile] } });
    await fixture.componentInstance.onComposerDrop(dropEvent);
    expect(dropEvent.defaultPrevented).toBe(true);
    expect(selectSpy).toHaveBeenCalledTimes(2);

    const pasteEvent = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }] },
    });
    await fixture.componentInstance.onComposerPaste(pasteEvent);
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(selectSpy).toHaveBeenCalledTimes(3);
  });

  it('anchors scroll on upward lazy-load and toggles Jump-to-latest pill accurately', async () => {
    fakeBff.messages = Array.from({ length: 26 }, (_, idx) => {
      const seq = String(idx + 1).padStart(3, '0');
      return createSyntheticMessage({ id: `msg_${seq}`, content: `Msg ${seq}` });
    });
    await facade.logout();
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    const streamEl = queryRequired<HTMLElement>(fixture, '#chat-message-stream');
    let currentScrollTop = 500;
    const getScrollHeight = () => (facade.messages().length >= 26 ? 1480 : 1000);
    Object.defineProperty(streamEl, 'scrollHeight', { get: getScrollHeight, configurable: true });
    Object.defineProperty(streamEl, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(streamEl, 'scrollTop', {
      get: () => currentScrollTop,
      set: (val: number) => {
        currentScrollTop = val;
      },
      configurable: true,
    });

    streamEl.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(fixture.componentInstance.showJumpToLatest()).toBe(true);
    fixture.componentInstance.onInlineImageLoad();
    expect(currentScrollTop).toBe(500);

    currentScrollTop = 10;
    streamEl.dispatchEvent(new Event('scroll'));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.messages()).toHaveLength(26);
    expect(currentScrollTop).toBe(490);
    expect(queryRequired<HTMLElement>(fixture, '#chat-history-beginning').textContent?.trim().length).toBeGreaterThan(
      0,
    );

    queryRequired<HTMLButtonElement>(fixture, '#btn-jump-to-latest').click();
    fixture.detectChanges();
    expect(currentScrollTop).toBe(1480);
    expect(fixture.componentInstance.showJumpToLatest()).toBe(false);
  });

  it('hides history-beginning banner for single-page histories and renders empty state when zero messages', async () => {
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-history-beginning')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-empty-state')).toBeNull();

    facade.messages.set([]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#chat-empty-state').textContent?.trim().length).toBeGreaterThan(0);
  });

  it('renders PAST_DUE, low-quota nudge dismissal, and quota-exhausted banners appropriately', async () => {
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: {
              ...prev.subscription,
              status: 'PAST_DUE',
              remainingChatTurns: 2,
              dailyRemainingTurns: 2,
            },
          }
        : prev,
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#chat-past-due-banner').getAttribute('role')).toBe('alert');
    expect(queryRequired<HTMLElement>(fixture, '#chat-low-quota-nudge').textContent?.trim().length).toBeGreaterThan(0);

    queryRequired<HTMLButtonElement>(fixture, '#btn-dismiss-low-quota-nudge').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-low-quota-nudge')).toBeNull();

    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 0, dailyRemainingTurns: 0 },
          }
        : prev,
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#chat-quota-exhausted-banner').getAttribute('role')).toBe('status');
    expect(queryRequired<HTMLTextAreaElement>(fixture, '#chat-composer-input').disabled).toBe(true);
  });

  it('shows skeleton spinner while inline BFF image loads, swaps to img, and hides broken image keeping text', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:lounge-chat-inline-1');
    URL.revokeObjectURL = jest.fn();
    try {
      let resolveBlob!: (blob: Blob) => void;
      jest.spyOn(fakeBff, 'fetchGalleryImageBlob').mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveBlob = resolve;
          }),
      );
      facade.messages.set([
        createSyntheticMessage({
          id: 'msg_inline_load',
          content: 'Text stays intact',
          imageAssetId: 'asset_inline_load',
          imageUrl: '/api/v1/lounge/gallery/asset_inline_load/image',
        }),
      ]);
      fixture.detectChanges();

      const btn = queryRequired<HTMLButtonElement>(fixture, '.chat-inline-image-btn');
      expect(btn.getAttribute('aria-busy')).toBe('true');
      expect(btn.querySelector('progress.lounge-image-spinner')).not.toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      const img = queryRequired<HTMLImageElement>(fixture, 'img.chat-inline-image');
      expect(img.getAttribute('src')).toBe('blob:lounge-chat-inline-1');
      img.dispatchEvent(new Event('error'));
      fixture.detectChanges();

      expect((fixture.nativeElement as HTMLElement).querySelector('.chat-inline-image-btn')).toBeNull();
      expect(queryRequired<HTMLElement>(fixture, '.message-text').textContent).toContain('Text stays intact');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('hides inline chat illustration when BFF image fetch rejects with 404', async () => {
    jest.spyOn(fakeBff, 'fetchGalleryImageBlob').mockRejectedValueOnce(new Error('404 Not Found'));
    facade.messages.set([
      createSyntheticMessage({
        id: 'msg_inline_404',
        content: 'Reply survives 404',
        imageAssetId: 'asset_404',
        imageUrl: '/api/v1/lounge/gallery/asset_404/image',
      }),
    ]);
    await fixture.whenStable();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('.chat-inline-image-btn')).toBeNull();
    expect(queryRequired<HTMLElement>(fixture, '.message-text').textContent).toContain('Reply survives 404');
  });

  it('renders thinking indicator during in-flight send and removes it on completion', async () => {
    let resolveSend!: (res: LoungeSendMessageResponseDto) => void;
    jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(
      new Promise<LoungeSendMessageResponseDto>((resolve) => {
        resolveSend = resolve;
      }),
    );

    const pending = facade.sendMessage('Thinking check');
    await fixture.whenStable();
    fixture.detectChanges();
    const thinkingEl = queryRequired<HTMLElement>(fixture, '#chat-thinking-indicator');
    expect(thinkingEl.querySelectorAll('.typing-dots span')).toHaveLength(3);

    resolveSend({
      session: fakeBff.session,
      userMessage: createSyntheticMessage({ id: 'u_t', role: 'USER', content: 'Thinking check' }),
      assistantMessage: createSyntheticMessage({ id: 'a_t', role: 'ASSISTANT', content: 'Done!' }),
      remainingChatTurns: 4,
    });
    await pending;
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-thinking-indicator')).toBeNull();
  });

  it('renders delete trigger only on persisted active USER messages, never on optimistic, SYSTEM, deleted, or SUSPENDED rows', async () => {
    facade.messages.set([
      createSyntheticMessage({ id: 'msg_sys_1', role: 'SYSTEM', content: 'System notice' }),
      createSyntheticMessage({ id: 'optimistic_user_1', role: 'USER', content: 'Pending send' }),
      createSyntheticMessage({
        id: 'msg_user_del',
        role: 'USER',
        content: '',
        emotion: 'NEUTRAL',
        deletedAt: '2026-12-27T01:00:00.000Z',
      }),
      createSyntheticMessage({
        id: 'msg_user_ok',
        role: 'USER',
        content: 'Deletable message',
        createdAt: '2026-12-27T01:05:00.000Z',
      }),
      createSyntheticMessage({ id: 'msg_asst_1', role: 'ASSISTANT', content: 'Reply' }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
        '.message-delete-btn',
      ),
    );
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-delete-trigger-id')).toBe('msg_user_ok');
    expect(buttons[0].getAttribute('aria-haspopup')).toBe('dialog');
    expect(buttons[0].getAttribute('aria-label')).toContain('Deletable message');

    const tombstone = queryRequired<HTMLElement>(fixture, '.user-bubble.is-deleted');
    expect(tombstone.getAttribute('tabindex')).toBe('-1');
    expect(tombstone.getAttribute('data-tombstone-id')).toBe('msg_user_del');
    expect(tombstone.textContent).toContain(facade.t('deletedMessagePlaceholder'));

    // Suspended users must not see delete buttons upfront.
    facade.accountSummary.update((prev) =>
      prev ? { ...prev, user: { ...prev.user, status: 'SUSPENDED' } } : prev,
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.message-delete-btn'),
    ).toHaveLength(0);
  });

  it('restores focus to delete trigger on cancel and to tombstone container on delete', async () => {
    facade.messages.set([
      createSyntheticMessage({ id: 'msg_focus_1', role: 'USER', content: 'Focus target' }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    fixture.componentInstance.restoreFocusAfterDeleteModal({
      reason: 'cancelled',
      messageId: 'msg_focus_1',
    });
    await flushMicrotasks();
    expect(document.activeElement?.getAttribute('data-delete-trigger-id')).toBe('msg_focus_1');

    facade.messages.set([
      createSyntheticMessage({
        id: 'msg_focus_1',
        role: 'USER',
        content: '',
        deletedAt: '2026-12-27T01:10:00.000Z',
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    fixture.componentInstance.restoreFocusAfterDeleteModal({
      reason: 'deleted',
      messageId: 'msg_focus_1',
    });
    await flushMicrotasks();
    expect(document.activeElement?.getAttribute('data-tombstone-id')).toBe('msg_focus_1');
  });

  it('renders accessible inline retry banner on 503, retries draft, clears on edit or dismiss', async () => {
    const textarea = queryRequired<HTMLTextAreaElement>(fixture, '#chat-composer-input');
    const sendSpy = jest.spyOn(fakeBff, 'sendMessage');
    sendSpy.mockRejectedValueOnce(
      new LoungeClientApiError(503, 'Busy', 'AI_TEMPORARILY_UNAVAILABLE'),
    );

    textarea.value = 'Retry me';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.componentInstance.onSendMessage();
    await fixture.whenStable();
    fixture.detectChanges();

    const banner = queryRequired<HTMLElement>(fixture, '#chat-retry-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.getAttribute('aria-live')).toBe('polite');
    expect(banner.textContent).toContain(facade.t('errorAiTemporarilyUnavailable'));
    expect(facade.composerDraft()).toBe('Retry me');

    // One-tap retry clears the banner and re-submits the preserved draft.
    sendSpy.mockResolvedValueOnce({
      session: fakeBff.session,
      userMessage: createSyntheticMessage({ id: 'u_retry', role: 'USER', content: 'Retry me' }),
      assistantMessage: createSyntheticMessage({ id: 'a_retry', role: 'ASSISTANT', content: 'Recovered!' }),
      remainingChatTurns: 4,
    });
    queryRequired<HTMLButtonElement>(fixture, '#btn-retry-send').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-retry-banner')).toBeNull();
    expect(sendSpy).toHaveBeenCalledTimes(2);

    // Editing the draft clears the retry banner automatically.
    facade.retryableSendError.set(facade.t('errorAiTemporarilyUnavailable'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#chat-retry-banner')).not.toBeNull();
    textarea.value = 'Edited draft';
    textarea.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-retry-banner')).toBeNull();

    // Dismiss button clears the banner manually.
    facade.retryableSendError.set(facade.t('errorNetwork'));
    await fixture.whenStable();
    fixture.detectChanges();
    queryRequired<HTMLButtonElement>(fixture, '#btn-dismiss-retry-banner').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#chat-retry-banner')).toBeNull();
  });

  it('renders inline crisis support card as sibling below target assistant reply, defaults omitted regionHint to GLOBAL, dismisses cleanly, and restores focus to composer', async () => {
    facade.supportResourcesByMessageId.set({
      msg_init_a: { show: true, tier: 'crisis' },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const card = queryRequired<HTMLElement>(fixture, '[data-support-card-for="msg_init_a"]');
    expect(card.getAttribute('data-region-hint')).toBe('GLOBAL');
    expect(card.textContent).toContain('Find A Helpline');
    expect(card.closest('article.message-row')).toBeNull();

    const dismissBtn = queryRequired<HTMLButtonElement>(fixture, '.crisis-card-dismiss-btn');
    dismissBtn.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('[data-support-card-for="msg_init_a"]')).toBeNull();
    expect(facade.supportResourcesByMessageId()).toEqual({});
    expect(document.activeElement?.id).toBe('chat-composer-input');
  });

  it('restores focus to chat stream fallback when dismissing crisis support card while composer is disabled', async () => {
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 0, dailyRemainingTurns: 0 },
          }
        : prev,
    );
    facade.supportResourcesByMessageId.set({
      msg_init_a: { show: true, tier: 'crisis' },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(queryRequired<HTMLTextAreaElement>(fixture, '#chat-composer-input').disabled).toBe(true);
    queryRequired<HTMLButtonElement>(fixture, '.crisis-card-dismiss-btn').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('[data-support-card-for="msg_init_a"]')).toBeNull();
    expect(document.activeElement?.id).toBe('chat-message-stream');
  });

  it('renders New Gallery badge strictly on the unlocking messageId when a later turn repeats the same imageAssetId', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:lounge-repeat-asset');
    URL.revokeObjectURL = jest.fn();
    try {
      jest.spyOn(fakeBff, 'fetchGalleryImageBlob').mockResolvedValue(new Blob(['webp'], { type: 'image/webp' }));
      facade.messages.set([
        createSyntheticMessage({
          id: 'msg_unlock_turn',
          role: 'ASSISTANT',
          content: 'First time showing this!',
          imageAssetId: 'asset_shared_01',
          imageUrl: '/api/v1/lounge/gallery/asset_shared_01/image',
        }),
        createSyntheticMessage({
          id: 'msg_repeat_turn',
          role: 'ASSISTANT',
          content: 'Showing it again later!',
          imageAssetId: 'asset_shared_01',
          imageUrl: '/api/v1/lounge/gallery/asset_shared_01/image',
        }),
      ]);
      facade.newlyUnlockedMessageIds.set(['msg_unlock_turn']);
      await fixture.whenStable();
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      const badges = (fixture.nativeElement as HTMLElement).querySelectorAll('.inline-new-gallery-badge');
      expect(badges).toHaveLength(1);
      const imageButtons = (fixture.nativeElement as HTMLElement).querySelectorAll('.chat-inline-image-btn');
      expect(imageButtons).toHaveLength(2);
      expect(imageButtons[0].classList.contains('is-newly-unlocked')).toBe(true);
      expect(imageButtons[1].classList.contains('is-newly-unlocked')).toBe(false);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
