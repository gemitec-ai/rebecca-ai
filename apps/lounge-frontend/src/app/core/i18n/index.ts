import type { LoungeLanguage } from '@rebecca/types';
import { LOUNGE_COPY_EN } from './dictionaries/en';
import type { LoungeLocaleCopy } from './lounge-i18n.types';

export type { LoungeLocaleCopy, LoungeSelectOption } from './lounge-i18n.types';
export {
  LOUNGE_LANGUAGE_OPTIONS,
  LOUNGE_TIMEZONE_OPTIONS,
  buildLoungeTimezoneOptions,
  detectInitialLoungeLanguage,
  detectInitialLoungeTimezone,
  formatLoungeCopy,
  normalizeLoungeTimezoneId,
} from './lounge-locale.utils';

/**
 * Synchronous English fallback copy bundled eagerly so the shell never flashes raw keys before
 * the visitor's detected locale chunk resolves.
 */
export const LOUNGE_FALLBACK_COPY: LoungeLocaleCopy = LOUNGE_COPY_EN;

/**
 * Dynamically imports the localized dictionary chunk for the requested language so inactive
 * translations and long multi-language legal texts stay out of the initial bootstrap bundle.
 */
export async function loadLoungeDictionary(lang: LoungeLanguage): Promise<LoungeLocaleCopy> {
  switch (lang) {
    case 'ja': {
      const mod = await import('./dictionaries/ja');
      return mod.LOUNGE_COPY_JA;
    }
    case 'de': {
      const mod = await import('./dictionaries/de');
      return mod.LOUNGE_COPY_DE;
    }
    case 'pt': {
      const mod = await import('./dictionaries/pt');
      return mod.LOUNGE_COPY_PT;
    }
    case 'es': {
      const mod = await import('./dictionaries/es');
      return mod.LOUNGE_COPY_ES;
    }
    case 'zh-HK': {
      const mod = await import('./dictionaries/zh-hk');
      return mod.LOUNGE_COPY_ZH_HK;
    }
    case 'vi': {
      const mod = await import('./dictionaries/vi');
      return mod.LOUNGE_COPY_VI;
    }
    case 'th': {
      const mod = await import('./dictionaries/th');
      return mod.LOUNGE_COPY_TH;
    }
    case 'ko': {
      const mod = await import('./dictionaries/ko');
      return mod.LOUNGE_COPY_KO;
    }
    case 'en':
      return LOUNGE_COPY_EN;
  }
}
