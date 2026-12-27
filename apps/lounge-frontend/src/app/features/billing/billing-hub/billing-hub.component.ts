import { Component, ElementRef, computed, effect, inject, viewChild, viewChildren } from '@angular/core';
import type {
  LoungeBillingOrderItemDto,
  LoungeBillingProductDto,
  LoungeCreditLot,
  LoungeOrderStatus,
  LoungeProductId,
} from '@rebecca/types';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import type { LoungeBillingTab } from '../../../core/stores/lounge-billing.store';
import { PreCheckoutModalComponent } from '../pre-checkout-modal/pre-checkout-modal.component';

const BILLING_TABS: readonly LoungeBillingTab[] = ['PLANS', 'SUBSCRIPTION', 'HISTORY'];
const BILLING_PRODUCT_IDS: readonly Exclude<LoungeProductId, 'WELCOME_BONUS_20'>[] = [
  'TRIAL_TICKET_50',
  'CHARGE_TICKET_100',
  'STANDARD_MONTHLY',
];
const EU_WITHDRAWAL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * 3-tab Billing & Usage Hub (`Plans & Top-Ups`, `Subscription & Balance`, `Purchase History`)
 * implementing WAI-ARIA tabbed panel semantics, Stripe Customer Portal delegation,
 * container-query responsive purchase history table, and ASCT Art. 12-6 pre-checkout confirmation.
 */
@Component({
  selector: 'app-billing-hub',
  imports: [PreCheckoutModalComponent],
  templateUrl: './billing-hub.component.html',
  styleUrl: './billing-hub.component.css',
})
export class BillingHubComponent {
  public readonly facade = inject(LoungeFacadeService);

  public readonly tabs = BILLING_TABS;
  public readonly placeholderProductIds = BILLING_PRODUCT_IDS;
  private readonly tabButtons = viewChildren<ElementRef<HTMLButtonElement>>('tabBtn');
  private readonly resumeDialogRef = viewChild<ElementRef<HTMLDialogElement>>('resumeSubDialog');

  public readonly isAccountSuspended = computed(
    () => this.facade.accountSummary()?.user.status === 'SUSPENDED',
  );

  public readonly isDisputeSuspension = computed(
    () =>
      this.isAccountSuspended() &&
      this.facade.accountSummary()?.user.isDisputeSuspension === true,
  );

  public readonly isGeoBlocked = computed(() => {
    const catalog = this.facade.billingCatalog();
    return Boolean(catalog && catalog.isEeaResident && !catalog.phase2EeaEnabled);
  });

  public readonly isNewPurchasesPaused = computed(
    () =>
      this.facade.newPurchasesPaused() ||
      Boolean(this.facade.billingCatalog()?.newPurchasesPaused),
  );

  public readonly hasStripeCustomerHistory = computed(() => {
    const summary = this.facade.accountSummary();
    const detail = this.facade.subscriptionDetail();
    const orders = this.facade.billingOrders();
    if (!summary) {
      return false;
    }
    const sub = summary.subscription;
    return (
      sub.status !== 'NONE' ||
      sub.trialTicketUsed ||
      orders.length > 0 ||
      Boolean(detail?.quotaBreakdown.activeLots.some((lot) => lot.isPaid))
    );
  });

  public readonly isSubscriptionCanceling = computed(() => {
    const sub = this.facade.accountSummary()?.subscription;
    const catalogStatus = this.facade.billingCatalog()?.subscriptionStatus;
    return Boolean(
      (sub && (sub.status === 'CANCELING' || sub.cancelAtPeriodEnd)) ||
        catalogStatus === 'CANCELING',
    );
  });

  public readonly canResumeSubscription = computed(
    () =>
      this.isSubscriptionCanceling() &&
      !this.isAccountSuspended() &&
      !this.isGeoBlocked() &&
      !this.isNewPurchasesPaused(),
  );

  public readonly formattedZeroTodayCharge = computed(() => {
    const currency =
      this.facade.accountSummary()?.subscription.billingCurrency ??
      this.facade.billingCatalog()?.currency ??
      'JPY';
    return currency === 'USD' ? '$0.00' : '¥0';
  });

  public readonly canOpenCancelPortal = computed(() => {
    const sub = this.facade.accountSummary()?.subscription;
    return Boolean(
      sub && !sub.cancelAtPeriodEnd && (sub.status === 'ACTIVE' || sub.status === 'PAST_DUE'),
    );
  });

