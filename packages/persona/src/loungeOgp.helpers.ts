import type { PersonaLoungeSpec } from './types';

/** HTML comment marker in the Lounge SPA `index.html` shell replaced at build time. */
export const LOUNGE_OGP_META_MARKER = '<!-- @lounge-ogp-meta -->';

/** Canonical Open Graph banner dimensions shared by all persona Private Lounge OGP images. */
export const LOUNGE_OGP_IMAGE_DIMENSIONS = {
  width: 1200,
  height: 630,
} as const;

const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function assertNonBlank(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Lounge OGP field "${fieldName}" must be a non-empty string`);
  }
  if (hasControlChars(trimmed)) {
    throw new Error(`Lounge OGP field "${fieldName}" must not contain control characters`);
  }
  return trimmed;
}

function normalizePublicOrigin(rawOrigin: string): string {
  const trimmed = assertNonBlank(rawOrigin, 'publicOrigin');
  if (/[?#]/.test(trimmed)) {
    throw new Error(`Lounge OGP publicOrigin must not include query or hash: "${trimmed}"`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error(`Invalid Lounge OGP publicOrigin: "${trimmed}"`, { cause: err });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Lounge OGP publicOrigin must use http or https protocol: "${trimmed}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Lounge OGP publicOrigin must not include credentials: "${trimmed}"`);
  }
  if (parsed.pathname !== '/') {
    throw new Error(`Lounge OGP publicOrigin must not include a subpath: "${trimmed}"`);
  }
  return parsed.origin;
}

