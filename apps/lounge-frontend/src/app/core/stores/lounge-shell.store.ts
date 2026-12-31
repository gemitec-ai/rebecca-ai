import { Injectable, computed, effect, inject, signal } from '@angular/core';
import type {
  LoungeBillingProductDto,
  LoungeLanguage,
  LoungeLegalUrlsDto,
  LoungePersonaBranding,
  LoungeProductId,
  LoungeSubscriptionStatus,
  LoungeSubscriptionTier,
} from '@rebecca/types';
import { environment } from '../../../environments/environment';
import { LoungeClientApiError } from '../errors/lounge-client.errors';
import {
  LOUNGE_FALLBACK_COPY,
  detectInitialLoungeLanguage,
  detectInitialLoungeTimezone,
  formatLoungeCopy,
  loadLoungeDictionary,
  type LoungeLocaleCopy,
} from '../i18n';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeAuthService } from '../services/lounge-auth.service';
import { isLocalLoopbackWindowOrigin } from '../utils/trusted-origin.utils';

/** Top-level UI views in the Private Lounge application. */
export type LoungeActiveView =
  | 'AUTH'
  | 'ONBOARDING'
  | 'CHAT'
  | 'GALLERY'
  | 'BILLING'
  | 'ANNOUNCEMENTS'
  | 'OPTIONS';

function cloneInitialPersonaBranding(): LoungePersonaBranding {
  return {
    ...environment.persona,
    emotionAvatarPaths: { ...environment.persona.emotionAvatarPaths },
  };
}

/**
 * Shared application shell state managing runtime configuration, active route view,
 * localized UI dictionaries, sidebar visibility, and sanitized error-message mapping.
 */
@Injectable({ providedIn: 'root' })
export class LoungeShellStore {
  private readonly configPort = inject(LoungeConfigPort, { optional: true });
  private readonly authService = inject(LoungeAuthService);
  private readonly loadedDictionaries = signal<Partial<Record<LoungeLanguage, LoungeLocaleCopy>>>({
    en: LOUNGE_FALLBACK_COPY,
  });
  private readonly inFlightDictionaries = new Map<LoungeLanguage, Promise<LoungeLocaleCopy>>();

  public readonly isProductionRuntime = signal<boolean>(true);
  public readonly isBootstrapping = signal<boolean>(true);
  public readonly configLoadError = signal<string | null>(null);
  public readonly activeView = signal<LoungeActiveView>('AUTH');
  public readonly isSidebarOpen = signal<boolean>(false);
  public readonly lang = signal<LoungeLanguage>(detectInitialLoungeLanguage());
  public readonly timezone = signal<string>(detectInitialLoungeTimezone());
  public readonly appVersion = signal<string>(environment.appVersion);
  public readonly disclaimerVersion = signal<number>(environment.disclaimerVersion);
  public readonly phase2EeaEnabled = signal<boolean>(false);
  public readonly billingEnabled = signal<boolean>(true);
  public readonly newPurchasesPaused = signal<boolean>(false);
  public readonly dailySignupCapReached = signal<boolean>(false);
  public readonly signupsPaused = signal<boolean>(false);
  public readonly contactEmail = signal<string | null>(null);
  public readonly legalUrls = signal<LoungeLegalUrlsDto | null>(null);
  public readonly isLoading = signal<boolean>(false);
  public readonly errorMessage = signal<string | null>(null);

  public readonly personaBranding = signal<LoungePersonaBranding>(cloneInitialPersonaBranding());

  public readonly personaDisplayName = computed(() => {
    const branding = this.personaBranding();
    return this.lang() === 'ja' ? branding.displayName : branding.englishName;
  });

  public readonly copy = computed<LoungeLocaleCopy>(
    () => this.loadedDictionaries()[this.lang()] ?? LOUNGE_FALLBACK_COPY,
  );

  constructor() {
    this.setDocumentLang(this.lang());
    void this.ensureLanguageLoaded(this.lang());
    effect(() => {
      const activeLang = this.lang();
      if (!this.loadedDictionaries()[activeLang]) {
        void this.ensureLanguageLoaded(activeLang);
      }
    });
  }

