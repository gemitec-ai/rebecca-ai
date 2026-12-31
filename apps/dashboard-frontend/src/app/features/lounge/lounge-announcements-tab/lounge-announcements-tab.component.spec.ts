import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import type { LoungeAdminAnnouncementItemDto } from '@rebecca/types';
import {
  LOUNGE_ADMIN_REPOSITORY,
  LoungeAdminError,
  type LoungeAdminErrorCode,
  type LoungeAdminRepository,
} from '../../../core/ports/lounge-admin.repository';
import { SettingsService } from '../../../core/services/settings.service';
import { TranslationService } from '../../../core/services/translation.service';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungeAnnouncementsTabComponent } from './lounge-announcements-tab.component';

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
    targetAudience: 'EXISTING_ONLY',
    isPublished: true,
    publishedAt: '2026-12-20T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('LoungeAnnouncementsTabComponent', () => {
  let repo: jest.Mocked<LoungeAdminRepository>;
  let toast: { show: jest.Mock };
  let settings: SettingsService;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    repo = {
      getSignupCapSettings: jest.fn(),
      updateSignupCapSettings: jest.fn(),
      listUsers: jest.fn(),
      getUserDetail: jest.fn(),
      suspendUser: jest.fn(),
      unsuspendUser: jest.fn(),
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
      imports: [LoungeAnnouncementsTabComponent, HttpClientTestingModule],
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
  });

  it('manages 9-language CRUD, AI batch translation, overwrite modal, stale-response guard, and delete modal', async () => {
    const fixture = TestBed.createComponent(LoungeAnnouncementsTabComponent);
    const comp = fixture.componentInstance;

    comp.ngOnInit();
    await Promise.resolve();
    expect(comp.announcements()).toHaveLength(1);

    comp.onSeverityChange('IMPORTANT');
    comp.onSeverityChange('NOPE');
    expect(comp.annTargetAudience()).toBe('EXISTING_ONLY');
    comp.onTargetAudienceChange('ALL');
    comp.onTargetAudienceChange('NOPE');
    expect(comp.annTargetAudience()).toBe('ALL');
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
    expect(comp.missingTargetLocales()).toHaveLength(8);

    // Partial entry blocks saving until completed or cleared.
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
      targetLocales: ['en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th', 'ko'],
    });
    expect(comp.isAiDrafted('en')).toBe(true);
    expect(comp.isAiDrafted('de')).toBe(true);
    comp.selectAnnLang('en');
    comp.updateActiveTitle('Edited Release');
    expect(comp.isAiDrafted('en')).toBe(false);

    // Re-translate All prompts overwrite confirmation when target tabs already have text.
    comp.requestTranslateAllLanguages();
    expect(comp.isOverwriteTranslateModalOpen()).toBe(true);
    const consumedEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    consumedEsc.preventDefault();
    comp.onEscapeKey(consumedEsc);
    expect(comp.isOverwriteTranslateModalOpen()).toBe(true);
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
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
      targetAudience: 'ALL',
      isPublished: true,
    });

    // When target tabs are empty, requestTranslateAllLanguages runs directly without modal.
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
      targetLocales: ['en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th', 'ko'],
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
    expect(comp.activeAnnLang()).toBe('ko');
    comp.onAnnLangTabKeydown(new KeyboardEvent('keydown', { key: 'Home' }), 'ko');
    expect(comp.activeAnnLang()).toBe('ja');

    // Stale in-flight translation responses are ignored after resetAnnouncementForm().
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

    // Distinct port error codes map to exact translated toast messages.
    const i18n = TestBed.inject(TranslationService);
    const expectedToastByCode: readonly (readonly [number, LoungeAdminErrorCode, string])[] = [
      [429, 'RATE_LIMITED', i18n.t('lounge.ann_translate_rate_limited')],
      [503, 'SERVICE_UNAVAILABLE', i18n.t('lounge.ann_translate_unavailable')],
      [504, 'TIMEOUT', i18n.t('lounge.ann_translate_timeout')],
      [500, 'UNKNOWN', i18n.t('lounge.ann_translate_error')],
    ];
    comp.resetAnnouncementForm();
    comp.updateActiveTitle('Error Test');
    comp.updateActiveContent('Error Body');
    for (const [status, code, expectedMsg] of expectedToastByCode) {
      toast.show.mockClear();
      repo.translateAnnouncement.mockRejectedValueOnce(
        new LoungeAdminError('fail', status, code),
      );
      await comp.translateMissingLanguages();
      expect(toast.show).toHaveBeenCalledWith(expectedMsg, 'error');
    }

    const existing = makeAnn({ targetAudience: 'ALL' });
    comp.startEditAnnouncement(existing);
    expect(comp.editingAnnId()).toBe('ann_1');
    expect(comp.annSourceLocale()).toBe('en');
    expect(comp.annTargetAudience()).toBe('ALL');
    comp.resetAnnouncementForm();
    expect(comp.annTargetAudience()).toBe('EXISTING_ONLY');

    comp.startEditAnnouncement(existing);
    expect(comp.annTargetAudience()).toBe('ALL');
    comp.onTargetAudienceChange('EXISTING_ONLY');
    comp.updateActiveTitle('Edited Title');
    await comp.saveAnnouncement();
    expect(repo.updateAnnouncement).toHaveBeenCalledWith(
      'ann_1',
      expect.objectContaining({
        sourceLocale: 'en',
        targetAudience: 'EXISTING_ONLY',
        translations: expect.objectContaining({
          en: { title: 'Edited Title', content: 'Scheduled maintenance tonight.' },
        }),
      }),
    );
    expect(comp.annTargetAudience()).toBe('EXISTING_ONLY');

    repo.createAnnouncement.mockRejectedValueOnce(new Error('boom'));
    comp.updateActiveTitle('Will fail');
    comp.updateActiveContent('Body');
    await comp.saveAnnouncement();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    comp.startEditAnnouncement(existing);
    comp.requestDeleteAnnouncement(makeAnn());
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(comp.pendingDeleteAnn()).toBeNull();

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
  });

  it('renders WAI-ARIA tabs, markdown preview class, and responsive data-labels', async () => {
    const fixture = TestBed.createComponent(LoungeAnnouncementsTabComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;

    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();

    comp.announcements.set([makeAnn()]);
    comp.annLoading.set(false);
    fixture.detectChanges();

    const preview = root.querySelector('#ann-live-preview');
    expect(preview?.classList.contains('announcement-markdown-body')).toBe(true);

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
    expect(annCells).toHaveLength(6);
    for (const td of annCells) {
      expect((td.getAttribute('data-label') ?? '').trim().length).toBeGreaterThan(0);
    }
    expect(comp.severityOptions().map((opt) => opt.value)).toEqual(['INFO', 'IMPORTANT']);
    expect(comp.targetAudienceOptions().map((opt) => opt.value)).toEqual([
      'ALL',
      'EXISTING_ONLY',
    ]);
    expect(comp.sourceLocaleOptions().map((opt) => opt.value)).toEqual(['ja', 'en']);
    expect(annCells[1].textContent?.trim()).toBe(comp.getSeverityLabel('INFO'));
    expect(annCells[2].textContent?.trim()).toBe(comp.getTargetAudienceLabel('EXISTING_ONLY'));
    expect(annCells[2].querySelector('.status-badge')?.getAttribute('data-audience')).toBe(
      'EXISTING_ONLY',
    );
    expect(annCells[4].textContent?.trim()).toBe('2026-12-20 09:00');
    expect(annCells[4].getAttribute('title')).toBe('2026-12-20T00:00:00.000Z');
    settings.selectedTz.set('UTC');
    fixture.detectChanges();
    expect(annCells[4].textContent?.trim()).toBe('2026-12-20 00:00');
  });
});
