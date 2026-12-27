import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  LoungeAnnouncementItemDto,
  LoungeAnnouncementListResponseDto,
  LoungePaginationQueryDto,
  LoungeUnreadAnnouncementsResponseDto,
} from '@rebecca/types';
import { LoungeAnnouncementPort } from '../../../core/ports/lounge-announcement.port';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { LoungeAnnouncementStore } from '../../../core/stores/lounge-announcement.store';
import { LoungeShellStore } from '../../../core/stores/lounge-shell.store';
import {
  InMemoryLoungeBffFake,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { AnnouncementModalComponent } from './announcement-modal.component';

function createAnnouncementItem(
  overrides: Partial<LoungeAnnouncementItemDto> = {},
): LoungeAnnouncementItemDto {
  return {
    id: 'ann_001',
    title: 'Alpha Maintenance Notice',
    content: 'Scheduled maintenance begins at **02:00 UTC**.',
    severity: 'INFO',
    contentLocale: 'en',
    publishedAt: '2026-12-27T12:00:00.000Z',
    isRead: false,
    readAt: null,
    ...overrides,
  };
}

class FakeLoungeAnnouncementPort implements LoungeAnnouncementPort {
  public unreadResponse: LoungeUnreadAnnouncementsResponseDto = { items: [], unreadCount: 0 };
  public readonly markedReadIds: string[] = [];

  public listAnnouncements(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeAnnouncementListResponseDto> {
    const page = query?.page ?? 1;
    const limit = query?.limit ?? 10;
    return Promise.resolve({
      data: [],
      meta: {
        totalItems: 0,
        totalPages: 1,
        currentPage: page,
        itemsPerPage: limit,
        hasNextPage: false,
        hasPrevPage: false,
      },
      unreadCount: this.unreadResponse.unreadCount,
    });
  }

  public listUnreadAnnouncements(): Promise<LoungeUnreadAnnouncementsResponseDto> {
    return Promise.resolve(this.unreadResponse);
  }

  public markRead(announcementId: string): Promise<{ readonly readAt: string }> {
    this.markedReadIds.push(announcementId);
    return Promise.resolve({ readAt: '2026-12-27T13:00:00.000Z' });
  }
}

describe('AnnouncementModalComponent', () => {
  let fixture: ComponentFixture<AnnouncementModalComponent>;
  let facade: LoungeFacadeService;
  let shell: LoungeShellStore;
  let store: LoungeAnnouncementStore;
  let announcementPort: FakeLoungeAnnouncementPort;

  beforeEach(async () => {
    const fakeBff = new InMemoryLoungeBffFake();
    announcementPort = new FakeLoungeAnnouncementPort();

    await TestBed.configureTestingModule({
      imports: [AnnouncementModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideInMemoryLoungeBff(fakeBff),
        { provide: LoungeAnnouncementPort, useValue: announcementPort },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AnnouncementModalComponent);
    facade = TestBed.inject(LoungeFacadeService);
    shell = TestBed.inject(LoungeShellStore);
    store = TestBed.inject(LoungeAnnouncementStore);
    await shell.ensureLanguageLoaded('en');
    facade.lang.set('en');
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders Read later, Got it (Mark as read), and unread close aria-label for unread single-item modal', () => {
    store.openDetail(createAnnouncementItem({ isRead: false }));
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const closeIconBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-close-announcement-modal');
    const readLaterBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-announcement-read-later');
    const markReadBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-announcement-mark-read');

    expect(closeIconBtn.getAttribute('aria-label')).toBe('Close announcement (keep unread)');
    expect(readLaterBtn.textContent?.trim()).toBe('Read later');
    expect(markReadBtn.textContent?.trim()).toContain('Got it (Mark as read)');
    expect(host.querySelector('#btn-announcement-close')).toBeNull();
  });

  it('renders stepper and Mark as read & Next for multi-item unread startup popup', async () => {
    announcementPort.unreadResponse = {
      items: [
        createAnnouncementItem({ id: 'ann_imp', severity: 'IMPORTANT' }),
        createAnnouncementItem({ id: 'ann_info', severity: 'INFO' }),
      ],
      unreadCount: 2,
    };
    await store.loadUnreadForSessionBootstrap();
    store.maybeOpenStartupPopup();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(queryRequired<HTMLElement>(fixture, '#announcement-modal-stepper').textContent?.trim()).toContain(
      '1 / 2',
    );
    expect(host.querySelector('#btn-announcement-read-later')).not.toBeNull();
    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-announcement-mark-read').textContent?.trim()).toContain(
      'Mark as read & Next',
    );
    expect(host.querySelector('#btn-announcement-close')).toBeNull();
  });

  it('renders simple Close button and Close aria-label when viewing an already-read announcement', () => {
    store.openDetail(
      createAnnouncementItem({
        id: 'ann_read',
        isRead: true,
        readAt: '2026-12-27T12:30:00.000Z',
      }),
    );
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const closeIconBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-close-announcement-modal');
    const closeBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-announcement-close');

    expect(closeIconBtn.getAttribute('aria-label')).toBe('Close');
    expect(closeBtn.textContent?.trim()).toBe('Close');
    expect(host.querySelector('#btn-announcement-read-later')).toBeNull();
    expect(host.querySelector('#btn-announcement-mark-read')).toBeNull();

    closeBtn.click();
    fixture.detectChanges();
    expect(store.activeModalItem()).toBeNull();
    expect(announcementPort.markedReadIds).toEqual([]);
  });

  it('safely closes on Escape cancel or outer backdrop click while staying open on inner surface click', () => {
    store.openDetail(createAnnouncementItem({ id: 'ann_esc', isRead: false }));
    fixture.detectChanges();

    const dialogEl = queryRequired<HTMLDialogElement>(fixture, '#announcement-modal-dialog');
    const surfaceEl = queryRequired<HTMLElement>(fixture, '.announcement-dialog-surface');

    surfaceEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(store.activeModalItem()?.id).toBe('ann_esc');
    expect(announcementPort.markedReadIds).toEqual([]);

    const cancelEvent = new Event('cancel', { cancelable: true });
    dialogEl.dispatchEvent(cancelEvent);
    fixture.detectChanges();

    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(store.activeModalItem()).toBeNull();
    expect(announcementPort.markedReadIds).toEqual([]);

    store.openDetail(createAnnouncementItem({ id: 'ann_bg', isRead: false }));
    fixture.detectChanges();
    dialogEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(store.activeModalItem()).toBeNull();
    expect(announcementPort.markedReadIds).toEqual([]);
  });

  it('emits localized simple Close labels for Japanese locale once dictionary is loaded', async () => {
    await shell.ensureLanguageLoaded('ja');
    facade.lang.set('ja');
    store.openDetail(createAnnouncementItem({ isRead: true, readAt: '2026-12-27T12:30:00.000Z' }));
    fixture.detectChanges();

    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-announcement-close').textContent?.trim()).toBe(
      '閉じる',
    );
    expect(
      queryRequired<HTMLButtonElement>(fixture, '#btn-close-announcement-modal').getAttribute('aria-label'),
    ).toBe('閉じる');
  });
});