  /** Lazily loads and caches a single locale dictionary chunk with in-flight request deduplication. */
  public ensureLanguageLoaded(targetLang: LoungeLanguage): Promise<LoungeLocaleCopy> {
    const cached = this.loadedDictionaries()[targetLang];
    if (cached) {
      return Promise.resolve(cached);
    }
    const existingFlight = this.inFlightDictionaries.get(targetLang);
    if (existingFlight) {
      return existingFlight;
    }
    const loadPromise = loadLoungeDictionary(targetLang)
      .then((dict) => {
        this.loadedDictionaries.update((prev) => ({
          ...prev,
          [targetLang]: dict,
        }));
        return dict;
      })
      .finally(() => {
        this.inFlightDictionaries.delete(targetLang);
      });
    this.inFlightDictionaries.set(targetLang, loadPromise);
    return loadPromise;
  }

  /** Fetches runtime configuration, configures Firebase Auth, and applies branding metadata. */
  public async loadRuntimeConfig(): Promise<void> {
    if (!this.configPort) {
      return;
    }
    const config = await this.configPort.getRuntimeConfig();
    this.appVersion.set(config.appVersion);
    this.disclaimerVersion.set(config.disclaimerVersion);
    this.applyPersonaBranding(config.persona);
    this.legalUrls.set(config.legalUrls ?? null);
    this.phase2EeaEnabled.set(config.phase2EeaEnabled === true);
    if (typeof config.billingEnabled === 'boolean') {
      this.billingEnabled.set(config.billingEnabled);
    }
    this.newPurchasesPaused.set(config.newPurchasesPaused === true);
    this.dailySignupCapReached.set(config.dailySignupCapReached === true);
    this.signupsPaused.set(config.signupsPaused === true);
    if (config.contactEmail !== undefined) {
      this.contactEmail.set(config.contactEmail);
    }
    const isProdRuntime = config.production !== false || !isLocalLoopbackWindowOrigin();
    this.isProductionRuntime.set(isProdRuntime);
    this.authService.configure(config);
  }

  /** Updates pluggable persona branding signals and synchronizes `document.title`. */
  public applyPersonaBranding(branding: LoungePersonaBranding): void {
    this.personaBranding.set(branding);
    if (typeof document !== 'undefined') {
      document.title = branding.brandName;
    }
  }

