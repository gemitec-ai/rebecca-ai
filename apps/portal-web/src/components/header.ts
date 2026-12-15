import { PortalBrandConfig } from '@rebecca/types';
import { escapeHtml } from '../utils/htmlEscape.utils';

/** Supported page contexts for header navigation routing */
export type PageContext = 'home' | 'supporters' | 'legal';

/**
 * Renders the shared navigation header with bilingual controls and character branding.
 *
 * @param config - The active portal brand configuration.
 * @param activePage - The current page context.
 * @returns Serialized HTML string for <header>.
 */
export function renderHeader(config: PortalBrandConfig, activePage: PageContext = 'home'): string {
  const isHome = activePage === 'home';
  const prefix = isHome ? '' : '/';
  const logoSvg = escapeHtml(config.assets.logoSvg);
  const orgName = escapeHtml(config.organizationName);
  const charName = escapeHtml(config.characterName);
  const charEnglishName = escapeHtml(config.characterEnglishName);
  const xUrl = escapeHtml(config.social.xUrl);

  return `
  <header>
    <div class="container">
      <div class="nav-inner">
        <a href="/" class="brand-area">
          <img src="/${logoSvg}" alt="${orgName}" class="brand-logo" width="928" height="288">
        </a>

        <ul class="nav-links">
          <li><a href="${prefix}#news"><span class="t-ja">お知らせ</span><span class="t-en">News</span></a></li>
          <li><a href="${prefix}#about"><span class="t-ja">私たちについて</span><span class="t-en">About</span></a></li>
          <li><a href="${prefix}#profile"><span class="t-ja">${charName}</span><span class="t-en">${charEnglishName}</span></a></li>
          <li><a href="${prefix}#gallery"><span class="t-ja">フォト</span><span class="t-en">Gallery</span></a></li>
          <li><a href="${prefix}#opensource"><span class="t-ja">技術公開</span><span class="t-en">Open Source</span></a></li>
          <li><a href="${isHome ? '#supporters' : '/supporters'}" class="${activePage === 'supporters' ? 'active' : ''}"><span class="t-ja">サポーター</span><span class="t-en">Supporters</span></a></li>
        </ul>

        <div class="nav-actions">
          <!-- Language Switcher -->
          <div class="lang-switcher">
            <button class="lang-btn active" id="btn-lang-ja" type="button">JA</button>
            <button class="lang-btn" id="btn-lang-en" type="button">EN</button>
          </div>

          <a href="${xUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-purple">
            <span class="t-ja">Xで話しかける</span>
            <span class="t-en">Talk on X</span>
          </a>
        </div>
      </div>
    </div>
  </header>
`.trim();
}
