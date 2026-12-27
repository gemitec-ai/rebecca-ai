import { Component, DestroyRef, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import {
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  LOUNGE_SUPPORTED_LANGUAGES,
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  type LoungeAdminAnnouncementItemDto,
  type LoungeAdminUserDetailDto,
  type LoungeAdminUserStatusFilter,
  type LoungeAdminUserSummaryDto,
  type LoungeAdminUserTierFilter,
  type LoungeAnnouncementSeverity,
  type LoungeAnnouncementSourceLocale,
  type LoungeAnnouncementTranslation,
  type LoungeAnnouncementTranslations,
  type LoungeLanguage,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSubscriptionAction,
} from '@rebecca/types';
import { LOUNGE_ADMIN_REPOSITORY } from '../../../core/ports/lounge-admin.repository';
import { CopilotContextService } from '../../../core/services/copilot-context.service';
import { TranslationService } from '../../../core/services/translation.service';
import { DropdownComponent } from '../../../shared/components/molecules/dropdown/dropdown.component';
import { PaginationComponent } from '../../../shared/components/molecules/pagination/pagination.component';
import { RightDrawerComponent } from '../../../shared/components/organisms/right-drawer/right-drawer.component';
import { AnnouncementMarkdownPipe } from '../../../shared/pipes/announcement-markdown.pipe';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';
import { ToastService } from '../../../shared/services/toast.service';

/** Active tab inside the unified Admin Dashboard `/lounge` page. */
export type LoungeAdminTab = 'ACCOUNTS' | 'ANNOUNCEMENTS';

const STATUS_FILTERS: readonly LoungeAdminUserStatusFilter[] = [
  'ALL',
  'ACTIVE',
  'SUSPENDED',
  'DELETING',
];
const TIER_OPTIONS: readonly LoungeAdminUserTierFilter[] = ['ALL', 'FREE', 'STANDARD'];
const SUSPENSION_CATEGORIES: readonly LoungeSuspensionCategory[] = [
  'TOS_VIOLATION',
  'DISPUTE_HOLD',
  'COMPLIANCE_INVESTIGATION',
];
const ANNOUNCEMENT_SEVERITIES: readonly LoungeAnnouncementSeverity[] = ['INFO', 'IMPORTANT'];
const PAGE_SIZE = 20;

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
 * Unified Admin Dashboard `/lounge` page consolidating Private Lounge account management
 * with suspension controls (#611) and announcement publishing (#612).
 */
@Component({
  selector: 'app-lounge-page',
  standalone: true,
  imports: [
    FormsModule,
    DropdownComponent,
    PaginationComponent,
    RightDrawerComponent,
    AnnouncementMarkdownPipe,
    TranslatePipe,
  ],
  templateUrl: './lounge-page.component.html',
  styleUrls: ['./lounge-page.component.css'],
})
export class LoungePageComponent implements OnInit {
  private readonly repo = inject(LOUNGE_ADMIN_REPOSITORY);
  private readonly copilotContext = inject(CopilotContextService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(TranslationService);
  private readonly destroyRef = inject(DestroyRef);

  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private translationRequestSeq = 0;

  public readonly activeTab = signal<LoungeAdminTab>('ACCOUNTS');
  public readonly statusFilters = STATUS_FILTERS;
  public readonly tierOptions: string[] = [...TIER_OPTIONS];
  public readonly suspensionCategoryOptions: string[] = [...SUSPENSION_CATEGORIES];
  public readonly severityOptions: string[] = [...ANNOUNCEMENT_SEVERITIES];
  public readonly sourceLocaleOptions: string[] = [...LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES];
  public readonly supportedLanguages: readonly LoungeLanguage[] = LOUNGE_SUPPORTED_LANGUAGES;
  public readonly maxReasonLength = LOUNGE_SUSPENSION_REASON_MAX_LENGTH;
  public readonly maxAnnTitleLength = LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH;
  public readonly maxAnnContentLength = LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH;
  public readonly pageSize = PAGE_SIZE;

  // Accounts state
  public readonly users = signal<readonly LoungeAdminUserSummaryDto[]>([]);
  public readonly usersPage = signal<number>(1);
  public readonly usersTotalPages = signal<number>(1);
  public readonly usersTotalItems = signal<number>(0);
  public readonly usersLoading = signal<boolean>(false);
  public readonly usersError = signal<boolean>(false);
  public readonly searchTruncated = signal<boolean>(false);
  public readonly statusFilter = signal<LoungeAdminUserStatusFilter>('ALL');
  public readonly tierFilter = signal<LoungeAdminUserTierFilter>('ALL');
  public readonly searchInput = signal<string>('');

  // Detail drawer & suspension modal state
  public readonly isDrawerOpen = signal<boolean>(false);
  public readonly isLoadingDetail = signal<boolean>(false);
  public readonly selectedUser = signal<LoungeAdminUserDetailDto | null>(null);
  public readonly isSuspendModalOpen = signal<boolean>(false);
  public readonly isUnsuspendModalOpen = signal<boolean>(false);
  public readonly isMutatingAccount = signal<boolean>(false);

  public readonly suspendCategory = signal<LoungeSuspensionCategory>('TOS_VIOLATION');
  public readonly suspendAction =
    signal<LoungeSuspensionSubscriptionAction>('cancel_at_period_end');
  public readonly suspendReason = signal<string>('');
  public readonly confirmDisputeOverride = signal<boolean>(false);

  public readonly canConfirmUnsuspend = computed(() => {
    const user = this.selectedUser();
    if (!user || this.isMutatingAccount()) {
      return false;
    }
    if (user.suspensionSource === 'STRIPE_DISPUTE') {
      return this.confirmDisputeOverride();
    }
    return true;
  });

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

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.searchDebounceTimer !== null) {
        clearTimeout(this.searchDebounceTimer);
      }
      this.copilotContext.clearFocusedEntity();
    });
  }

  public ngOnInit(): void {
    void this.loadUsers(1);
  }

  /** Switches between Accounts and Announcements tabs inside `/lounge`. */
  public switchTab(tab: LoungeAdminTab): void {
    this.activeTab.set(tab);
    if (tab === 'ACCOUNTS') {
      void this.loadUsers(this.usersPage());
    } else {
      void this.loadAnnouncements(this.annPage());
    }
  }

  /** Updates status filter pill and refreshes account list from page 1. */
  public setStatusFilter(status: LoungeAdminUserStatusFilter): void {
    this.statusFilter.set(status);
    void this.loadUsers(1);
  }

  /** Updates tier dropdown filter and refreshes account list from page 1. */
  public onTierFilterChange(value: string): void {
    const matched = TIER_OPTIONS.find((t) => t === value);
    if (matched) {
      this.tierFilter.set(matched);
      void this.loadUsers(1);
    }
  }

  /** Debounces free-text search input before querying `/api/v1/lounge/users`. */
  public onSearchChange(value: string): void {
    this.searchInput.set(value);
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.searchDebounceTimer = null;
      void this.loadUsers(1);
    }, 300);
  }

  /** Clears search input immediately and reloads page 1. */
  public clearSearch(): void {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.searchInput.set('');
    void this.loadUsers(1);
  }

  /** Fetches a 1-based paginated list of Private Lounge user summaries. */
  public async loadUsers(page: number): Promise<void> {
    this.usersLoading.set(true);
    this.usersError.set(false);
    try {
      const res = await this.repo.listUsers({
        page,
        limit: this.pageSize,
        status: this.statusFilter(),
        tier: this.tierFilter(),
        search: this.searchInput().trim() || undefined,
      });
      this.users.set(res.data);
      this.usersPage.set(res.meta.currentPage);
      this.usersTotalPages.set(res.meta.totalPages);
      this.usersTotalItems.set(res.meta.totalItems);
      this.searchTruncated.set(res.searchTruncated === true);
    } catch {
      this.usersError.set(true);
      this.toast.show(this.i18n.t('lounge.load_users_error'), 'error');
    } finally {
      this.usersLoading.set(false);
    }
  }

  /** Opens the Right Drawer and loads full account detail metadata. */
  public async openUserDrawer(row: LoungeAdminUserSummaryDto): Promise<void> {
    this.isDrawerOpen.set(true);
    this.isLoadingDetail.set(true);
    this.selectedUser.set(null);
    this.copilotContext.clearFocusedEntity();
    try {
      const detail = await this.repo.getUserDetail(row.uid);
      this.selectedUser.set(detail);
      this.syncFocusedUserContext(detail);
    } catch {
      this.toast.show(this.i18n.t('lounge.load_users_error'), 'error');
      this.isDrawerOpen.set(false);
      this.copilotContext.clearFocusedEntity();
    } finally {
      this.isLoadingDetail.set(false);
    }
  }

  /** Closes the account detail drawer and clears active modal states. */
  public closeUserDrawer(): void {
    this.isDrawerOpen.set(false);
    this.isSuspendModalOpen.set(false);
    this.isUnsuspendModalOpen.set(false);
    this.copilotContext.clearFocusedEntity();
  }

  /** Opens the Suspend confirmation modal initialized with safe defaults. */
  public openSuspendModal(): void {
    this.suspendCategory.set('TOS_VIOLATION');
    this.suspendAction.set('cancel_at_period_end');
    this.suspendReason.set('');
    this.isSuspendModalOpen.set(true);
  }

  /** Updates suspension category from custom dropdown. */
  public onSuspendCategoryChange(value: string): void {
    const matched = SUSPENSION_CATEGORIES.find((c) => c === value);
    if (matched) {
      this.suspendCategory.set(matched);
    }
  }

  /** Executes fail-closed account suspension via Dashboard BFF -> Lounge BFF OIDC delegation. */
  public async confirmSuspend(): Promise<void> {
    const user = this.selectedUser();
    if (!user || this.isMutatingAccount()) {
      return;
    }
    this.isMutatingAccount.set(true);
    try {
      const reason = this.suspendReason().trim();
      const updated = await this.repo.suspendUser(user.uid, {
        suspensionCategory: this.suspendCategory(),
        subscriptionAction: this.suspendAction(),
        ...(reason ? { reason } : {}),
      });
      this.selectedUser.set(updated);
      this.syncFocusedUserContext(updated);
      this.isSuspendModalOpen.set(false);
      this.toast.show(this.i18n.t('lounge.toast_suspended'), 'success');
      await this.loadUsers(this.usersPage());
    } catch {
      this.toast.show(this.i18n.t('lounge.toast_action_failed'), 'error');
    } finally {
      this.isMutatingAccount.set(false);
    }
  }

  /** Closes open custom confirmation modals when pressing Escape. */
  @HostListener('document:keydown.escape')
  public onEscapeKey(): void {
    if (this.isOverwriteTranslateModalOpen() && !this.isTranslatingAnn()) {
      this.isOverwriteTranslateModalOpen.set(false);
      return;
    }
    if (this.pendingDeleteAnn() && !this.isDeletingAnn()) {
      this.cancelDeleteAnnouncement();
      return;
    }
    if (this.isSuspendModalOpen() && !this.isMutatingAccount()) {
      this.isSuspendModalOpen.set(false);
      return;
    }
    if (this.isUnsuspendModalOpen() && !this.isMutatingAccount()) {
      this.isUnsuspendModalOpen.set(false);
    }
  }

  /** Typed checkbox change handler avoiding `$any()` template casts. */
  public onDisputeOverrideChange(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.confirmDisputeOverride.set(target.checked);
    }
  }

  /** Opens the Unsuspend confirmation modal resetting dispute override confirmation. */
  public openUnsuspendModal(): void {
    this.confirmDisputeOverride.set(false);
    this.isUnsuspendModalOpen.set(true);
  }

  /** Executes account unsuspension without extending credit lot expiries. */
  public async confirmUnsuspend(): Promise<void> {
    const user = this.selectedUser();
    if (!user || !this.canConfirmUnsuspend()) {
      return;
    }
    this.isMutatingAccount.set(true);
    try {
      const updated = await this.repo.unsuspendUser(user.uid, {
        confirmDisputeOverride: this.confirmDisputeOverride(),
      });
      this.selectedUser.set(updated);
      this.syncFocusedUserContext(updated);
      this.isUnsuspendModalOpen.set(false);
      this.toast.show(this.i18n.t('lounge.toast_unsuspended'), 'success');
      await this.loadUsers(this.usersPage());
    } catch {
      this.toast.show(this.i18n.t('lounge.toast_action_failed'), 'error');
    } finally {
      this.isMutatingAccount.set(false);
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

  /** Updates announcement severity from custom dropdown. */
  public onSeverityChange(value: string): void {
    const matched = ANNOUNCEMENT_SEVERITIES.find((s) => s === value);
    if (matched) {
      this.annSeverity.set(matched);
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

  /** Switches the currently edited language tab in the 8-language announcement editor. */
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
    this.annSourceLocale.set(item.sourceLocale);
    this.activeAnnLang.set(item.sourceLocale);
    this.annTranslations.set(hydrateDraftMap(item.translations));
    this.aiDraftedLocales.set(new Set());
    this.editorMode.set('EDIT');
  }

  /** Resets the 8-language announcement editor back to creation mode. */
  public resetAnnouncementForm(): void {
    this.translationRequestSeq += 1;
    this.isTranslatingAnn.set(false);
    this.editingAnnId.set(null);
    this.annSeverity.set('INFO');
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
    if (err instanceof HttpErrorResponse) {
      if (err.status === 429) {
        return this.i18n.t('lounge.ann_translate_rate_limited');
      }
      if (err.status === 503) {
        return this.i18n.t('lounge.ann_translate_unavailable');
      }
      if (err.status === 504) {
        return this.i18n.t('lounge.ann_translate_timeout');
      }
    }
    return this.i18n.t('lounge.ann_translate_error');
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

  /** Formats an ISO timestamp for concise admin display. */
  public formatDate(iso: string | undefined | null): string {
    if (!iso) {
      return '—';
    }
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) {
      return iso;
    }
    return parsed.toISOString().slice(0, 16).replace('T', ' ');
  }

  private syncFocusedUserContext(detail: LoungeAdminUserDetailDto): void {
    const details: Record<string, unknown> = {
      status: detail.status,
      tier: detail.tier,
      subscriptionStatus: detail.subscriptionStatus,
      cancelAtPeriodEnd: detail.cancelAtPeriodEnd,
      remainingChatTurns: detail.remainingChatTurns,
      dailyRemainingTurns: detail.dailyRemainingTurns,
      dailyTurnQuota: detail.dailyTurnQuota,
      purchasedRemainingTurns: detail.purchasedRemainingTurns,
      unlockedGalleryCount: detail.unlockedGalleryCount,
      activeLotsCount: detail.activeLots.length,
      historicalLotsCount: detail.historicalLots.length,
    };
    if (detail.suspensionCategory !== undefined) {
      details['suspensionCategory'] = detail.suspensionCategory;
    }
    if (detail.suspensionSource !== undefined) {
      details['suspensionSource'] = detail.suspensionSource;
    }
    if (detail.deletionHoldUntil !== undefined) {
      details['deletionHoldUntil'] = detail.deletionHoldUntil;
    }
    this.copilotContext.setFocusedEntity({
      type: 'lounge_user',
      id: detail.uid,
      label: detail.xHandle || detail.displayName,
      details,
    });
  }
}
