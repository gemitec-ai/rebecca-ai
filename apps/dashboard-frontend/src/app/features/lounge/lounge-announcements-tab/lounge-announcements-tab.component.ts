import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE,
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES,
  LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  LOUNGE_SUPPORTED_LANGUAGES,
  type LoungeAdminAnnouncementItemDto,
  type LoungeAnnouncementSeverity,
  type LoungeAnnouncementSourceLocale,
  type LoungeAnnouncementTargetAudience,
  type LoungeAnnouncementTranslation,
  type LoungeAnnouncementTranslations,
  type LoungeLanguage,
} from '@rebecca/types';
import {
  LOUNGE_ADMIN_REPOSITORY,
  LoungeAdminError,
} from '../../../core/ports/lounge-admin.repository';
import { SettingsService } from '../../../core/services/settings.service';
import { TranslationService } from '../../../core/services/translation.service';
import { DropdownComponent, type DropdownOption } from '../../../shared/components/molecules/dropdown/dropdown.component';
import { PaginationComponent } from '../../../shared/components/molecules/pagination/pagination.component';
import { AnnouncementMarkdownPipe } from '../../../shared/pipes/announcement-markdown.pipe';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';
import { TzDatePipe } from '../../../shared/pipes/tz-date.pipe';
import { ToastService } from '../../../shared/services/toast.service';
import { LOUNGE_ADMIN_PAGE_SIZE } from '../lounge-admin.helpers';

const ANNOUNCEMENT_SEVERITIES: readonly LoungeAnnouncementSeverity[] = ['INFO', 'IMPORTANT'];

const ANNOUNCEMENT_SEVERITY_LABEL_KEYS: Readonly<Record<LoungeAnnouncementSeverity, string>> = {
  INFO: 'lounge.ann_severity_info',
  IMPORTANT: 'lounge.ann_severity_important',
};

const ANNOUNCEMENT_TARGET_AUDIENCE_LABEL_KEYS: Readonly<
  Record<LoungeAnnouncementTargetAudience, string>
> = {
  ALL: 'lounge.ann_audience_all',
  EXISTING_ONLY: 'lounge.ann_audience_existing',
};

const ANNOUNCEMENT_SOURCE_LOCALE_LABEL_KEYS: Readonly<Record<LoungeAnnouncementSourceLocale, string>> = {
  ja: 'lounge.ann_locale_ja',
  en: 'lounge.ann_locale_en',
};

type AnnouncementDraftMap = Record<LoungeLanguage, LoungeAnnouncementTranslation>;
type AnnouncementLocaleStatus = 'COMPLETE' | 'INCOMPLETE' | 'EMPTY';

function createEmptyDraftMap(): AnnouncementDraftMap {
  return {
    ja: { title: '', content: '' },
    en: { title: '', content: '' },
    de: { title: '', content: '' },
    pt: { title: '', content: '' },
    es: { title: '', content: '' },
    'zh-HK': { title: '', content: '' },
    vi: { title: '', content: '' },
    th: { title: '', content: '' },
    ko: { title: '', content: '' },
  };
}

function hydrateDraftMap(source: LoungeAnnouncementTranslations): AnnouncementDraftMap {
  const next = createEmptyDraftMap();
  for (const lang of LOUNGE_SUPPORTED_LANGUAGES) {
    const entry = source[lang];
    if (entry !== undefined) {
      next[lang] = { title: entry.title, content: entry.content };
    }
  }
  return next;
}

/**
 * Multi-language Announcements tab for `/lounge` (#612): 9-language WAI-ARIA tabbed
 * Markdown editor with live preview, AI batch translation, overwrite confirmation,
 * and paginated CRUD table.
 */