  constructor() {
    effect(() => {
      const isOpen = this.facade.pendingSubscriptionResume();
      const dialogEl = this.resumeDialogRef()?.nativeElement;
      if (!dialogEl) {
        return;
      }
      if (isOpen) {
        if (!dialogEl.open) {
          if (typeof dialogEl.showModal === 'function') {
            dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        }
      } else if (dialogEl.open || dialogEl.hasAttribute('open')) {
        if (typeof dialogEl.close === 'function') {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
      }
    });
  }

  /** Returns deterministic tab element ID used for `aria-labelledby`. */
  public tabId(tab: LoungeBillingTab): string {
    return `billing-tab-${tab.toLowerCase()}`;
  }

  /** Returns Material icon name for each Billing Hub tab. */
  public tabIcon(tab: LoungeBillingTab): string {
    if (tab === 'PLANS') {
      return 'local_offer';
    }
    if (tab === 'SUBSCRIPTION') {
      return 'account_balance_wallet';
    }
    return 'receipt_long';
  }

  /** Returns localized label for each Billing Hub tab. */
  public tabLabel(tab: LoungeBillingTab): string {
    if (tab === 'PLANS') {
      return this.facade.t('billingTabPlans');
    }
    if (tab === 'SUBSCRIPTION') {
      return this.facade.t('billingTabSubscription');
    }
    return this.facade.t('billingTabHistory');
  }

  /** Activates a Billing Hub tab on click or Enter/Space (selection by activation). */
  public selectTab(tab: LoungeBillingTab): void {
    const index = BILLING_TABS.indexOf(tab);
    const targetEl = index >= 0 ? this.tabButtons()[index]?.nativeElement : undefined;
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    void this.facade.selectBillingTab(tab);
  }

  /** Supports roving focus across single-row tabs via `ArrowLeft`, `ArrowRight`, `Home`, and `End`. */
  public onTabKeydown(event: KeyboardEvent, index: number): void {
    const buttons = this.tabButtons();
    if (buttons.length === 0) {
      return;
    }
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % buttons.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + buttons.length) % buttons.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      buttons[nextIndex]?.nativeElement.focus();
    }
  }

  /** Returns localized title for any Lounge product or bonus grant identifier. */
  public getProductTitle(productId: LoungeProductId | 'UNKNOWN'): string {
    return this.facade.getProductTitle(productId);
  }

  /** Splits trailing parenthetical unit metadata (e.g. `(+100回)`) so units never wrap mid-token. */
  public splitProductTitleParts(productId: LoungeProductId | 'UNKNOWN'): {
    readonly main: string;
    readonly suffix: string | null;
  } {
    const title = this.getProductTitle(productId);
    const match = title.match(/^(.*?)\s*(\([^()]+\))$/);
    if (!match) {
      return { main: title, suffix: null };
    }
    return { main: match[1], suffix: match[2] };
  }

  /** Returns whether a billing product is unconfigured on Stripe and shown as Coming Soon. */
  public isComingSoon(product: LoungeBillingProductDto): boolean {
    return !product.available || product.ineligibleReason === 'COMING_SOON';
  }

  /**
   * Returns whether a purchasable product is paused for new purchases, including during a
   * mid-session transition before the catalog snapshot finishes refreshing.
   */
  public isProductPaused(product: LoungeBillingProductDto): boolean {
    return (
      product.ineligibleReason === 'NEW_PURCHASES_PAUSED' ||
      (product.available && product.eligible && this.isNewPurchasesPaused())
    );
  }

  /** Returns whether the STANDARD_MONTHLY card represents an active cancel-scheduled plan eligible to resume. */
  public isCancelingStandardProduct(product: LoungeBillingProductDto): boolean {
    return (
      product.productId === 'STANDARD_MONTHLY' &&
      product.ineligibleReason === 'SUBSCRIPTION_ALREADY_ACTIVE' &&
      this.isSubscriptionCanceling()
    );
  }

  /** Opens either subscription resume confirmation or ASCT pre-checkout disclosure modal for a card action. */
  public onProductActionClick(product: LoungeBillingProductDto): void {
    if (this.isCancelingStandardProduct(product)) {
      if (this.canResumeSubscription()) {
        this.facade.requestSubscriptionResumeConfirmation();
      }
      return;
    }
    this.facade.openPreCheckoutModal(product);
  }

  /** Handles Escape key cancellation cleanly on the subscription resume dialog. */
  public onResumeDialogCancel(event: Event): void {
    event.preventDefault();
    this.facade.cancelSubscriptionResumeConfirmation();
  }

