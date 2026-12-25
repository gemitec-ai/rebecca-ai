import { Injectable, inject, computed } from '@angular/core';
import { DASHBOARD_TRANSLATIONS_EN } from '../i18n/dashboard-translations-en.constants';
import { DASHBOARD_TRANSLATIONS_JA } from '../i18n/dashboard-translations-ja.constants';
import { SettingsService } from './settings.service';

/**
 * Type-safe dictionary mapping active language codes to localized Admin Dashboard strings.
 */
const TRANSLATIONS: Readonly<Record<'ja' | 'en', Readonly<Record<string, string>>>> = {
  ja: DASHBOARD_TRANSLATIONS_JA,
  en: DASHBOARD_TRANSLATIONS_EN,
};

/**
 * Service managing real-time language translations across the application using Angular Signals.
 */
@Injectable({
  providedIn: 'root'
})
export class TranslationService {
  private settingsService = inject(SettingsService);

  /** Active language signal ('ja' | 'en') */
  currentLang = computed<'ja' | 'en'>(() => {
    const lang = this.settingsService.selectedLang();
    return lang === 'en' ? 'en' : 'ja';
  });

  /**
   * Translates a dictionary key according to the active language.
   * Falls back to English or the key itself if not found.
   *
   * @param key - The dictionary key (e.g. 'nav.dashboard').
   * @returns The localized text string.
   */
  translate(key: string, params?: Readonly<Record<string, string | number>>): string {
    const lang = this.currentLang();
    const table = TRANSLATIONS[lang];
    let template = table[key];
    if (!template) {
      // Fallback to English
      template = TRANSLATIONS['en'][key] ?? key;
    }
    if (!params) {
      return template;
    }
    return Object.entries(params).reduce(
      (acc, [paramKey, paramValue]) => acc.replaceAll(`{${paramKey}}`, String(paramValue)),
      template,
    );
  }

  /**
   * Shorthand helper for translation.
   */
  t(key: string, params?: Readonly<Record<string, string | number>>): string {
    return this.translate(key, params);
  }
}
