import { PortalBrandConfig } from '@rebecca/types';
import { escapeHtml } from '../utils/htmlEscape.utils';

/**
 * Renders the shared footer including character profile navigation, media links, and governance terms.
 *
 * @param config - The active portal brand configuration.
 * @param includeMobileDock - Whether to render the floating mobile dock (typically on index.html).
 * @returns Serialized HTML string for <footer>.
 */
export function renderFooter(config: PortalBrandConfig, includeMobileDock = false): string {
  const currentYear = new Date().getFullYear();
  const logoSvg = escapeHtml(config.assets.logoSvg);
  const orgName = escapeHtml(config.organizationName);
  const copyrightOrgName = escapeHtml(config.organizationName.replace(/\.$/, ''));
  const charName = escapeHtml(config.characterName);
  const charEnglishName = escapeHtml(config.characterEnglishName);
  const xUrl = escapeHtml(config.social.xUrl);
  const youtubeUrl = config.social.youtubeUrl ? escapeHtml(config.social.youtubeUrl) : '';
  const pixivUrl = config.social.pixivUrl ? escapeHtml(config.social.pixivUrl) : '';
  const pixaiUrl = config.social.pixaiUrl ? escapeHtml(config.social.pixaiUrl) : '';
  const githubUrl = config.social.githubUrl ? escapeHtml(config.social.githubUrl) : '';

  const mobileDockHtml = includeMobileDock ? `
  <!-- Mobile Floating Dock -->
  <div class="mobile-dock">
    <div class="mobile-dock-inner">
      <a href="${xUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-purple"
        style="padding: 10px 16px; font-size: 13px;">
        <span class="t-ja">Xで話しかける</span>
        <span class="t-en">Talk on X</span>
      </a>
      <a href="/supporters" class="btn btn-outline"
        style="padding: 10px 12px; font-size: 13px; color: #fff;">
        <span class="t-ja">支援</span>
        <span class="t-en">Support</span>
      </a>
    </div>
  </div>` : '';

  return `
  <footer>
    <div class="container">
      <div class="footer-grid">
        <div class="footer-brand">
          <img src="/${logoSvg}" alt="${orgName}"
            style="height: 36px; width: auto; filter: brightness(1.2);" width="928" height="288" loading="lazy" decoding="async">
          <p>
            <span class="t-ja">${orgName}<br>心に寄り添うパーソナルAIをすべての人へ</span>
            <span class="t-en">${orgName}<br>Empathetic personal AI for everyone</span>
          </p>
        </div>

        <div class="footer-col">
          <h4>Navigation</h4>
          <ul>
            <li><a href="/#news"><span class="t-ja">お知らせ</span><span class="t-en">News</span></a></li>
            <li><a href="/#about"><span class="t-ja">私たちについて</span><span class="t-en">About</span></a></li>
            <li><a href="/#profile"><span class="t-ja">${charName}</span><span class="t-en">${charEnglishName}</span></a></li>
            <li><a href="/#gallery"><span class="t-ja">フォトギャラリー</span><span class="t-en">Gallery</span></a></li>
          </ul>
        </div>

        <div class="footer-col">
          <h4>Media &amp; OSS</h4>
          <ul>
            ${youtubeUrl ? `<li><a href="${youtubeUrl}" target="_blank" rel="noopener noreferrer">YouTube</a></li>` : ''}
            ${pixivUrl ? `<li><a href="${pixivUrl}" target="_blank" rel="noopener noreferrer">Pixiv</a></li>` : ''}
            ${pixaiUrl ? `<li><a href="${pixaiUrl}" target="_blank" rel="noopener noreferrer">PixAI (Official LoRA)</a></li>` : ''}
            ${githubUrl ? `<li><a href="${githubUrl}" target="_blank" rel="noopener noreferrer">Repository (OSS)</a></li>` : ''}
            <li><a href="/supporters"><span class="t-ja">サポーター・スポンサー</span><span class="t-en">Supporters &amp; Sponsors</span></a></li>
          </ul>
        </div>

        <div class="footer-col">
          <h4>Governance</h4>
          <ul>
            <li><a href="/tos"><span class="t-ja">利用規約</span><span class="t-en">Terms of Service</span></a></li>
            <li><a href="/guidelines"><span class="t-ja">二次創作ガイドライン</span><span class="t-en">Creative Guidelines</span></a></li>
            <li><a href="/privacy"><span class="t-ja">プライバシーポリシー</span><span class="t-en">Privacy Policy</span></a></li>
            <li><a href="/legal" rel="nofollow"><span class="t-ja">特定商取引法に基づく表記</span><span class="t-en">Commercial Transactions</span></a></li>
            <li><a href="/sitemap.xml"><span class="t-ja">サイトマップ (XML)</span><span class="t-en">Sitemap (XML)</span></a></li>
            <li><a href="${xUrl}" target="_blank" rel="noopener noreferrer"><span class="t-ja">お問い合わせ (X)</span><span class="t-en">Contact (X)</span></a></li>
          </ul>
        </div>
      </div>

      <div class="footer-bottom">
        <div>
          &copy; ${currentYear} ${copyrightOrgName}. Developed by AKINA. All rights reserved.
        </div>
        <div class="footer-legal-links">
          <a href="/tos"><span class="t-ja">利用規約</span><span class="t-en">Terms</span></a>
          <span>&bull;</span>
          <a href="/guidelines"><span class="t-ja">二次創作ガイドライン</span><span class="t-en">Guidelines</span></a>
          <span>&bull;</span>
          <a href="/privacy"><span class="t-ja">プライバシーポリシー</span><span class="t-en">Privacy</span></a>
          <span>&bull;</span>
          <a href="/legal" rel="nofollow"><span class="t-ja">特定商取引法に基づく表記</span><span class="t-en">Legal</span></a>
          <span>&bull;</span>
          <a href="/sitemap.xml"><span class="t-ja">サイトマップ</span><span class="t-en">Sitemap</span></a>
        </div>
      </div>
      <div class="footer-disclaimer">
        <span class="t-ja">${orgName} は、自律型パーソナルAI「${charName}」の世界観演出のために設定された研究創作プロジェクトです（運営: AKINA）。米Google LLC 等の実在企業・団体とは提携・関係ありません。</span>
        <span class="t-en">${orgName} is a research &amp; creative world-building project for the autonomous personal AI "${charEnglishName}", operated by AKINA. Not affiliated with Google LLC or any corporate entity.</span>
      </div>
    </div>
  </footer>
  ${mobileDockHtml}
`.trim();
}