  /** Closes the subscription resume dialog when the user clicks the dimmed outer backdrop. */
  public onResumeDialogBackdropClick(event: MouseEvent): void {
    const dialogEl = this.resumeDialogRef()?.nativeElement;
    if (dialogEl && event.target === dialogEl) {
      this.facade.cancelSubscriptionResumeConfirmation();
    }
  }

  /** Returns localized description for a purchasable or placeholder product card. */
  public getProductDescription(product: Pick<LoungeBillingProductDto, 'productId'>): string {
    if (product.productId === 'TRIAL_TICKET_50') {
      return this.facade.t('billingTrialDesc');
    }
    if (product.productId === 'CHARGE_TICKET_100') {
      return this.facade.t('billingChargeDesc');
    }
    return this.facade.t('billingStandardDesc');
  }

  /** Formats localized price string (`¥1,500/月` vs `¥500` / `$9.90/mo`). */
  public formatProductPrice(product: LoungeBillingProductDto): string {
    return this.facade.formatProductPrice(product);
  }

  /** Formats minor currency units using the user's active UI locale (`JPY` zero-decimal vs `/100`). */
  public formatOrderAmount(order: Pick<LoungeBillingOrderItemDto, 'amountMinor' | 'currency'>): string {
    const value = order.currency === 'JPY' ? order.amountMinor : order.amountMinor / 100;
    try {
      return new Intl.NumberFormat(this.facade.lang(), {
        style: 'currency',
        currency: order.currency,
        minimumFractionDigits: order.currency === 'JPY' ? 0 : 2,
        maximumFractionDigits: order.currency === 'JPY' ? 0 : 2,
      }).format(value);
    } catch {
      return `${order.currency} ${value}`;
    }
  }

  /** Returns localized status label for Stripe Charge rows across all normalized statuses. */
  public getOrderStatusLabel(status: LoungeOrderStatus): string {
    switch (status) {
      case 'COMPLETED':
        return this.facade.t('orderStatusPaid');
      case 'REFUNDED':
        return this.facade.t('orderStatusRefunded');
      case 'PARTIAL_REFUNDED':
        return this.facade.t('orderStatusPartiallyRefunded');
      case 'DISPUTED':
        return this.facade.t('orderStatusDisputed');
      case 'FAILED':
        return this.facade.t('orderStatusFailed');
      case 'PENDING':
        return this.facade.t('orderStatusPending');
    }
  }

  /** Formats ISO timestamps consistently in the user's configured IANA timezone and locale. */
  public formatDateTime(iso: string | null | undefined): string {
    if (!iso) {
      return '—';
    }
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) {
      return iso;
    }
    try {
      return new Intl.DateTimeFormat(this.facade.lang(), {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: this.facade.timezone(),
      }).format(parsed);
    } catch {
      return parsed.toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  /** Returns whether a credit lot is eligible for statutory 14-day EEA withdrawal. */
  public isEligibleCreditLotWithdrawal(
    lot: LoungeCreditLot,
    phase2Eligible = false,
    nowMs: number = Date.now(),
  ): boolean {
    if (
      !phase2Eligible ||
      lot.status !== 'ACTIVE' ||
      !lot.isPaid ||
      lot.initialTurns <= 0 ||
      lot.remainingTurns !== lot.initialTurns
    ) {
      return false;
    }
    const purchasedMs = Date.parse(lot.purchasedAt);
    if (Number.isNaN(purchasedMs)) {
      return false;
    }
    const elapsedMs = nowMs - purchasedMs;
    return elapsedMs >= 0 && elapsedMs <= EU_WITHDRAWAL_WINDOW_MS;
  }

  /** Opens inline 2-step EEA withdrawal confirmation for the active monthly subscription. */
  public requestEuSubscriptionWithdrawal(): void {
    this.facade.requestEuWithdrawalConfirmation({
      targetType: 'SUBSCRIPTION',
      targetId: 'ACTIVE_SUBSCRIPTION',
      confirmedWithdrawal: true,
    });
  }

  /** Opens inline 2-step EEA withdrawal confirmation for an unconsumed paid credit lot. */
  public requestEuLotWithdrawal(lotId: string): void {
    this.facade.requestEuWithdrawalConfirmation({
      targetType: 'CREDIT_LOT',
      targetId: lotId,
      confirmedWithdrawal: true,
    });
  }
}
