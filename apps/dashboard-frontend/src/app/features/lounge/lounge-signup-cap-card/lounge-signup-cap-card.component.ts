import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LOUNGE_DAILY_SIGNUP_CAP_MAX,
  type LoungeAdminSignupCapSettingsDto,
} from '@rebecca/types';
import { LOUNGE_ADMIN_REPOSITORY } from '../../../core/ports/lounge-admin.repository';
import { SettingsService } from '../../../core/services/settings.service';
import { TranslationService } from '../../../core/services/translation.service';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';
import { TzDatePipe } from '../../../shared/pipes/tz-date.pipe';
import { ToastService } from '../../../shared/services/toast.service';

const INTEGER_PATTERN = /^\d+$/;

type CapMode = 'default' | 'paused' | 'override';

/**
 * Standalone Dark Glassmorphism control card for managing the persistent global
 * daily new sign-up cap override (`lounge_runtime_settings/global`) on `/lounge`.
 */
@Component({
  selector: 'app-lounge-signup-cap-card',
  standalone: true,
  imports: [FormsModule, TranslatePipe, TzDatePipe],
  templateUrl: './lounge-signup-cap-card.component.html',
  styleUrls: ['../lounge-admin-shared.css', './lounge-signup-cap-card.component.css'],
})
export class LoungeSignupCapCardComponent implements OnInit {
  private readonly repo = inject(LOUNGE_ADMIN_REPOSITORY);
  private readonly settingsService = inject(SettingsService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(TranslationService);

  private loadSeq = 0;

  public readonly maxCap = LOUNGE_DAILY_SIGNUP_CAP_MAX;
  public readonly selectedTz = this.settingsService.selectedTz.asReadonly();

  public readonly settings = signal<LoungeAdminSignupCapSettingsDto | null>(null);
  public readonly isLoading = signal<boolean>(false);
  public readonly hasError = signal<boolean>(false);
  public readonly isSaving = signal<boolean>(false);
  public readonly capInput = signal<string>('');
  public readonly validationError = signal<boolean>(false);
  public readonly isPauseModalOpen = signal<boolean>(false);

  public readonly capMode = computed<CapMode>(() => {
    const cap = this.settings()?.overrideCap ?? null;
    if (cap === null) {
      return 'default';
    }
    return cap === 0 ? 'paused' : 'override';
  });

  public readonly statusBadgeLabel = computed<string>(() => {
    const cap = this.settings()?.overrideCap ?? null;
    if (cap === null) {
      return this.i18n.t('lounge.signup_cap_status_default');
    }
    if (cap === 0) {
      return this.i18n.t('lounge.signup_cap_status_paused');
    }
    return this.i18n.t('lounge.signup_cap_status_override', { cap });
  });

  public readonly isResetDisabled = computed<boolean>(() => {
    const current = this.settings();
    return current === null || current.overrideCap === null || this.isSaving();
  });

  public ngOnInit(): void {
    void this.loadSettings();
  }

  /** Fetches current sign-up cap override settings and today's UTC sign-up counter. */
  public async loadSettings(): Promise<void> {
    const seq = ++this.loadSeq;
    this.isLoading.set(true);
    this.hasError.set(false);
    try {
      const data = await this.repo.getSignupCapSettings();
      if (seq !== this.loadSeq) {
        return;
      }
      this.applySettings(data);
    } catch {
      if (seq !== this.loadSeq) {
        return;
      }
      this.hasError.set(true);
      this.toast.show(this.i18n.t('lounge.signup_cap_load_error'), 'error');
    } finally {
      if (seq === this.loadSeq) {
        this.isLoading.set(false);
      }
    }
  }

  /** Normalizes numeric input values and clears stale inline validation messages. */
  public onCapInputChange(raw: string | number | null | undefined): void {
    if (raw === null || raw === undefined) {
      this.capInput.set('');
    } else {
      this.capInput.set(String(raw));
    }
    if (this.validationError()) {
      this.validationError.set(false);
    }
  }

  /** Validates the entered integer cap in `[0, 100000]` and persists it via the port. */
  public async saveCap(): Promise<void> {
    if (this.isSaving()) {
      return;
    }
    const parsed = this.parseValidCap(this.capInput());
    if (parsed === null) {
      this.validationError.set(true);
      return;
    }
    this.validationError.set(false);
    await this.persistCap(parsed, 'lounge.signup_cap_toast_saved');
  }

  /** Opens the accessible confirmation modal before pausing new sign-ups (cap `0`). */
  public openPauseModal(): void {
    if (this.isSaving() || this.capMode() === 'paused') {
      return;
    }
    this.isPauseModalOpen.set(true);
  }

  /** Closes the pause confirmation modal unless a save request is currently in flight. */
  public closePauseModal(): void {
    if (!this.isSaving()) {
      this.isPauseModalOpen.set(false);
      this.restorePauseButtonFocus();
    }
  }

  /** Confirms pausing new sign-ups by saving an override of `0`. */
  public async confirmPause(): Promise<void> {
    if (this.isSaving()) {
      return;
    }
    const succeeded = await this.persistCap(0, 'lounge.signup_cap_toast_paused');
    if (succeeded) {
      this.isPauseModalOpen.set(false);
    }
  }

  /** Clears the Firestore override (`null`) so `lounge-backend` uses its env var default. */
  public async resetToDefault(): Promise<void> {
    if (this.isResetDisabled()) {
      return;
    }
    this.validationError.set(false);
    await this.persistCap(null, 'lounge.signup_cap_toast_reset');
  }

  /** Closes the pause confirmation modal on Escape unless prevented or saving. */
  @HostListener('document:keydown.escape', ['$event'])
  public onEscapeKey(event: Event): void {
    if (event.defaultPrevented) {
      return;
    }
    if (this.isPauseModalOpen() && !this.isSaving()) {
      this.isPauseModalOpen.set(false);
      this.restorePauseButtonFocus();
    }
  }

  private restorePauseButtonFocus(): void {
    setTimeout(() => {
      const btn = document.getElementById('btn-open-pause-signup-modal');
      if (btn instanceof HTMLButtonElement && !btn.disabled) {
        btn.focus();
      }
    }, 0);
  }

  private parseValidCap(raw: string): number | null {
    const trimmed = raw.trim();
    if (!INTEGER_PATTERN.test(trimmed)) {
      return null;
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num < 0 || num > LOUNGE_DAILY_SIGNUP_CAP_MAX) {
      return null;
    }
    return num;
  }

  private applySettings(data: LoungeAdminSignupCapSettingsDto): void {
    this.settings.set(data);
    this.capInput.set(data.overrideCap === null ? '' : String(data.overrideCap));
    this.validationError.set(false);
  }

  private async persistCap(
    globalDailySignupCap: number | null,
    successToastKey: string,
  ): Promise<boolean> {
    this.loadSeq += 1;
    this.isLoading.set(false);
    this.isSaving.set(true);
    try {
      const updated = await this.repo.updateSignupCapSettings({ globalDailySignupCap });
      this.applySettings(updated);
      this.toast.show(this.i18n.t(successToastKey), 'success');
      return true;
    } catch {
      this.toast.show(this.i18n.t('lounge.signup_cap_toast_save_error'), 'error');
      return false;
    } finally {
      this.isSaving.set(false);
    }
  }
}