function normalizeImagePath(rawPath: string): { readonly path: string; readonly mimeType: string } {
  const trimmed = assertNonBlank(rawPath, 'imagePath');
  if (/[?#\s]/.test(trimmed)) {
    throw new Error(`Lounge OGP imagePath must not contain query, hash, or whitespace: "${trimmed}"`);
  }
  if (trimmed.includes('\\')) {
    throw new Error(`Lounge OGP imagePath must not contain backslashes: "${trimmed}"`);
  }
  if (trimmed.startsWith('//')) {
    throw new Error(`Lounge OGP imagePath must not be protocol-relative: "${trimmed}"`);
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw new Error(`Lounge OGP imagePath must be a relative asset path: "${trimmed}"`);
  }
  if (/%(?:2e|2f|5c)/i.test(trimmed)) {
    throw new Error(`Lounge OGP imagePath must not contain encoded traversal sequences: "${trimmed}"`);
  }
  const normalized = trimmed.replace(/^\//, '');
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Lounge OGP imagePath contains invalid path segment: "${trimmed}"`);
  }
  const lower = normalized.toLowerCase();
  const extEntry = Object.entries(IMAGE_MIME_TYPES).find(([ext]) => lower.endsWith(ext));
  if (!extEntry) {
    throw new Error(
      `Lounge OGP imagePath must end with one of ${Object.keys(IMAGE_MIME_TYPES).join(', ')}: "${trimmed}"`,
    );
  }
  const lastSegment = segments[segments.length - 1];
  if (lastSegment.length <= extEntry[0].length) {
    throw new Error(`Lounge OGP imagePath must include a filename before extension: "${trimmed}"`);
  }
  return { path: normalized, mimeType: extEntry[1] };
}

/**
 * Validates and normalizes a relative Private Lounge OGP image asset path and resolves its MIME type.
 * Rejects absolute URLs, protocol-relative paths, backslashes, control characters, percent-encoded
 * traversal sequences, dot segments, and unsupported extensions.
 *
 * @param rawPath - Relative asset path under the built SPA root (e.g. `assets/ogp_lounge.jpg`).
 * @returns Normalized POSIX-style relative path and detected MIME type.
 * @throws Error When the asset path violates containment or format invariants.
 */
export function normalizeLoungeOgpImagePath(rawPath: string): {
  readonly path: string;
  readonly mimeType: string;
} {
  return normalizeImagePath(rawPath);
}

function normalizeTwitterHandle(rawHandle: string): string {
  const trimmed = assertNonBlank(rawHandle, 'twitterHandle');
  if (!/^@[A-Za-z0-9_]{1,15}$/.test(trimmed)) {
    throw new Error(`Lounge OGP twitterHandle is invalid: "${trimmed}"`);
  }
  return trimmed;
}

/**
 * Renders static SEO, Open Graph, and X/Twitter Card meta tags for a persona's Private Lounge.
 *
 * @param lounge - Active persona's Private Lounge specification.
 * @param originOverride - Optional origin override (e.g. `LOUNGE_PUBLIC_ORIGIN`).
 * @returns Multi-line HTML meta tag block ready for `<head>` injection.
 * @throws Error When the origin, image path, Twitter handle, or required copy fields are invalid.
 */
export function renderLoungeOgpMeta(lounge: PersonaLoungeSpec, originOverride?: string): string {
  const trimmedOverride = originOverride?.trim();
  const origin = normalizePublicOrigin(
    trimmedOverride ? trimmedOverride : lounge.ogp.publicOrigin,
  );
  const brandName = assertNonBlank(lounge.brandName, 'brandName');
  const title = assertNonBlank(lounge.ogp.title, 'title');
  const description = assertNonBlank(lounge.ogp.description, 'description');
  const imageAlt = assertNonBlank(lounge.ogp.imageAlt, 'imageAlt');
  const image = normalizeImagePath(lounge.ogp.imagePath);
  const twitterHandle = normalizeTwitterHandle(lounge.ogp.twitterHandle);

  const canonicalUrl = `${origin}/`;
  const imageUrl = `${origin}/${image.path}`;

  const eBrandName = escapeHtml(brandName);
  const eTitle = escapeHtml(title);
  const eDescription = escapeHtml(description);
  const eImageAlt = escapeHtml(imageAlt);
  const eCanonicalUrl = escapeHtml(canonicalUrl);
  const eImageUrl = escapeHtml(imageUrl);
  const eMimeType = escapeHtml(image.mimeType);
  const eTwitterHandle = escapeHtml(twitterHandle);

  return [
    `<meta name="title" content="${eTitle}">`,
    `<meta name="description" content="${eDescription}">`,
    `<link rel="canonical" href="${eCanonicalUrl}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${eBrandName}">`,
    `<meta property="og:url" content="${eCanonicalUrl}">`,
    `<meta property="og:title" content="${eTitle}">`,
    `<meta property="og:description" content="${eDescription}">`,
    `<meta property="og:image" content="${eImageUrl}">`,
    `<meta property="og:image:type" content="${eMimeType}">`,
    `<meta property="og:image:width" content="${LOUNGE_OGP_IMAGE_DIMENSIONS.width}">`,
    `<meta property="og:image:height" content="${LOUNGE_OGP_IMAGE_DIMENSIONS.height}">`,
    `<meta property="og:image:alt" content="${eImageAlt}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:site" content="${eTwitterHandle}">`,
    `<meta name="twitter:creator" content="${eTwitterHandle}">`,
    `<meta name="twitter:url" content="${eCanonicalUrl}">`,
    `<meta name="twitter:title" content="${eTitle}">`,
    `<meta name="twitter:description" content="${eDescription}">`,
    `<meta name="twitter:image" content="${eImageUrl}">`,
    `<meta name="twitter:image:alt" content="${eImageAlt}">`,
  ].join('\n  ');
}

function findTitleElementSpan(html: string): { readonly start: number; readonly end: number } | null {
  const lower = html.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const openStart = lower.indexOf('<title', searchFrom);
    if (openStart === -1) {
      return null;
    }
    const nextChar = lower[openStart + 6];
    if (
      nextChar !== '>' &&
      nextChar !== ' ' &&
      nextChar !== '\t' &&
      nextChar !== '\n' &&
      nextChar !== '\r'
    ) {
      searchFrom = openStart + 6;
      continue;
    }
    const openEnd = lower.indexOf('>', openStart + 6);
    if (openEnd === -1) {
      return null;
    }
    const closeStart = lower.indexOf('</title>', openEnd + 1);
    if (closeStart === -1) {
      return null;
    }
    return { start: openStart, end: closeStart + 8 };
  }
  return null;
}

/**
 * Injects persona-scoped `<title>` and static Open Graph / Twitter Card tags into the Lounge SPA HTML shell.
 * Scans `<title>` with linear string indexing (zero backtracking regex) and uses a function replacer
 * so special replacement sequences (e.g. `$&`) in localized copy are preserved literally.
 *
 * @param html - Raw `index.html` content containing `<title>...</title>` and `LOUNGE_OGP_META_MARKER`.
 * @param lounge - Active persona's Private Lounge specification.
 * @param originOverride - Optional origin override (e.g. `LOUNGE_PUBLIC_ORIGIN`).
 * @returns Updated HTML document with escaped title and static OGP/Twitter Card tags.
 * @throws Error When the HTML shell is missing `<title>` or `LOUNGE_OGP_META_MARKER`, or OGP fields are invalid.
 */
export function injectLoungeOgpHtml(
  html: string,
  lounge: PersonaLoungeSpec,
  originOverride?: string,
): string {
  const titleSpan = findTitleElementSpan(html);
  if (!titleSpan) {
    throw new Error('Missing required <title> element in Lounge HTML');
  }
  const metaBlock = renderLoungeOgpMeta(lounge, originOverride);
  const escapedTitle = escapeHtml(assertNonBlank(lounge.ogp.title, 'title'));

  const withTitle =
    `${html.slice(0, titleSpan.start)}<title>${escapedTitle}</title>${html.slice(titleSpan.end)}`;
  if (!withTitle.includes(LOUNGE_OGP_META_MARKER)) {
    throw new Error(`Missing required OGP marker "${LOUNGE_OGP_META_MARKER}" in Lounge HTML`);
  }
  return withTitle.replace(LOUNGE_OGP_META_MARKER, () => metaBlock);
}