  /** Synchronizes `<html lang>` cleanly when the active UI locale changes. */
  public setDocumentLang(nextLang: LoungeLanguage): void {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = nextLang;
    }
  }

  /** Interpolates `{name}` in localized copy templates using current active persona name. */
  public t(key: keyof LoungeLocaleCopy): string {
    return formatLoungeCopy(this.copy()[key], this.personaDisplayName());
  }

  /** Clears any visible error banner message. */
  public dismissError(): void {
    this.errorMessage.set(null);
  }

  /** Opens or closes the Slide-Over Sidebar triggered from the top-left hamburger icon. */
  public toggleSidebar(forceState?: boolean): void {
    this.isSidebarOpen.update((open) => (forceState !== undefined ? forceState : !open));
  }

  /** Returns localized title for any Lounge product or bonus grant identifier. */
  public getProductTitle(productId: LoungeProductId | 'UNKNOWN'): string {
    if (productId === 'TRIAL_TICKET_50') {
      return this.t('billingTrialTitle');
    }
    if (productId === 'CHARGE_TICKET_100') {
      return this.t('billingChargeTitle');
    }
    if (productId === 'STANDARD_MONTHLY') {
      return this.t('billingStandardTitle');
    }
    if (productId === 'WELCOME_BONUS_20') {
      return this.t('productWelcomeBonusTitle');
    }
    return this.t('productUnknownTitle');
  }

  /** Formats localized product price (`¥1,500/月` vs `¥500`). */
  public formatProductPrice(
    product: Pick<LoungeBillingProductDto, 'mode' | 'formattedPrice'>,
  ): string {
    return product.mode === 'subscription'
      ? `${product.formattedPrice}${this.t('billingStandardUnitSuffix')}`
      : product.formattedPrice;
  }

  /** Returns localized label for plan tier (`FREE` / `STANDARD`). */
  public getTierLabel(tier: LoungeSubscriptionTier): string {
    return tier === 'STANDARD' ? this.t('tierStandardLabel') : this.t('tierFreeLabel');
  }

  /** Returns localized label for Stripe subscription status (`ACTIVE`, `CANCELING`, etc.). */
  public getSubscriptionStatusLabel(status: LoungeSubscriptionStatus): string {
    switch (status) {
      case 'ACTIVE':
        return this.t('subStatusActiveLabel');
      case 'CANCELING':
        return this.t('subStatusCancelingLabel');
      case 'CANCELED':
        return this.t('subStatusCanceledLabel');
      case 'PAST_DUE':
        return this.t('subStatusPastDueLabel');
      case 'NONE':
        return this.t('subStatusNoneLabel');
    }
  }

  /** Maps backend API error codes and HTTP statuses cleanly into localized copy without leaking internals. */
  public mapUiError(err: unknown, fallbackKey: keyof LoungeLocaleCopy = 'errorGeneric'): string {
    const code =
      err instanceof LoungeClientApiError
        ? err.code
        : typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : undefined;
    switch (code) {
      case 'GEO_BLOCKED':
        return this.t('geoBlockedError');
      case 'GEO_UNAVAILABLE':
        return this.t('geoUnavailableError');
      case 'DISPUTE_BLOCKED':
        return this.t('billingDisputeBlockedNotice');
      case 'QUOTA_EXHAUSTED':
        return this.t('quotaExhaustedBanner');
      case 'COMING_SOON':
        return this.t('errorBillingComingSoon');
      case 'NEW_PURCHASES_PAUSED':
        return this.t('errorNewPurchasesPaused');
      case 'DAILY_SIGNUP_CAP_REACHED':
        return this.t('errorDailySignupCapReached');
      case 'TRIAL_ALREADY_USED':
        return this.t('errorTrialAlreadyUsed');
      case 'SUBSCRIPTION_ALREADY_ACTIVE':
        return this.t('errorSubscriptionAlreadyActive');
      case 'SUBSCRIPTION_ALREADY_CANCELING':
        return this.t('errorSubscriptionAlreadyCanceling');
      case 'SUBSCRIPTION_ALREADY_CANCELED':
        return this.t('errorSubscriptionAlreadyCanceled');
      case 'EU_WITHDRAWAL_UNAVAILABLE':
        return this.t('errorEuWithdrawalUnavailable');
      case 'STRIPE_CANCELLATION_FAILED':
        return this.t('deleteModalStripeErrorBanner');
      case 'UNTRUSTED_REDIRECT_URL':
        return this.t('errorUntrustedRedirectUrl');
      case 'ACCOUNT_NOT_FOUND':
        return this.t('errorAccountNotFound');
      case 'ACCOUNT_SUSPENDED':
        return this.t('errorAccountSuspended');
      case 'ACCOUNT_DELETING':
        return this.t('errorAccountDeleting');
      case 'ACCOUNT_DELETION_HELD':
        return this.t('errorAccountDeletionHeld');
      case 'ATTACHMENT_TOO_LARGE':
        return this.t('errorAttachmentTooLarge');
      case 'ATTACHMENT_UNSUPPORTED_TYPE':
        return this.t('errorAttachmentUnsupportedType');
      case 'ATTACHMENT_TOO_MANY_FILES':
        return this.t('errorAttachmentTooManyFiles');
      case 'ATTACHMENT_CORRUPT':
        return this.t('errorAttachmentCorrupt');
      case 'ATTACHMENT_DIMENSIONS_EXCEEDED':
        return this.t('errorAttachmentDimensionsExceeded');
      case 'ATTACHMENT_NOT_FOUND':
        return this.t('errorAttachmentNotFound');
      case 'MESSAGE_NOT_FOUND':
        return this.t('errorMessageNotFound');
      case 'MESSAGE_DELETE_FORBIDDEN':
        return this.t('errorMessageDeleteForbidden');
      case 'TURN_IN_PROGRESS':
        return this.t('errorTurnInProgress');
      case 'AI_TEMPORARILY_UNAVAILABLE':
        return this.t('errorAiTemporarilyUnavailable');
      default:
        break;
    }
    if (err instanceof LoungeClientApiError) {
      if (err.statusCode === 0) {
        return this.t('errorNetwork');
      }
      if (err.statusCode === 401) {
        return this.t('errorUnauthorized');
      }
      if (err.statusCode === 403) {
        return this.t('errorForbidden');
      }
      if (err.statusCode === 409) {
        return this.t('errorAccountConflict');
      }
      if (err.statusCode === 413) {
        return this.t('errorAttachmentTooLarge');
      }
      if (err.statusCode === 429) {
        return this.t('errorRateLimited');
      }
      if (err.statusCode === 503) {
        return this.t('errorAiTemporarilyUnavailable');
      }
    }
    return this.t(fallbackKey);
  }
}
