import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  LOUNGE_ADMIN_REPOSITORY,
  type LoungeAdminRepository,
} from '../../../core/ports/lounge-admin.repository';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungePageComponent } from './lounge-page.component';

describe('LoungePageComponent', () => {
  let repo: jest.Mocked<LoungeAdminRepository>;
  let toast: { show: jest.Mock };

  beforeEach(async () => {
    repo = {
      getSignupCapSettings: jest.fn().mockResolvedValue({
        overrideCap: null,
        todaySignupCount: 0,
        dateUtc: '2026-12-31',
        updatedAt: null,
        updatedBy: null,
      }),
      updateSignupCapSettings: jest.fn(),
      listUsers: jest.fn().mockResolvedValue({
        data: [],
        meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      }),
      getUserDetail: jest.fn(),
      suspendUser: jest.fn(),
      unsuspendUser: jest.fn(),
      listAnnouncements: jest.fn().mockResolvedValue({
        data: [],
        meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      }),
      createAnnouncement: jest.fn(),
      translateAnnouncement: jest.fn(),
      updateAnnouncement: jest.fn(),
      deleteAnnouncement: jest.fn(),
    };
    toast = { show: jest.fn() };

    await TestBed.configureTestingModule({
      imports: [LoungePageComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LOUNGE_ADMIN_REPOSITORY, useValue: repo },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();
  });

  it('defaults to ACCOUNTS tab and switches cleanly between tab child components', async () => {
    const fixture = TestBed.createComponent(LoungePageComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await Promise.resolve();

    expect(comp.activeTab()).toBe('ACCOUNTS');
    expect(root.querySelector('app-lounge-accounts-tab')).not.toBeNull();
    expect(root.querySelector('app-lounge-announcements-tab')).toBeNull();
    expect(root.querySelector('#lounge-tab-accounts')?.getAttribute('aria-selected')).toBe('true');

    comp.switchTab('ANNOUNCEMENTS');
    fixture.detectChanges();
    await Promise.resolve();
    expect(comp.activeTab()).toBe('ANNOUNCEMENTS');
    expect(root.querySelector('app-lounge-accounts-tab')).toBeNull();
    expect(root.querySelector('app-lounge-announcements-tab')).not.toBeNull();
    expect(root.querySelector('#lounge-tab-announcements')?.getAttribute('aria-selected')).toBe('true');

    comp.switchTab('ACCOUNTS');
    fixture.detectChanges();
    expect(comp.activeTab()).toBe('ACCOUNTS');
    expect(root.querySelector('app-lounge-accounts-tab')).not.toBeNull();
  });
});
