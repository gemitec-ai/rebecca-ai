import { TestBed } from '@angular/core/testing';
import type { LoungeAnnouncementItemDto } from '@rebecca/types';
import { LoungeAnnouncementPort } from '../ports/lounge-announcement.port';
import { LoungeAnnouncementStore } from './lounge-announcement.store';

function makeItem(id: string, severity: 'INFO' | 'IMPORTANT'): LoungeAnnouncementItemDto {
  return {
    id,
    title: `Title ${id}`,
    content: `Body ${id}`,
    severity,
    contentLocale: 'en',
    publishedAt: '2026-12-27T00:00:00.000Z',
    isRead: false,
    readAt: null,
  };
}

describe('LoungeAnnouncementStore', () => {
  let port: jest.Mocked<LoungeAnnouncementPort>;
  let store: LoungeAnnouncementStore;

  beforeEach(() => {
    port = {
      listAnnouncements: jest.fn(),
      listUnreadAnnouncements: jest.fn(),
      markRead: jest.fn(),
    } as unknown as jest.Mocked<LoungeAnnouncementPort>;

    TestBed.configureTestingModule({
      providers: [
        LoungeAnnouncementStore,
        { provide: LoungeAnnouncementPort, useValue: port },
      ],
    });
    store = TestBed.inject(LoungeAnnouncementStore);
  });

  it('steps through unread popup queue and decrements unreadCount only on explicit markRead', async () => {
    port.listUnreadAnnouncements.mockResolvedValue({
      items: [makeItem('a1', 'IMPORTANT'), makeItem('a2', 'INFO')],
      unreadCount: 2,
    });
    port.markRead.mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z' });

    await store.loadUnreadForSessionBootstrap();
    store.maybeOpenStartupPopup();
    expect(store.isPopupOpen()).toBe(true);
    expect(store.activeModalItem()?.id).toBe('a1');

    // Second call must not re-open once checked for session
    store.closeModalSafely();
    expect(store.unreadCount()).toBe(2);
    store.maybeOpenStartupPopup();
    expect(store.isPopupOpen()).toBe(false);

    // Explicitly reopen detail & mark read
    store.openDetail(makeItem('a1', 'IMPORTANT'));
    await store.markActiveAsRead();
    expect(port.markRead).toHaveBeenCalledWith('a1');
    expect(store.unreadCount()).toBe(1);
  });

  it('shows inline retryable error banner without closing modal when markRead fails', async () => {
    port.markRead.mockRejectedValue(new Error('network error'));
    store.openDetail(makeItem('a1', 'INFO'));
    await store.markActiveAsRead();
    expect(store.markReadError()).toBeTruthy();
    expect(store.activeModalItem()?.id).toBe('a1');
  });

  it('caps formattedUnreadBadge at 99+', () => {
    store.unreadCount.set(99);
    expect(store.formattedUnreadBadge()).toBe('99');
    store.unreadCount.set(100);
    expect(store.formattedUnreadBadge()).toBe('99+');
  });

  it('does not decrement unreadCount when marking an announcement outside the active unread window as read', async () => {
    port.listUnreadAnnouncements.mockResolvedValue({
      items: [makeItem('recent_1', 'INFO')],
      unreadCount: 1,
    });
    port.markRead.mockResolvedValue({ readAt: '2026-12-27T01:00:00.000Z' });
    await store.loadUnreadForSessionBootstrap();

    store.openDetail(makeItem('legacy_old', 'INFO'));
    await store.markActiveAsRead();
    expect(store.unreadCount()).toBe(1);
  });
});
