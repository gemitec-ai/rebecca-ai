import { Component, inject } from '@angular/core';
import { DropdownComponent, type DropdownOption } from '../../../shared/components/molecules/dropdown/dropdown.component';
import { SettingsService } from '../../../core/services/settings.service';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';

@Component({
  selector: 'app-settings-page',
  standalone: true,
  imports: [DropdownComponent, TranslatePipe],
  templateUrl: './settings-page.component.html',
  styleUrl: './settings-page.component.css',
})
export class SettingsPageComponent {
  private readonly settingsService = inject(SettingsService);

  public readonly langOptions: readonly DropdownOption[] = this.settingsService.languageOptions;
  public readonly tzOptions: readonly DropdownOption[] = this.settingsService.timezoneOptions;
  public readonly selectedLang = this.settingsService.selectedLang;
  public readonly selectedTz = this.settingsService.selectedTz;

  /** Validates and persists the chosen application language code. */
  public onLanguageChange(value: string): void {
    const matched = this.langOptions.find((option) => option.value === value);
    if (matched) {
      this.settingsService.setLanguage(matched.value);
    }
  }

  /** Validates and persists the chosen IANA timezone identifier. */
  public onTimezoneChange(value: string): void {
    const matched = this.tzOptions.find((option) => option.value === value);
    if (matched) {
      this.settingsService.setTimezone(matched.value);
    }
  }
}
