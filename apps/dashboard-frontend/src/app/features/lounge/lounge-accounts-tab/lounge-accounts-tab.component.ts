import { Component, DestroyRef, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  type LoungeAdminUserDetailDto,
  type LoungeAdminUserStatusFilter,
  type LoungeAdminUserSummaryDto,
  type LoungeAdminUserTierFilter,
  type LoungeCreditLot,
  type LoungeCreditLotStatus,
  type LoungeSubscriptionStatus,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSource,
  type LoungeSuspensionSubscriptionAction,
} from '@rebecca/types';
import { LOUNGE_ADMIN_REPOSITORY } from '../../../core/ports/lounge-admin.repository';
import { CopilotContextService } from '../../../core/services/copilot-context.service';
import { SettingsService } from '../../../core/services/settings.service';
import { TranslationService } from '../../../core/services/translation.service';
import { DropdownComponent, type DropdownOption } from '../../../shared/components/molecules/dropdown/dropdown.component';
import { PaginationComponent } from '../../../shared/components/molecules/pagination/pagination.component';
import { RightDrawerComponent } from '../../../shared/components/organisms/right-drawer/right-drawer.component';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';
import { TzDatePipe } from '../../../shared/pipes/tz-date.pipe';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungeSignupCapCardComponent } from '../lounge-signup-cap-card/lounge-signup-cap-card.component';
import { LOUNGE_ADMIN_PAGE_SIZE } from '../lounge-admin.helpers';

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

const TIER_LABEL_KEYS: Readonly<Record<LoungeAdminUserTierFilter, string>> = {
  ALL: 'lounge.tier_all',
  FREE: 'lounge.tier_free',
  STANDARD: 'lounge.tier_standard',
};

const SUSPENSION_CATEGORY_LABEL_KEYS: Readonly<Record<LoungeSuspensionCategory, string>> = {
  TOS_VIOLATION: 'lounge.suspension_category_tos_violation',
  DISPUTE_HOLD: 'lounge.suspension_category_dispute_hold',
  COMPLIANCE_INVESTIGATION: 'lounge.suspension_category_compliance_investigation',
};

const SUSPENSION_SOURCE_LABEL_KEYS: Readonly<Record<LoungeSuspensionSource, string>> = {
  ADMIN: 'lounge.suspension_source_admin',
  STRIPE_DISPUTE: 'lounge.suspension_source_stripe_dispute',
};

const SUBSCRIPTION_STATUS_LABEL_KEYS: Readonly<Record<LoungeSubscriptionStatus, string>> = {
  NONE: 'lounge.sub_status_none',
  ACTIVE: 'lounge.sub_status_active',
  CANCELING: 'lounge.sub_status_canceling',
  PAST_DUE: 'lounge.sub_status_past_due',
  CANCELED: 'lounge.sub_status_canceled',
};

const CREDIT_LOT_PRODUCT_LABEL_KEYS: Readonly<Record<LoungeCreditLot['productId'], string>> = {
  WELCOME_BONUS_20: 'lounge.lot_product_welcome_bonus_20',
  TRIAL_TICKET_50: 'lounge.lot_product_trial_ticket_50',
  CHARGE_TICKET_100: 'lounge.lot_product_charge_ticket_100',
};

const CREDIT_LOT_STATUS_LABEL_KEYS: Readonly<Record<LoungeCreditLotStatus, string>> = {
  ACTIVE: 'lounge.lot_status_active',
  EXHAUSTED: 'lounge.lot_status_exhausted',
  EXPIRED: 'lounge.lot_status_expired',
  REVOKED: 'lounge.lot_status_revoked',
};

/**
 * Accounts management tab for `/lounge` (#611): filters, debounced search,
 * paginated account table, detail drawer with Copilot context sync, and
 * fail-closed Suspend / Unsuspend confirmation modals.
 */
