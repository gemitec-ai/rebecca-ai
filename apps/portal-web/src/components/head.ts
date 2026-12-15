import { PortalBrandConfig } from '@rebecca/types';
import { escapeHtml } from '../utils/htmlEscape.utils';

/** Options customizing head tags for specific pages */
export interface HeadOptions {
  title?: string;
  description?: string;
  ogpImage?: string;
  canonicalPath?: string;
  /** Optional robots meta directive (e.g., "noindex, nofollow, noarchive"). */
  robots?: string;
}

/**
 * Generates the common HTML <head> contents including SEO, OGP, fonts, and theme variables.
 *
 * @param config - The active portal brand configuration.
 * @param options - Page-specific overrides.
 * @returns Serialized HTML string for <head>.
 */
export function renderHead(config: PortalBrandConfig, options: HeadOptions = {}): string {
  const pageTitle = escapeHtml(
    options.title
      ? `${options.title} | ${config.displayName}`
      : `${config.displayName} (${config.englishName}) - Autonomous Personal AI | ${config.organizationName}`,
  );
  const pageDescription = escapeHtml(options.description ?? config.description);
  const robotsMeta = options.robots ? `\n  <meta name="robots" content="${escapeHtml(options.robots)}">` : '';
  const canonicalUrl = escapeHtml(`${config.canonicalUrl.replace(/\/$/, '')}${options.canonicalPath ?? ''}`);
  const ogpImage = escapeHtml(
    options.ogpImage
      ? (options.ogpImage.startsWith('http://') || options.ogpImage.startsWith('https://')
          ? options.ogpImage
          : `${config.canonicalUrl.replace(/\/$/, '')}/${options.ogpImage.replace(/^\//, '')}`)
      : `${config.canonicalUrl.replace(/\/$/, '')}/${config.assets.ogpBanner}`,
  );
  const faviconSvg = escapeHtml(config.assets.faviconSvg);
  const faviconPng = escapeHtml(config.assets.faviconPng);
  const sitemapBase = escapeHtml(config.canonicalUrl.replace(/\/$/, ''));
  const xHandle = escapeHtml(config.social.xHandle);

  return `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${pageTitle}</title>
  <meta name="title" content="${pageTitle}">
  <meta name="description" content="${pageDescription}">${robotsMeta}
  <link rel="icon" type="image/svg+xml" href="/${faviconSvg}">
  <link rel="apple-touch-icon" href="/${faviconPng}">

  <link rel="canonical" href="${canonicalUrl}">
  <link rel="sitemap" type="application/xml" title="Sitemap" href="${sitemapBase}/sitemap.xml">

  <!-- Open Graph / Social Media Cards -->
  <meta property="og:type" content="website">
  <meta property="og:url" content="${canonicalUrl}">
  <meta property="og:title" content="${pageTitle}">
  <meta property="og:description" content="${pageDescription}">
  <meta property="og:image" content="${ogpImage}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${pageTitle}">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="${xHandle}">
  <meta name="twitter:creator" content="${xHandle}">
  <meta name="twitter:url" content="${canonicalUrl}">
  <meta name="twitter:title" content="${pageTitle}">
  <meta name="twitter:description" content="${pageDescription}">
  <meta name="twitter:image" content="${ogpImage}">

  <!-- Fonts & Design System -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&family=Noto+Sans+JP:wght@300;400;500;700&display=swap">
`.trim();
}
