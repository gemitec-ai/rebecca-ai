/** Strict character allowlist for Bot illustration asset identifiers surfaced via BFF image URLs. */
export const LOUNGE_GALLERY_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const GS_URI_PREFIX_PATTERN = /^gs:\/\//i;
const CANONICAL_GALLERY_BFF_PATH_PATTERN = /^\/api\/v1\/lounge\/gallery\/[A-Za-z0-9_-]{1,128}\/image$/;
const SAFE_STATIC_ASSET_PATH_PATTERN = /^\/?assets\/[^\s"'<>\\]+$/;
const SAFE_HTTPS_URL_PATTERN = /^https:\/\/[^\s"'<>\\]+$/i;
const SAFE_GCS_BUCKET_PATTERN = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const UNSAFE_URI_CONTROL_CHARS = /[\r\n\0\\]/;
const GCS_HOSTNAME_SUFFIXES = ['storage.googleapis.com', 'storage.cloud.google.com'] as const;

/**
 * Returns true when `value` is an absolute URL targeting a Google Cloud Storage host in path-style,
 * console, or virtual-hosted style. Such URLs would bypass the authenticated BFF proxy.
 */
function isGcsHostUrl(value: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(value).hostname.toLowerCase();
  } catch {
    return true;
  }
  return GCS_HOSTNAME_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
}

/** Parsed bucket and object path extracted from a canonical `gs://` Bot catalog URI. */
export interface ParsedAllowedBotImageGsUri {
  readonly bucket: string;
  readonly objectPath: string;
}

/**
 * Builds the canonical authenticated BFF relative path for streaming an unlocked Bot illustration.
 *
 * @throws Error When `assetId` is empty or fails strict safe identifier validation.
 */
export function buildLoungeGalleryImagePath(assetId: string): string {
  const cleanId = assetId.trim();
  if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
    throw new Error('Invalid Bot gallery assetId');
  }
  return `/api/v1/lounge/gallery/${encodeURIComponent(cleanId)}/image`;
}

/**
 * Rewrites persisted `gs://` Bot catalog URIs into authenticated BFF proxy paths at response
 * boundaries so raw `gs://` URIs never reach the browser. Restricts passthrough values strictly to
 * canonical BFF gallery paths, relative/root `assets/...` files, or non-GCS `https://` URLs
 * (direct Cloud Storage HTTPS URLs are rejected so they can never bypass the BFF proxy).
 */
export function resolveLoungeGalleryResponseUrl(
  rawUrl: string | undefined,
  assetId: string | undefined,
): string | undefined {
  if (typeof rawUrl !== 'string') {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || UNSAFE_URI_CONTROL_CHARS.test(trimmed)) {
    return undefined;
  }
  if (GS_URI_PREFIX_PATTERN.test(trimmed)) {
    if (typeof assetId !== 'string') {
      return undefined;
    }
    const cleanId = assetId.trim();
    if (!LOUNGE_GALLERY_ASSET_ID_PATTERN.test(cleanId)) {
      return undefined;
    }
    return buildLoungeGalleryImagePath(cleanId);
  }
  if (
    CANONICAL_GALLERY_BFF_PATH_PATTERN.test(trimmed) ||
    (SAFE_STATIC_ASSET_PATH_PATTERN.test(trimmed) && !trimmed.includes('..')) ||
    (SAFE_HTTPS_URL_PATTERN.test(trimmed) && !isGcsHostUrl(trimmed))
  ) {
    return trimmed;
  }
  return undefined;
}

/**
 * Parses and authorizes a canonical `gs://<bucket>/<objectPath>` Bot catalog URI against bucket
 * isolation rules and path-traversal guards.
 */
export function parseAllowedBotImageGsUri(
  rawUrl: string,
  allowedBucketName: string | undefined,
  forbiddenBucketName: string | undefined,
): ParsedAllowedBotImageGsUri | null {
  const trimmed = rawUrl.trim();
  if (!GS_URI_PREFIX_PATTERN.test(trimmed) || UNSAFE_URI_CONTROL_CHARS.test(trimmed)) {
    return null;
  }
  const remainder = trimmed.slice('gs://'.length);
  const slashIdx = remainder.indexOf('/');
  if (slashIdx <= 0) {
    return null;
  }
  const bucket = remainder.slice(0, slashIdx);
  const objectPath = remainder.slice(slashIdx + 1).replace(/^\/+/, '');
  if (!SAFE_GCS_BUCKET_PATTERN.test(bucket) || !objectPath) {
    return null;
  }
  const segments = objectPath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  if (forbiddenBucketName && bucket === forbiddenBucketName) {
    return null;
  }
  if (allowedBucketName && bucket !== allowedBucketName) {
    return null;
  }
  return { bucket, objectPath };
}
