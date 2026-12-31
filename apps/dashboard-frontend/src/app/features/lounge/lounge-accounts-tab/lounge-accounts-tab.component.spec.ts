import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import type {
  LoungeAdminUserDetailDto,
  LoungeAdminUserSummaryDto,
} from '@rebecca/types';
import {
  LOUNGE_ADMIN_REPOSITORY,
  type LoungeAdminRepository,
} from '../../../core/ports/lounge-admin.repository';
import { CopilotContextService } from '../../../core/services/copilot-context.service';
import { SettingsService } from '../../../core/services/settings.service';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungeAccountsTabComponent } from './lounge-accounts-tab.component';

function makeSummary(overrides: Partial<LoungeAdminUserSummaryDto> = {}): LoungeAdminUserSummaryDto {
  return {
    uid: 'user_001',
    xHandle: '@user_001',
    displayName: 'User One',
    avatarUrl: 'assets/avatar.png',
    status: 'ACTIVE',
    tier: 'STANDARD',
    subscriptionStatus: 'ACTIVE',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: '2099-01-01T00:00:00.000Z',
    dailyRemainingTurns: 45,
    dailyTurnQuota: 50,
    purchasedRemainingTurns: 20,
    remainingChatTurns: 65,
    earliestLotExpiresAt: '2099-02-01T00:00:00.000Z',
    trialTicketUsed: true,
    unlockedGalleryCount: 4,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastLoginAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeDetail(overrides: Partial<LoungeAdminUserDetailDto> = {}): LoungeAdminUserDetailDto {
  return {
    ...makeSummary(),
    activeLots: [],
    historicalLots: [],
    ...overrides,
  };
}

describe('LoungeAccountsTabComponent', () => {
  let repo: jest.Mocked<LoungeAdminRepository>;
  let toast: { show: jest.Mock };
  let settings: SettingsService;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    jest.useFakeTimers();
    repo = {
      getSignupCapSettings: jest.fn().mockResolvedValue({
        overrideCap: null,
        todaySignupCount: 0,
        dateUtc: '2026-12-31',
        updatedAt: null,
        updatedBy: null,
      }),
      updateSignupCapSettings: jest.fn().mockResolvedValue({
        overrideCap: 0,
        todaySignupCount: 0,
        dateUtc: '2026-12-31',
        updatedAt: '2026-12-31T10:00:00.000Z',
        updatedBy: 'admin_1',
      }),
      listUsers: jest.fn().mockResolvedValue({
        data: [makeSummary()],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      }),
      getUserDetail: jest.fn().mockResolvedValue(makeDetail()),
      suspendUser: jest.fn().mockResolvedValue(
        makeDetail({ status: 'SUSPENDED', suspensionCategory: 'TOS_VIOLATION' }),
      ),
      unsuspendUser: jest.fn().mockResolvedValue(makeDetail({ status: 'ACTIVE' })),
      listAnnouncements: jest.fn(),
      createAnnouncement: jest.fn(),
      translateAnnouncement: jest.fn(),
      updateAnnouncement: jest.fn(),
      deleteAnnouncement: jest.fn(),
    };
    toast = { show: jest.fn() };

    await TestBed.configureTestingModule({
      imports: [LoungeAccountsTabComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LOUNGE_ADMIN_REPOSITORY, useValue: repo },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();

    settings = TestBed.inject(SettingsService);
    httpMock = TestBed.inject(HttpTestingController);
    for (const req of httpMock.match((r) => r.url.endsWith('/settings') && r.method === 'GET')) {
      req.flush({ data: { timezone: 'Asia/Tokyo', language: 'ja' } });
    }
  });

  afterEach(() => {
    for (const req of httpMock.match((r) => r.url.endsWith('/settings'))) {
      req.flush({ success: true });
    }
    localStorage.clear();
    jest.useRealTimers();
  });

  it('loads accounts on init, handles filters, debounced search, clearSearch, and load errors', async () => {
    const fixture = TestBed.createComponent(LoungeAccountsTabComponent);
    const comp = fixture.componentInstance;
    comp.ngOnInit();
    await Promise.resolve();
    expect(comp.users()).toHaveLength(1);
    expect(comp.searchTruncated()).toBe(false);

    comp.setStatusFilter('SUSPENDED');
    comp.onTierFilterChange('FREE');
    comp.onTierFilterChange('INVALID');
    await Promise.resolve();
    expect(repo.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'SUSPENDED', tier: 'FREE' }),
    );

    comp.onSearchChange('@alpha');
    comp.onSearchChange('@beta');
    jest.advanceTimersByTime(300);
    await Promise.resolve();
    expect(repo.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: '@beta' }),
    );

    comp.clearSearch();
    await Promise.resolve();
    expect(comp.searchInput()).toBe('');

    repo.listUsers.mockRejectedValueOnce(new Error('network'));
    await comp.loadUsers(1);
    expect(comp.usersError()).toBe(true);
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    repo.listUsers.mockResolvedValueOnce({
      data: [],
      meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      searchTruncated: true,
    });
    await comp.loadUsers(1);
    expect(comp.searchTruncated()).toBe(true);
  });

  it('handles drawer inspection, Copilot context sync, suspend modal, and dispute-override unsuspend guard', async () => {
    const fixture = TestBed.createComponent(LoungeAccountsTabComponent);
    const comp = fixture.componentInstance;
    const copilotContext = TestBed.inject(CopilotContextService);
    const setFocusSpy = jest.spyOn(copilotContext, 'setFocusedEntity');
    const clearFocusSpy = jest.spyOn(copilotContext, 'clearFocusedEntity');

    await comp.openUserDrawer(makeSummary());
    expect(comp.isDrawerOpen()).toBe(true);
    expect(comp.selectedUser()?.uid).toBe('user_001');
    expect(setFocusSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'lounge_user',
        id: 'user_001',
        label: '@user_001',
        details: expect.objectContaining({
          status: 'ACTIVE',
          tier: 'STANDARD',
          remainingChatTurns: 65,
          activeLotsCount: 0,
          historicalLotsCount: 0,
        }),
      }),
    );

    comp.openSuspendModal();
    comp.onSuspendCategoryChange('DISPUTE_HOLD');
    comp.onSuspendCategoryChange('IGNORED');
    comp.suspendReason.set(' Abuse note ');
    await comp.confirmSuspend();
    expect(repo.suspendUser).toHaveBeenCalledWith('user_001', {
      suspensionCategory: 'DISPUTE_HOLD',
      subscriptionAction: 'cancel_at_period_end',
      reason: 'Abuse note',
    });
    expect(comp.isSuspendModalOpen()).toBe(false);
    expect(setFocusSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'lounge_user',
        id: 'user_001',
        details: expect.objectContaining({
          status: 'SUSPENDED',
          suspensionCategory: 'TOS_VIOLATION',
        }),
      }),
    );

    comp.selectedUser.set(
      makeDetail({
        status: 'SUSPENDED',
        suspensionCategory: 'DISPUTE_HOLD',
        suspensionSource: 'STRIPE_DISPUTE',
        deletionHoldUntil: '2027-03-27T00:00:00.000Z',
      }),
    );
    comp.openUnsuspendModal();
    expect(comp.canConfirmUnsuspend()).toBe(false);
    await comp.confirmUnsuspend();
    expect(repo.unsuspendUser).not.toHaveBeenCalled();

    comp.confirmDisputeOverride.set(true);
    expect(comp.canConfirmUnsuspend()).toBe(true);
    await comp.confirmUnsuspend();
    expect(repo.unsuspendUser).toHaveBeenCalledWith('user_001', { confirmDisputeOverride: true });
    expect(setFocusSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'lounge_user',
        id: 'user_001',
        details: expect.objectContaining({ status: 'ACTIVE' }),
      }),
    );

    comp.selectedUser.set(makeDetail({ status: 'SUSPENDED', suspensionCategory: 'TOS_VIOLATION' }));
    comp.openUnsuspendModal();
    expect(comp.canConfirmUnsuspend()).toBe(true);

    repo.suspendUser.mockRejectedValueOnce(new Error('fail'));
    await comp.confirmSuspend();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    repo.unsuspendUser.mockRejectedValueOnce(new Error('fail'));
    await comp.confirmUnsuspend();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    repo.getUserDetail.mockRejectedValueOnce(new Error('missing'));
    await comp.openUserDrawer(makeSummary());
    expect(comp.isDrawerOpen()).toBe(false);
    expect(clearFocusSpy).toHaveBeenCalled();

    comp.openSuspendModal();
    const consumedEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    consumedEsc.preventDefault();
    comp.onEscapeKey(consumedEsc);
    expect(comp.isSuspendModalOpen()).toBe(true);
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(comp.isSuspendModalOpen()).toBe(false);

    comp.openUnsuspendModal();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    comp.onDisputeOverrideChange({ target: checkbox } as unknown as Event);
    expect(comp.confirmDisputeOverride()).toBe(true);
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(comp.isUnsuspendModalOpen()).toBe(false);

    clearFocusSpy.mockClear();
    comp.closeUserDrawer();
    expect(comp.isSuspendModalOpen()).toBe(false);
    expect(comp.isUnsuspendModalOpen()).toBe(false);
    expect(comp.canConfirmUnsuspend()).toBe(false);
    expect(clearFocusSpy).toHaveBeenCalledTimes(1);

    comp.openSuspendModal();
    comp.isMutatingAccount.set(true);
    comp.closeSuspendModal();
    expect(comp.isSuspendModalOpen()).toBe(true);
    comp.isMutatingAccount.set(false);
    comp.closeSuspendModal();
    expect(comp.isSuspendModalOpen()).toBe(false);

    comp.openUnsuspendModal();
    comp.isMutatingAccount.set(true);
    comp.closeUnsuspendModal();
    expect(comp.isUnsuspendModalOpen()).toBe(true);
    comp.isMutatingAccount.set(false);
    comp.closeUnsuspendModal();
    expect(comp.isUnsuspendModalOpen()).toBe(false);

    // Stale in-flight listUsers / openUserDrawer responses are ignored.
    let resolveStaleList!: (value: { data: LoungeAdminUserSummaryDto[]; meta: { totalItems: number; totalPages: number; currentPage: number; limit: number; nextCursor: null; hasMore: boolean } }) => void;
    repo.listUsers.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStaleList = resolve; }),
    );
    const staleListPromise = comp.loadUsers(1);
    repo.listUsers.mockResolvedValueOnce({
      data: [makeSummary({ uid: 'fresh_user' })],
      meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
    });
    await comp.loadUsers(1);
    resolveStaleList({
      data: [makeSummary({ uid: 'stale_user' })],
      meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
    });
    await staleListPromise;
    expect(comp.users()[0].uid).toBe('fresh_user');

    let resolveStaleDetail!: (value: LoungeAdminUserDetailDto) => void;
    repo.getUserDetail.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStaleDetail = resolve; }),
    );
    const staleDetailPromise = comp.openUserDrawer(makeSummary({ uid: 'stale_detail' }));
    comp.closeUserDrawer();
    resolveStaleDetail(makeDetail({ uid: 'stale_detail' }));
    await staleDetailPromise;
    expect(comp.selectedUser()).toBeNull();

    clearFocusSpy.mockClear();
    fixture.destroy();
    expect(clearFocusSpy).toHaveBeenCalledTimes(1);
  });

  it('renders ticket badge and drawer currentPeriodEnd cleanly', async () => {
    const fixture = TestBed.createComponent(LoungeAccountsTabComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;

    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();

    expect(root.querySelector('app-lounge-signup-cap-card')).not.toBeNull();

    comp.users.set([
      makeSummary({ uid: 'u_tickets', purchasedRemainingTurns: 15 }),
      makeSummary({ uid: 'u_none', purchasedRemainingTurns: 0 }),
    ]);
    comp.usersLoading.set(false);
    fixture.detectChanges();
    const rows = Array.from(root.querySelectorAll('.lounge-table tbody tr'));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.ticket-badge')).not.toBeNull();
    expect(rows[1].querySelector('.ticket-badge')).toBeNull();

    const lastLoginSpan = rows[0].querySelector('.last-login-cell span');
    expect(lastLoginSpan?.textContent?.trim()).toBe('2026-12-26 09:00');
    expect(lastLoginSpan?.getAttribute('title')).toBe('2026-12-26T00:00:00.000Z');

    comp.selectedUser.set(
      makeDetail({
        status: 'SUSPENDED',
        suspensionCategory: 'COMPLIANCE_INVESTIGATION',
        suspensionSource: 'STRIPE_DISPUTE',
        subscriptionStatus: 'CANCELING',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: '2099-03-15T12:00:00.000Z',
        activeLots: [
          {
            id: 'lot_active_1',
            uid: 'u_tickets',
            productId: 'CHARGE_TICKET_100',
            isPaid: true,
            initialTurns: 100,
            remainingTurns: 39,
            currency: 'JPY',
            unitAmount: 1000,
            status: 'ACTIVE',
            purchasedAt: '2026-12-01T00:00:00.000Z',
            expiresAt: '2027-01-30T14:42:00.000Z',
          },
        ],
        historicalLots: [
          {
            id: 'lot_hist_1',
            uid: 'u_tickets',
            productId: 'TRIAL_TICKET_50',
            isPaid: true,
            initialTurns: 50,
            remainingTurns: 0,
            currency: 'JPY',
            unitAmount: 500,
            status: 'EXHAUSTED',
            purchasedAt: '2026-11-01T00:00:00.000Z',
            expiresAt: '2026-12-31T10:08:00.000Z',
          },
          {
            id: 'lot_hist_2',
            uid: 'u_tickets',
            productId: 'WELCOME_BONUS_20',
            isPaid: false,
            initialTurns: 20,
            remainingTurns: 0,
            currency: 'NONE',
            unitAmount: 0,
            status: 'EXPIRED',
            purchasedAt: '2026-10-01T00:00:00.000Z',
            expiresAt: '2026-11-30T22:25:00.000Z',
          },
        ],
      }),
    );
    comp.isDrawerOpen.set(true);
    fixture.detectChanges();
    const getKvPairs = () =>
      Array.from(root.querySelectorAll('.detail-kv-row')).map((row) => ({
        label: row.querySelector('dt')?.textContent?.trim() ?? '',
        value: row.querySelector('dd')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        title: row.querySelector('dd')?.getAttribute('title'),
      }));

    const jstPairs = getKvPairs();
    expect(jstPairs).toContainEqual({
      label: '期間末で解約予定',
      value: 'あり',
      title: null,
    });
    expect(jstPairs).toContainEqual({
      label: '現在期間満了',
      value: '2099-03-15 21:00',
      title: '2099-03-15T12:00:00.000Z',
    });
    expect(jstPairs).toContainEqual({
      label: 'ギャラリー',
      value: '4',
      title: null,
    });
    const drawerText = root.querySelector('.drawer-content')?.textContent ?? '';
    expect(drawerText).toContain('解約予定');
    expect(drawerText).toContain('法令・コンプライアンス調査');
    expect(drawerText).toContain('Stripe チャージバック');
    expect(drawerText).toContain('チャージチケット（100回）');
    expect(drawerText).toContain('お試しチケット（50回）');
    expect(drawerText).toContain('初回ボーナス（20回）');
    expect(drawerText).toContain('39 / 100');
    expect(drawerText).toContain('0 / 50');
    expect(drawerText).toContain('有効期限: 2027-01-30 23:42');
    expect(drawerText).not.toContain('CHARGE_TICKET_100');
    expect(drawerText).not.toContain('COMPLIANCE_INVESTIGATION');
    expect(root.querySelector('.lot-expiry')?.getAttribute('title')).toBe(
      '2027-01-30T14:42:00.000Z',
    );
    expect(root.querySelectorAll('.turns-chip')).toHaveLength(2);
    expect(root.querySelector('.plan-tier-badge')?.getAttribute('data-tier')).toBe('STANDARD');
    expect(root.querySelector('.sub-status-badge')?.getAttribute('data-sub-status')).toBe('CANCELING');
    expect(root.querySelector('.cancel-flag-badge')?.getAttribute('data-canceling')).toBe('true');

    // Timezone reactivity via pure TzDatePipe + SettingsService.selectedTz signal.
    settings.selectedTz.set('UTC');
    fixture.detectChanges();
    expect(rows[0].querySelector('.last-login-cell span')?.textContent?.trim()).toBe(
      '2026-12-26 00:00',
    );
    expect(rows[0].querySelector('.last-login-cell span')?.getAttribute('title')).toBe(
      '2026-12-26T00:00:00.000Z',
    );
    const utcPairs = getKvPairs();
    expect(utcPairs).toContainEqual({
      label: '現在期間満了',
      value: '2099-03-15 12:00',
      title: '2099-03-15T12:00:00.000Z',
    });
    expect(root.querySelector('.drawer-content')?.textContent ?? '').toContain(
      '有効期限: 2027-01-30 14:42',
    );

    // FREE / NONE omits subscription-only cancellation & period-end rows cleanly.
    comp.selectedUser.set(
      makeDetail({
        tier: 'FREE',
        subscriptionStatus: 'NONE',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: null,
      }),
    );
    fixture.detectChanges();
    const noneLabels = getKvPairs().map((p) => p.label);
    expect(noneLabels).not.toContain('期間末で解約予定');
    expect(noneLabels).not.toContain('現在期間満了');
    expect(comp.suspensionCategoryOptions().map((opt) => opt.value)).toEqual([
      'TOS_VIOLATION',
      'DISPUTE_HOLD',
      'COMPLIANCE_INVESTIGATION',
    ]);
    expect(comp.suspensionCategoryOptions().map((opt) => opt.label)).toEqual([
      '利用規約違反',
      '決済異議・チャージバック保留',
      '法令・コンプライアンス調査',
    ]);
    expect(comp.getSuspensionCategoryLabel(undefined)).toBe('—');
    expect(comp.getSuspensionSourceLabel(undefined)).toBe('—');
    expect(comp.getSuspensionSourceLabel('ADMIN')).toBe('管理者操作');
    expect(comp.getCreditLotStatusLabel('REVOKED')).toBe('取消済み');
  });
});