@Component({
  selector: 'app-lounge-accounts-tab',
  standalone: true,
  imports: [
    FormsModule,
    DropdownComponent,
    LoungeSignupCapCardComponent,
    PaginationComponent,
    RightDrawerComponent,
    TranslatePipe,
    TzDatePipe,
  ],
  templateUrl: './lounge-accounts-tab.component.html',
  styleUrls: ['../lounge-admin-shared.css', './lounge-accounts-tab.component.css'],
})
export class LoungeAccountsTabComponent implements OnInit {
  private readonly repo = inject(LOUNGE_ADMIN_REPOSITORY);
  private readonly copilotContext = inject(CopilotContextService);
  private readonly settings = inject(SettingsService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(TranslationService);
  private readonly destroyRef = inject(DestroyRef);

  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private usersRequestSeq = 0;
  private detailRequestSeq = 0;

  public readonly statusFilters = STATUS_FILTERS;
  public readonly tierOptions = computed<readonly DropdownOption<LoungeAdminUserTierFilter>[]>(() =>
    TIER_OPTIONS.map((value) => ({ value, label: this.i18n.t(TIER_LABEL_KEYS[value]) })),
  );
  public readonly suspensionCategoryOptions = computed<
    readonly DropdownOption<LoungeSuspensionCategory>[]
  >(() =>
    SUSPENSION_CATEGORIES.map((value) => ({
      value,
      label: this.i18n.t(SUSPENSION_CATEGORY_LABEL_KEYS[value]),
    })),
  );
  public readonly maxReasonLength = LOUNGE_SUSPENSION_REASON_MAX_LENGTH;
  public readonly pageSize = LOUNGE_ADMIN_PAGE_SIZE;
  public readonly selectedTz = this.settings.selectedTz.asReadonly();

  // Accounts list state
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

  /** Returns the localized label for a suspension category code, or an em dash when unset. */
  public getSuspensionCategoryLabel(category: LoungeSuspensionCategory | undefined): string {
    return category ? this.i18n.t(SUSPENSION_CATEGORY_LABEL_KEYS[category]) : '—';
  }

  /** Returns the localized label for a suspension originator code, or an em dash when unset. */
  public getSuspensionSourceLabel(source: LoungeSuspensionSource | undefined): string {
    return source ? this.i18n.t(SUSPENSION_SOURCE_LABEL_KEYS[source]) : '—';
  }

  /** Returns the localized label for a subscription lifecycle status. */
  public getSubscriptionStatusLabel(status: LoungeSubscriptionStatus): string {
    return this.i18n.t(SUBSCRIPTION_STATUS_LABEL_KEYS[status]);
  }

  /** Returns the localized label for a credit lot product identifier. */
  public getCreditLotProductLabel(productId: LoungeCreditLot['productId']): string {
    return this.i18n.t(CREDIT_LOT_PRODUCT_LABEL_KEYS[productId]);
  }

  /** Returns the localized label for a credit lot lifecycle status. */
  public getCreditLotStatusLabel(status: LoungeCreditLotStatus): string {
    return this.i18n.t(CREDIT_LOT_STATUS_LABEL_KEYS[status]);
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
    const requestSeq = ++this.usersRequestSeq;
    const searchTerm = this.searchInput().trim();
    this.usersLoading.set(true);
    this.usersError.set(false);
    try {
      const res = await this.repo.listUsers({
        page,
        limit: this.pageSize,
        status: this.statusFilter(),
        tier: this.tierFilter(),
        search: searchTerm.length > 0 ? searchTerm : undefined,
      });
      if (requestSeq !== this.usersRequestSeq) {
        return;
      }
      this.users.set(res.data);
      this.usersPage.set(res.meta.currentPage);
      this.usersTotalPages.set(res.meta.totalPages);
      this.usersTotalItems.set(res.meta.totalItems);
      this.searchTruncated.set(res.searchTruncated === true);
    } catch {
      if (requestSeq !== this.usersRequestSeq) {
        return;
      }
      this.usersError.set(true);
      this.toast.show(this.i18n.t('lounge.load_users_error'), 'error');
    } finally {
      if (requestSeq === this.usersRequestSeq) {
        this.usersLoading.set(false);
      }
    }
  }

  /** Opens the Right Drawer and loads full account detail metadata. */
  public async openUserDrawer(row: LoungeAdminUserSummaryDto): Promise<void> {
    const requestSeq = ++this.detailRequestSeq;
    this.isDrawerOpen.set(true);
    this.isLoadingDetail.set(true);
    this.selectedUser.set(null);
    this.copilotContext.clearFocusedEntity();
    try {
      const detail = await this.repo.getUserDetail(row.uid);
      if (requestSeq !== this.detailRequestSeq) {
        return;
      }
      this.selectedUser.set(detail);
      this.syncFocusedUserContext(detail);
    } catch {
      if (requestSeq !== this.detailRequestSeq) {
        return;
      }
      this.toast.show(this.i18n.t('lounge.load_users_error'), 'error');
      this.isDrawerOpen.set(false);
      this.copilotContext.clearFocusedEntity();
    } finally {
      if (requestSeq === this.detailRequestSeq) {
        this.isLoadingDetail.set(false);
      }
    }
  }

  /** Closes the account detail drawer and clears active modal states. */
  public closeUserDrawer(): void {
    this.detailRequestSeq += 1;
    this.isLoadingDetail.set(false);
    this.isDrawerOpen.set(false);
    this.isSuspendModalOpen.set(false);
    this.isUnsuspendModalOpen.set(false);
    this.copilotContext.clearFocusedEntity();
  }

  /** Closes the Suspend confirmation modal unless a mutation is in flight. */
  public closeSuspendModal(): void {
    if (!this.isMutatingAccount()) {
      this.isSuspendModalOpen.set(false);
    }
  }

  /** Closes the Unsuspend confirmation modal unless a mutation is in flight. */
  public closeUnsuspendModal(): void {
    if (!this.isMutatingAccount()) {
      this.isUnsuspendModalOpen.set(false);
    }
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

  /** Closes open account confirmation modals when pressing Escape unless a nested control consumed it. */
  @HostListener('document:keydown.escape', ['$event'])
  public onEscapeKey(event: Event): void {
    if (event.defaultPrevented) {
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

  /** Typed checkbox change handler avoiding template casts. */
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
      label: detail.xHandle.length > 0 ? detail.xHandle : detail.displayName,
      details,
    });
  }
}
