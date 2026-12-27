import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../../../core/errors/lounge-client.errors';
import { LoungeAccountOptionsStore } from '../../../core/stores/lounge-account-options.store';
import { LoungeChatStore } from '../../../core/stores/lounge-chat.store';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticMessage,
  createSyntheticSession,
  provideInMemoryLoungeBff,
} from '../../../testing/lounge-test-fixtures.helpers';
import {
  DeleteMessageModalComponent,
  type DeleteMessageModalCloseEvent,
} from './delete-message-modal.component';

describe('DeleteMessageModalComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<DeleteMessageModalComponent>;
  let chatStore: LoungeChatStore;
  let emittedCloses: DeleteMessageModalCloseEvent[];

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    emittedCloses = [];

    if (typeof HTMLDialogElement !== 'undefined') {
      if (!HTMLDialogElement.prototype.showModal) {
        HTMLDialogElement.prototype.showModal = function () {
          this.setAttribute('open', '');
        };
      }
      if (!HTMLDialogElement.prototype.close) {
        HTMLDialogElement.prototype.close = function () {
          this.removeAttribute('open');
        };
      }
    }

    await TestBed.configureTestingModule({
      imports: [DeleteMessageModalComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    const accountStore = TestBed.inject(LoungeAccountOptionsStore);
    accountStore.applyHydratedSummary(createSyntheticAccountSummary(), 2);

    chatStore = TestBed.inject(LoungeChatStore);
    chatStore.hydrateInitialChat(createSyntheticSession(), {
      data: [
        createSyntheticMessage({
          id: 'msg_target_1',
          role: 'USER',
          content: 'Sensitive draft message',
          createdAt: '2026-12-27T04:00:00.000Z',
        }),
      ],
      meta: { currentPage: 1, limit: 20, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
    });

    fixture = TestBed.createComponent(DeleteMessageModalComponent);
    fixture.componentInstance.closed.subscribe((ev) => emittedCloses.push(ev));
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('opens alertdialog with preview and plain notices, focuses Cancel, and emits cancelled on Escape', async () => {
    chatStore.openDeleteMessageModal(chatStore.messages()[0]);
    fixture.detectChanges();
    await Promise.resolve();

    const dialog = fixture.nativeElement.querySelector('#delete-message-modal') as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(fixture.nativeElement.querySelector('#delete-message-preview').textContent).toContain(
      'Sensitive draft message',
    );
    const notices = fixture.nativeElement.querySelector('#delete-message-modal-desc').textContent;
    expect(notices).not.toMatch(/coreProfile|episodicBuffer|RAG|thought/i);
    expect(document.activeElement?.id).toBe('btn-cancel-delete-message');

    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    await Promise.resolve();

    expect(chatStore.pendingDeleteMessage()).toBeNull();
    expect(emittedCloses).toEqual([{ reason: 'cancelled', messageId: 'msg_target_1' }]);
  });

  it('keeps dialog open with inline alert on API failure and emits deleted on retry success', async () => {
    const deleteSpy = jest
      .spyOn(fakeBff, 'deleteMessage')
      .mockRejectedValueOnce(new LoungeClientApiError(500, 'GCS unavailable'));
    chatStore.openDeleteMessageModal(chatStore.messages()[0]);
    fixture.detectChanges();

    await fixture.componentInstance.onConfirmDelete();
    fixture.detectChanges();

    expect(chatStore.pendingDeleteMessage()?.id).toBe('msg_target_1');
    expect(fixture.nativeElement.querySelector('#delete-message-error-banner')).not.toBeNull();
    expect(emittedCloses).toEqual([]);

    deleteSpy.mockResolvedValueOnce(
      createSyntheticMessage({
        id: 'msg_target_1',
        role: 'USER',
        content: '',
        emotion: 'NEUTRAL',
        deletedAt: '2026-12-27T04:05:00.000Z',
      }),
    );
    await fixture.componentInstance.onConfirmDelete();
    fixture.detectChanges();
    await Promise.resolve();

    expect(chatStore.pendingDeleteMessage()).toBeNull();
    expect(emittedCloses).toEqual([{ reason: 'deleted', messageId: 'msg_target_1' }]);
  });
});
