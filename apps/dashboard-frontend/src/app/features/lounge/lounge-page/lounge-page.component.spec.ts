import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import type {
  LoungeAdminAnnouncementItemDto,
  LoungeAdminUserDetailDto,
  LoungeAdminUserSummaryDto,
} from '@rebecca/types';
import {
  LOUNGE_ADMIN_REPOSITORY,
  type LoungeAdminRepository,
} from '../../../core/ports/lounge-admin.repository';
import { CopilotContextService } from '../../../core/services/copilot-context.service';
import { TranslationService } from '../../../core/services/translation.service';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungePageComponent } from './lounge-page.component';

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

function makeAnn(
  overrides: Partial<LoungeAdminAnnouncementItemDto> = {},
): LoungeAdminAnnouncementItemDto {
  return {
    id: 'ann_1',
    sourceLocale: 'en',
    translations: {
      en: {
        title: 'System Notice',
        content: 'Scheduled maintenance tonight.',
      },
      ja: {
        title: 'システムお知らせ',
        content: '今夜メンテナンスを実施します。',
      },
    },
    severity: 'INFO',
    isPublished: true,
    publishedAt: '2026-12-20T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('LoungePageComponent', () => {
  let repo: jest.Mocked<LoungeAdminRepository>;
  let toast: { show: jest.Mock };

  beforeEach(async () => {
    jest.useFakeTimers();
    repo = {
      listUsers: jest.fn().mockResolvedValue({
        data: [makeSummary()],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      }),
      getUserDetail: jest.fn().mockResolvedValue(makeDetail()),
      suspendUser: jest.fn().mockResolvedValue(
        makeDetail({ status: 'SUSPENDED', suspensionCategory: 'TOS_VIOLATION' }),
      ),
      unsuspendUser: jest.fn().mockResolvedValue(makeDetail({ status: 'ACTIVE' })),
      listAnnouncements: jest.fn().mockResolvedValue({
        data: [makeAnn()],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false },
      }),
      createAnnouncement: jest.fn().mockResolvedValue(makeAnn({ id: 'ann_2' })),
      translateAnnouncement: jest.fn().mockResolvedValue({
        sourceLocale: 'ja',
        translations: {
          en: { title: 'New Release', content: '# Changelog' },
          de: { title: 'Neue Version', content: '# Änderungen' },
        },
      }),
      updateAnnouncement: jest.fn().mockResolvedValue(makeAnn({ id: 'ann_1' })),
      deleteAnnouncement: jest.fn().mockResolvedValue(undefined),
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

  afterEach(() => {
    jest.useRealTimers();
  });

  it('loads accounts on init, handles filters, debounced search, clearSearch, and load errors', async () => {
    const fixture = TestBed.createComponent(LoungePageComponent);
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

  it('handles drawer inspection, suspend modal, and dispute-override unsuspend guard', async () => {
    const fixture = TestBed.createComponent(LoungePageComponent);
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

    // Dispute hold requires explicit confirmation checkbox before unsuspending.
    comp.selectedUser.set(
      makeDetail({
        status: 'SUSPENDED',
        suspensionCategory: 'DISPUTE_HOLD',
        suspensionSource: 'STRIPE_DISPUTE',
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

    // Non-dispute suspension can unsuspend directly without override checkbox.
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

    comp.requestDeleteAnnouncement(makeAnn());
    comp.onEscapeKey();
    expect(comp.pendingDeleteAnn()).toBeNull();

    comp.openSuspendModal();
    comp.onEscapeKey();
    expect(comp.isSuspendModalOpen()).toBe(false);

    comp.openUnsuspendModal();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    comp.onDisputeOverrideChange({ target: checkbox } as unknown as Event);
    expect(comp.confirmDisputeOverride()).toBe(true);
    comp.onEscapeKey();
    expect(comp.isUnsuspendModalOpen()).toBe(false);

    clearFocusSpy.mockClear();
    comp.closeUserDrawer();
    expect(comp.isSuspendModalOpen()).toBe(false);
    expect(comp.isUnsuspendModalOpen()).toBe(false);
    expect(comp.canConfirmUnsuspend()).toBe(false);
    expect(clearFocusSpy).toHaveBeenCalledTimes(1);

    clearFocusSpy.mockClear();
    fixture.destroy();
    expect(clearFocusSpy).toHaveBeenCalledTimes(1);
  });

  it('manages 8-language announcements tab CRUD, AI batch translation, overwrite modal, and delete modal', async () => {
    const fixture = TestBed.createComponent(LoungePageComponent);
    const comp = fixture.componentInstance;

    comp.switchTab('ANNOUNCEMENTS');
    await Promise.resolve();
    expect(comp.activeTab()).toBe('ANNOUNCEMENTS');
    expect(comp.announcements()).toHaveLength(1);

    comp.switchTab('ACCOUNTS');
    await Promise.resolve();
    expect(comp.activeTab()).toBe('ACCOUNTS');

    comp.onSeverityChange('IMPORTANT');
    comp.onSeverityChange('NOPE');
    comp.onSourceLocaleChange('en');
    comp.onSourceLocaleChange('xx');
    expect(comp.annSourceLocale()).toBe('en');
    comp.onSourceLocaleChange('ja');
    expect(comp.canSaveAnnouncement()).toBe(false);
    await comp.saveAnnouncement();
    expect(repo.createAnnouncement).not.toHaveBeenCalled();

    comp.updateActiveTitle('新機能リリース');
    comp.updateActiveContent('# 更新内容');
    expect(comp.getLocaleStatus('ja')).toBe('COMPLETE');
    expect(comp.getLocaleStatus('en')).toBe('EMPTY');
    expect(comp.canSaveAnnouncement()).toBe(true);
    expect(comp.canTranslateMissing()).toBe(true);
    expect(comp.missingTargetLocales()).toHaveLength(7);

    // Partial entry on another tab blocks saving until completed or cleared.
    comp.selectAnnLang('de');
    comp.updateActiveTitle('Nur Titel');
    expect(comp.getLocaleStatus('de')).toBe('INCOMPLETE');
    expect(comp.hasIncompleteLocale()).toBe(true);
    expect(comp.canSaveAnnouncement()).toBe(false);
    comp.updateActiveTitle('');
    expect(comp.hasIncompleteLocale()).toBe(false);
    expect(comp.canSaveAnnouncement()).toBe(true);

    // AI translate missing fills empty target tabs and marks them AI-drafted until human edit.
    await comp.translateMissingLanguages();
    expect(repo.translateAnnouncement).toHaveBeenCalledWith({
      sourceLocale: 'ja',
      title: '新機能リリース',
      content: '# 更新内容',
      targetLocales: ['en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th'],
    });
    expect(comp.isAiDrafted('en')).toBe(true);
    expect(comp.isAiDrafted('de')).toBe(true);
    comp.selectAnnLang('en');
    comp.updateActiveTitle('Edited Release');
    expect(comp.isAiDrafted('en')).toBe(false);

    // Re-translate All prompts overwrite confirmation when target tabs already have text.
    comp.requestTranslateAllLanguages();
    expect(comp.isOverwriteTranslateModalOpen()).toBe(true);
    comp.onEscapeKey();
    expect(comp.isOverwriteTranslateModalOpen()).toBe(false);
    comp.requestTranslateAllLanguages();
    await comp.confirmTranslateAllLanguages();
    expect(comp.isOverwriteTranslateModalOpen()).toBe(false);

    // Save persists compact translations map containing completed locales only.
    await comp.saveAnnouncement();
    expect(repo.createAnnouncement).toHaveBeenCalledWith({
      sourceLocale: 'ja',
      translations: {
        ja: { title: '新機能リリース', content: '# 更新内容' },
        en: { title: 'New Release', content: '# Changelog' },
        de: { title: 'Neue Version', content: '# Änderungen' },
      },
      severity: 'IMPORTANT',
      isPublished: true,
    });

    // When target tabs are empty, requestTranslateAllLanguages executes directly without modal.
    repo.translateAnnouncement.mockClear();
    comp.updateActiveTitle('直接翻訳テスト');
    comp.updateActiveContent('本文');
    comp.requestTranslateAllLanguages();
    await Promise.resolve();
    await Promise.resolve();
    expect(comp.isOverwriteTranslateModalOpen()).toBe(false);
    expect(repo.translateAnnouncement).toHaveBeenCalledWith({
      sourceLocale: 'ja',
      title: '直接翻訳テスト',
      content: '本文',
      targetLocales: ['en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th'],
    });

    // Promoting an AI-drafted tab to sourceLocale clears its AI marker.
    comp.onSourceLocaleChange('en');
    expect(comp.isAiDrafted('en')).toBe(false);
    comp.onSourceLocaleChange('ja');

    // Keyboard tab navigation follows WAI-ARIA Tabs pattern.
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }), 'ja');
    expect(comp.activeAnnLang()).toBe('en');
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'en');
    expect(comp.activeAnnLang()).toBe('ja');
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'End' }), 'ja');
    expect(comp.activeAnnLang()).toBe('th');
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'Home' }), 'th');
    expect(comp.activeAnnLang()).toBe('ja');

    // Stale in-flight translation responses are ignored after resetAnnouncementForm(),
    // sourceLocale switching is blocked mid-flight, and isTranslatingAnn resets cleanly on reset.
    let resolveStale!: (value: { sourceLocale: 'ja'; translations: Record<string, { title: string; content: string }> }) => void;
    repo.translateAnnouncement.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    comp.resetAnnouncementForm();
    comp.updateActiveTitle('Old Draft');
    comp.updateActiveContent('Old Body');
    const stalePromise = comp.translateMissingLanguages();
    expect(comp.isTranslatingAnn()).toBe(true);
    comp.onSourceLocaleChange('en');
    expect(comp.annSourceLocale()).toBe('ja');
    comp.resetAnnouncementForm();
    expect(comp.isTranslatingAnn()).toBe(false);
    resolveStale({
      sourceLocale: 'ja',
      translations: { en: { title: 'STALE', content: 'STALE' } },
    });
    await stalePromise;
    expect(comp.annTranslations().en.title).toBe('');

    // Distinct HTTP error statuses surface exact distinct translated toast messages.
    const i18n = TestBed.inject(TranslationService);
    const expectedToastByStatus: readonly (readonly [number, string])[] = [
      [429, i18n.t('lounge.ann_translate_rate_limited')],
      [503, i18n.t('lounge.ann_translate_unavailable')],
      [504, i18n.t('lounge.ann_translate_timeout')],
      [500, i18n.t('lounge.ann_translate_error')],
    ];
    comp.resetAnnouncementForm();
    comp.updateActiveTitle('Error Test');
    comp.updateActiveContent('Error Body');
    for (const [status, expectedMsg] of expectedToastByStatus) {
      toast.show.mockClear();
      repo.translateAnnouncement.mockRejectedValueOnce(new HttpErrorResponse({ status }));
      await comp.translateMissingLanguages();
      expect(toast.show).toHaveBeenCalledWith(expectedMsg, 'error');
    }

    const existing = makeAnn();
    comp.startEditAnnouncement(existing);
    expect(comp.editingAnnId()).toBe('ann_1');
    expect(comp.annSourceLocale()).toBe('en');
    comp.updateActiveTitle('Edited Title');
    await comp.saveAnnouncement();
    expect(repo.updateAnnouncement).toHaveBeenCalledWith(
      'ann_1',
      expect.objectContaining({
        sourceLocale: 'en',
        translations: expect.objectContaining({
          en: { title: 'Edited Title', content: 'Scheduled maintenance tonight.' },
        }),
      }),
    );

    repo.createAnnouncement.mockRejectedValueOnce(new Error('boom'));
    comp.updateActiveTitle('Will fail');
    comp.updateActiveContent('Body');
    await comp.saveAnnouncement();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    comp.startEditAnnouncement(existing);
    comp.requestDeleteAnnouncement(makeAnn());
    comp.cancelDeleteAnnouncement();
    expect(comp.pendingDeleteAnn()).toBeNull();

    comp.requestDeleteAnnouncement(makeAnn());
    await comp.confirmDeleteAnnouncement();
    expect(repo.deleteAnnouncement).toHaveBeenCalledWith('ann_1');
    expect(comp.editingAnnId()).toBeNull();

    comp.requestDeleteAnnouncement(makeAnn());
    repo.deleteAnnouncement.mockRejectedValueOnce(new Error('fail'));
    await comp.confirmDeleteAnnouncement();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    repo.listAnnouncements.mockRejectedValueOnce(new Error('fail'));
    await comp.loadAnnouncements(1);
    expect(comp.annError()).toBe(true);

    expect(comp.getAnnouncementLocales(existing)).toEqual(['ja', 'en']);
    const expectedDisplayTitle =
      existing.translations[i18n.currentLang()]?.title ?? existing.translations[existing.sourceLocale]?.title;
    expect(comp.getAnnouncementDisplayTitle(existing)).toBe(expectedDisplayTitle);
    expect(comp.formatDate(null)).toBe('—');
    expect(comp.formatDate('not-a-date')).toBe('not-a-date');
    expect(comp.formatDate('2026-12-27T05:30:00.000Z')).toBe('2026-12-27 05:30');
  });

  it('renders ticket badge, drawer currentPeriodEnd, preview markdown class, and announcement table data-labels', async () => {
    const fixture = TestBed.createComponent(LoungePageComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;

    // Trigger ngOnInit once and settle its initial async load so usersLoading resets to false.
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();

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

    comp.selectedUser.set(makeDetail({ currentPeriodEnd: '2099-03-15T12:00:00.000Z' }));
    comp.isDrawerOpen.set(true);
    fixture.detectChanges();
    expect(root.querySelector('.drawer-content')?.textContent).toContain('2099-03-15 12:00');

    comp.activeTab.set('ANNOUNCEMENTS');
    comp.announcements.set([makeAnn()]);
    comp.annLoading.set(false);
    fixture.detectChanges();

    const preview = root.querySelector('#ann-live-preview');
    expect(preview?.classList.contains('announcement-markdown-body')).toBe(true);

    // WAI-ARIA Tabs attributes, roving tabindex, and focus movement on keyboard navigation.
    const tablist = root.querySelector('.lang-tab-bar');
    expect(tablist?.getAttribute('role')).toBe('tablist');
    expect((tablist?.getAttribute('aria-label') ?? '').trim().length).toBeGreaterThan(0);
    const jaTab = root.querySelector('#ann-lang-tab-ja') as HTMLButtonElement;
    const enTab = root.querySelector('#ann-lang-tab-en') as HTMLButtonElement;
    expect(jaTab.getAttribute('aria-selected')).toBe('true');
    expect(jaTab.getAttribute('aria-controls')).toBe('ann-lang-tabpanel');
    expect(jaTab.getAttribute('tabindex')).toBe('0');
    expect(enTab.getAttribute('tabindex')).toBe('-1');
    const enFocusSpy = jest.spyOn(enTab, 'focus');
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }), 'ja');
    fixture.detectChanges();
    expect(enTab.getAttribute('aria-selected')).toBe('true');
    expect(enTab.getAttribute('tabindex')).toBe('0');
    expect(jaTab.getAttribute('tabindex')).toBe('-1');
    expect(enFocusSpy).toHaveBeenCalledTimes(1);

    const annCells = Array.from(root.querySelectorAll('.lounge-table tbody tr td'));
    expect(annCells).toHaveLength(5);
    for (const td of annCells) {
      expect((td.getAttribute('data-label') ?? '').trim().length).toBeGreaterThan(0);
    }
  });
});