@Component({
  selector: 'app-lounge-announcements-tab',
  standalone: true,
  imports: [
    FormsModule,
    DropdownComponent,
    PaginationComponent,
    AnnouncementMarkdownPipe,
    TranslatePipe,
    TzDatePipe,
  ],
  templateUrl: './lounge-announcements-tab.component.html',
  styleUrls: ['../lounge-admin-shared.css', './lounge-announcements-tab.component.css'],
})
export class LoungeAnnouncementsTabComponent implements OnInit {
  private readonly repo = inject(LOUNGE_ADMIN_REPOSITORY);
  private readonly settings = inject(SettingsService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(TranslationService);

  private translationRequestSeq = 0;

  public readonly severityOptions = computed<readonly DropdownOption<LoungeAnnouncementSeverity>[]>(
    () =>
      ANNOUNCEMENT_SEVERITIES.map((value) => ({
        value,
        label: this.i18n.t(ANNOUNCEMENT_SEVERITY_LABEL_KEYS[value]),
      })),
  );
  public readonly targetAudienceOptions = computed<
    readonly DropdownOption<LoungeAnnouncementTargetAudience>[]
  >(() =>
    LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES.map((value) => ({
      value,
      label: this.i18n.t(ANNOUNCEMENT_TARGET_AUDIENCE_LABEL_KEYS[value]),
    })),
  );
  public readonly sourceLocaleOptions = computed<
    readonly DropdownOption<LoungeAnnouncementSourceLocale>[]
  >(() =>
    LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES.map((value) => ({
      value,
      label: this.i18n.t(ANNOUNCEMENT_SOURCE_LOCALE_LABEL_KEYS[value]),
    })),
  );
  public readonly supportedLanguages: readonly LoungeLanguage[] = LOUNGE_SUPPORTED_LANGUAGES;
  public readonly maxAnnTitleLength = LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH;
  public readonly maxAnnContentLength = LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH;
  public readonly pageSize = LOUNGE_ADMIN_PAGE_SIZE;
  public readonly selectedTz = this.settings.selectedTz.asReadonly();

  // Announcements state
  public readonly announcements = signal<readonly LoungeAdminAnnouncementItemDto[]>([]);
  public readonly annPage = signal<number>(1);
  public readonly annTotalPages = signal<number>(1);
  public readonly annTotalItems = signal<number>(0);
  public readonly annLoading = signal<boolean>(false);
  public readonly annError = signal<boolean>(false);
  public readonly isSavingAnn = signal<boolean>(false);
  public readonly isDeletingAnn = signal<boolean>(false);
  public readonly isTranslatingAnn = signal<boolean>(false);
  public readonly isOverwriteTranslateModalOpen = signal<boolean>(false);
  public readonly editingAnnId = signal<string | null>(null);
  public readonly pendingDeleteAnn = signal<LoungeAdminAnnouncementItemDto | null>(null);
  public readonly editorMode = signal<'EDIT' | 'PREVIEW'>('EDIT');

  public readonly annSeverity = signal<LoungeAnnouncementSeverity>('INFO');
  public readonly annTargetAudience = signal<LoungeAnnouncementTargetAudience>(
    DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE,
  );
  public readonly annSourceLocale = signal<LoungeAnnouncementSourceLocale>('ja');
  public readonly activeAnnLang = signal<LoungeLanguage>('ja');
  public readonly annTranslations = signal<AnnouncementDraftMap>(createEmptyDraftMap());
  public readonly aiDraftedLocales = signal<ReadonlySet<LoungeLanguage>>(new Set());

  public readonly activeTranslation = computed<LoungeAnnouncementTranslation>(
    () => this.annTranslations()[this.activeAnnLang()],
  );

  public readonly isSourceEntryValid = computed(() => {
    const source = this.annTranslations()[this.annSourceLocale()];
    const titleLen = source.title.trim().length;
    const contentLen = source.content.trim().length;
    return (
      titleLen >= 1 &&
      titleLen <= this.maxAnnTitleLength &&
      contentLen >= 1 &&
      contentLen <= this.maxAnnContentLength
    );
  });

  public readonly missingTargetLocales = computed<readonly LoungeLanguage[]>(() => {
    const sourceLoc = this.annSourceLocale();
    const map = this.annTranslations();
    return LOUNGE_SUPPORTED_LANGUAGES.filter(
      (lang) =>
        lang !== sourceLoc &&
        map[lang].title.trim().length === 0 &&
        map[lang].content.trim().length === 0,
    );
  });

  public readonly filledTargetLocales = computed<readonly LoungeLanguage[]>(() => {
    const sourceLoc = this.annSourceLocale();
    const map = this.annTranslations();
    return LOUNGE_SUPPORTED_LANGUAGES.filter(
      (lang) =>
        lang !== sourceLoc &&
        (map[lang].title.trim().length > 0 || map[lang].content.trim().length > 0),
    );
  });

  public readonly hasIncompleteLocale = computed(() => {
    const map = this.annTranslations();
    return LOUNGE_SUPPORTED_LANGUAGES.some((lang) => {
      const titleLen = map[lang].title.trim().length;
      const contentLen = map[lang].content.trim().length;
      if (titleLen === 0 && contentLen === 0) {
        return false;
      }
      return (
        titleLen < 1 ||
        titleLen > this.maxAnnTitleLength ||
        contentLen < 1 ||
        contentLen > this.maxAnnContentLength
      );
    });
  });

  public readonly canTranslateMissing = computed(
    () =>
      !this.isTranslatingAnn() &&
      !this.isSavingAnn() &&
      this.isSourceEntryValid() &&
      this.missingTargetLocales().length > 0,
  );

  public readonly canTranslateAll = computed(
    () => !this.isTranslatingAnn() && !this.isSavingAnn() && this.isSourceEntryValid(),
  );

  public readonly canSaveAnnouncement = computed(
    () =>
      !this.isSavingAnn() &&
      !this.isTranslatingAnn() &&
      this.isSourceEntryValid() &&
      !this.hasIncompleteLocale(),
  );

  public ngOnInit(): void {
    void this.loadAnnouncements(1);
  }

  /** Closes open announcement confirmation modals when pressing Escape unless a nested control consumed it. */
  @HostListener('document:keydown.escape', ['$event'])
  public onEscapeKey(event: Event): void {
    if (event.defaultPrevented) {
      return;
    }
    if (this.isOverwriteTranslateModalOpen() && !this.isTranslatingAnn()) {
      this.isOverwriteTranslateModalOpen.set(false);
      return;
    }
    if (this.pendingDeleteAnn() && !this.isDeletingAnn()) {
      this.cancelDeleteAnnouncement();
    }
  }

  /** Fetches a 1-based paginated list of announcements for administrators. */
  public async loadAnnouncements(page: number): Promise<void> {
    this.annLoading.set(true);
    this.annError.set(false);
    try {
      const res = await this.repo.listAnnouncements(page, this.pageSize);
      this.announcements.set(res.data);
      this.annPage.set(res.meta.currentPage);
      this.annTotalPages.set(res.meta.totalPages);
      this.annTotalItems.set(res.meta.totalItems);
    } catch {
      this.annError.set(true);
      this.toast.show(this.i18n.t('lounge.ann_load_error'), 'error');
    } finally {
      this.annLoading.set(false);
    }
  }

  /** Returns the localized label for an announcement severity badge. */
  public getSeverityLabel(severity: LoungeAnnouncementSeverity): string {
    return this.i18n.t(ANNOUNCEMENT_SEVERITY_LABEL_KEYS[severity]);
  }

  /** Returns the localized label for an announcement target audience badge. */
  public getTargetAudienceLabel(audience: LoungeAnnouncementTargetAudience): string {
    return this.i18n.t(ANNOUNCEMENT_TARGET_AUDIENCE_LABEL_KEYS[audience]);
  }

  /** Updates announcement severity from custom dropdown. */
  public onSeverityChange(value: string): void {
    const matched = ANNOUNCEMENT_SEVERITIES.find((s) => s === value);
    if (matched) {
      this.annSeverity.set(matched);
    }
  }

  /** Updates announcement target audience (`ALL` or `EXISTING_ONLY`) from custom dropdown. */
  public onTargetAudienceChange(value: string): void {
    const matched = LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES.find((aud) => aud === value);
    if (matched) {
      this.annTargetAudience.set(matched);
    }
  }

  /** Updates announcement source language (`ja` or `en`) from custom dropdown. */
  public onSourceLocaleChange(value: string): void {
    if (this.isTranslatingAnn()) {
      return;
    }
    const matched = LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES.find((l) => l === value);
    if (!matched) {
      return;
    }
    this.annSourceLocale.set(matched);
    this.activeAnnLang.set(matched);
    this.clearAiDraftMarker(matched);
  }

  /** Switches the currently edited language tab in the 9-language announcement editor. */
  public selectAnnLang(lang: LoungeLanguage): void {
    this.activeAnnLang.set(lang);
  }

  /** Implements WAI-ARIA Tabs keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`). */
  public onAnnLangTabKeydown(event: KeyboardEvent, currentLang: LoungeLanguage): void {
    const idx = LOUNGE_SUPPORTED_LANGUAGES.indexOf(currentLang);
    if (idx === -1) {
      return;
    }
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % LOUNGE_SUPPORTED_LANGUAGES.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + LOUNGE_SUPPORTED_LANGUAGES.length) % LOUNGE_SUPPORTED_LANGUAGES.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = LOUNGE_SUPPORTED_LANGUAGES.length - 1;
    }
    if (nextIdx === null) {
      return;
    }
    event.preventDefault();
    const nextLang = LOUNGE_SUPPORTED_LANGUAGES[nextIdx];
    this.activeAnnLang.set(nextLang);
    const nextButton = document.getElementById(`ann-lang-tab-${nextLang}`);
    nextButton?.focus();
  }

  /** Updates the title of the active language tab and clears its AI draft marker. */
  public updateActiveTitle(value: string): void {
    const lang = this.activeAnnLang();
    this.annTranslations.update((prev) => ({
      ...prev,
      [lang]: { ...prev[lang], title: value },
    }));
    this.clearAiDraftMarker(lang);
  }

  /** Updates the Markdown body of the active language tab and clears its AI draft marker. */
  public updateActiveContent(value: string): void {
    const lang = this.activeAnnLang();
    this.annTranslations.update((prev) => ({
      ...prev,
      [lang]: { ...prev[lang], content: value },
    }));
    this.clearAiDraftMarker(lang);
  }

  /** Returns visual completion status for a single announcement language tab. */
  public getLocaleStatus(lang: LoungeLanguage): AnnouncementLocaleStatus {
    const entry = this.annTranslations()[lang];
    const titleLen = entry.title.trim().length;
    const contentLen = entry.content.trim().length;
    if (titleLen === 0 && contentLen === 0) {
      return 'EMPTY';
    }
    if (
      titleLen >= 1 &&
      titleLen <= this.maxAnnTitleLength &&
      contentLen >= 1 &&
      contentLen <= this.maxAnnContentLength
    ) {
      return 'COMPLETE';
    }
    return 'INCOMPLETE';
  }

  /** Returns whether `lang` currently contains an unedited AI-drafted translation. */
  public isAiDrafted(lang: LoungeLanguage): boolean {
    return this.aiDraftedLocales().has(lang);
  }

  /** Resolves the best display title for an announcement row in the admin table. */
  public getAnnouncementDisplayTitle(item: LoungeAdminAnnouncementItemDto): string {
    const uiLang = this.i18n.currentLang();
    return (
      item.translations[uiLang]?.title ??
      item.translations[item.sourceLocale]?.title ??
      '—'
    );
  }

  /** Returns ordered list of locales stored in an announcement's translation map. */
  public getAnnouncementLocales(item: LoungeAdminAnnouncementItemDto): LoungeLanguage[] {
    return LOUNGE_SUPPORTED_LANGUAGES.filter((lang) => item.translations[lang] !== undefined);
  }

  /** Translates only empty non-source language tabs via Gemini Structured Output. */
  public async translateMissingLanguages(): Promise<void> {
    if (!this.canTranslateMissing()) {
      return;
    }
    await this.runBatchTranslation([...this.missingTargetLocales()]);
  }

  /** Prompts for overwrite confirmation when non-source tabs already contain text. */
  public requestTranslateAllLanguages(): void {
    if (!this.canTranslateAll()) {
      return;
    }
    if (this.filledTargetLocales().length > 0) {
      this.isOverwriteTranslateModalOpen.set(true);
      return;
    }
    const sourceLoc = this.annSourceLocale();
    const targets = LOUNGE_SUPPORTED_LANGUAGES.filter((lang) => lang !== sourceLoc);
    void this.runBatchTranslation(targets);
  }

  /** Closes the overwrite confirmation modal and regenerates all 7 target language drafts. */
  public async confirmTranslateAllLanguages(): Promise<void> {
    if (!this.canTranslateAll()) {
      return;
    }
    this.isOverwriteTranslateModalOpen.set(false);
    const sourceLoc = this.annSourceLocale();
    const targets = LOUNGE_SUPPORTED_LANGUAGES.filter((lang) => lang !== sourceLoc);
    await this.runBatchTranslation(targets);
  }

  /** Loads an existing multi-language announcement into the editor form (preserves read receipts). */
  public startEditAnnouncement(item: LoungeAdminAnnouncementItemDto): void {
    if (this.isTranslatingAnn()) {
      return;
    }
    this.translationRequestSeq += 1;
    this.editingAnnId.set(item.id);
    this.annSeverity.set(item.severity);
    this.annTargetAudience.set(item.targetAudience);
    this.annSourceLocale.set(item.sourceLocale);
    this.activeAnnLang.set(item.sourceLocale);
    this.annTranslations.set(hydrateDraftMap(item.translations));
    this.aiDraftedLocales.set(new Set());
    this.editorMode.set('EDIT');
  }

  /** Resets the 9-language announcement editor back to creation mode. */
  public resetAnnouncementForm(): void {
    this.translationRequestSeq += 1;
    this.isTranslatingAnn.set(false);
    this.editingAnnId.set(null);
    this.annSeverity.set('INFO');
    this.annTargetAudience.set(DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE);
    this.annSourceLocale.set('ja');
    this.activeAnnLang.set('ja');
    this.annTranslations.set(createEmptyDraftMap());
    this.aiDraftedLocales.set(new Set());
    this.isOverwriteTranslateModalOpen.set(false);
    this.editorMode.set('EDIT');
  }

  /** Creates or updates a multi-language Private Lounge announcement. */
  public async saveAnnouncement(): Promise<void> {
    if (!this.canSaveAnnouncement()) {
      return;
    }
    this.isSavingAnn.set(true);
    try {
      const compactTranslations: LoungeAnnouncementTranslations = {};
      const draftMap = this.annTranslations();
      for (const lang of LOUNGE_SUPPORTED_LANGUAGES) {
        const title = draftMap[lang].title.trim();
        const content = draftMap[lang].content.trim();
        if (title.length > 0 && content.length > 0) {
          compactTranslations[lang] = { title, content };
        }
      }
      const payload = {
        sourceLocale: this.annSourceLocale(),
        translations: compactTranslations,
        severity: this.annSeverity(),
        targetAudience: this.annTargetAudience(),
      };
      const editId = this.editingAnnId();
      if (editId) {
        await this.repo.updateAnnouncement(editId, payload);
      } else {
        await this.repo.createAnnouncement({ ...payload, isPublished: true });
      }
      this.toast.show(this.i18n.t('lounge.ann_save_success'), 'success');
      this.resetAnnouncementForm();
      await this.loadAnnouncements(editId ? this.annPage() : 1);
    } catch {
      this.toast.show(this.i18n.t('lounge.ann_save_error'), 'error');
    } finally {
      this.isSavingAnn.set(false);
    }
  }

  /** Opens custom delete confirmation modal for an announcement. */
  public requestDeleteAnnouncement(item: LoungeAdminAnnouncementItemDto): void {
    this.pendingDeleteAnn.set(item);
  }

  /** Dismisses the delete confirmation modal without deleting. */
  public cancelDeleteAnnouncement(): void {
    this.pendingDeleteAnn.set(null);
  }

  /** Confirms deletion of an announcement and its orphaned read receipts. */
  public async confirmDeleteAnnouncement(): Promise<void> {
    const target = this.pendingDeleteAnn();
    if (!target || this.isDeletingAnn()) {
      return;
    }
    this.isDeletingAnn.set(true);
    try {
      await this.repo.deleteAnnouncement(target.id);
      this.pendingDeleteAnn.set(null);
      if (this.editingAnnId() === target.id) {
        this.resetAnnouncementForm();
      }
      this.toast.show(this.i18n.t('lounge.ann_delete_success'), 'success');
      await this.loadAnnouncements(this.annPage());
    } catch {
      this.toast.show(this.i18n.t('lounge.ann_delete_error'), 'error');
    } finally {
      this.isDeletingAnn.set(false);
    }
  }

  private clearAiDraftMarker(lang: LoungeLanguage): void {
    if (!this.aiDraftedLocales().has(lang)) {
      return;
    }
    this.aiDraftedLocales.update((prev) => {
      const next = new Set(prev);
      next.delete(lang);
      return next;
    });
  }

  private async runBatchTranslation(targetLocales: readonly LoungeLanguage[]): Promise<void> {
    const requestSeq = ++this.translationRequestSeq;
    const sourceLocale = this.annSourceLocale();
    const sourceEntry = this.annTranslations()[sourceLocale];
    this.isTranslatingAnn.set(true);
    try {
      const res = await this.repo.translateAnnouncement({
        sourceLocale,
        title: sourceEntry.title.trim(),
        content: sourceEntry.content.trim(),
        targetLocales: [...targetLocales],
      });
      if (requestSeq !== this.translationRequestSeq) {
        return;
      }
      this.annTranslations.update((prev) => {
        const next: AnnouncementDraftMap = { ...prev };
        for (const lang of targetLocales) {
          const entry = res.translations[lang];
          if (entry !== undefined) {
            next[lang] = { title: entry.title, content: entry.content };
          }
        }
        return next;
      });
      this.aiDraftedLocales.update((prev) => {
        const next = new Set(prev);
        for (const lang of targetLocales) {
          if (res.translations[lang] !== undefined) {
            next.add(lang);
          }
        }
        return next;
      });
      this.toast.show(this.i18n.t('lounge.ann_translate_success'), 'success');
    } catch (err) {
      if (requestSeq !== this.translationRequestSeq) {
        return;
      }
      this.toast.show(this.resolveTranslationErrorMessage(err), 'error');
    } finally {
      if (requestSeq === this.translationRequestSeq) {
        this.isTranslatingAnn.set(false);
      }
    }
  }

  private resolveTranslationErrorMessage(err: unknown): string {
    if (err instanceof LoungeAdminError) {
      if (err.code === 'RATE_LIMITED') {
        return this.i18n.t('lounge.ann_translate_rate_limited');
      }
      if (err.code === 'SERVICE_UNAVAILABLE') {
        return this.i18n.t('lounge.ann_translate_unavailable');
      }
      if (err.code === 'TIMEOUT') {
        return this.i18n.t('lounge.ann_translate_timeout');
      }
    }
    return this.i18n.t('lounge.ann_translate_error');
  }
}
