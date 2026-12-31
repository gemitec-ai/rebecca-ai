import type { IPersonaDefinition } from '@rebecca/persona';
import {
  LOUNGE_HELP_CATEGORIES,
  type LoungeHelpEntryCategory,
} from '@rebecca/tools';
import type { PortalBrandConfig } from '@rebecca/types';

/** Canonical embedding model used strictly for Private Lounge FAQ / guidelines semantic search. */
export const FAQ_EMBEDDING_MODEL = 'gemini-embedding-001';

/** Target Matryoshka dimensionality for FAQ / guidelines embeddings (requires manual L2 normalization). */
export const FAQ_EMBEDDING_DIMENSIONS = 768;

/** Validated raw FAQ/guideline entry loaded from `loungeFaqEntries.json` with uninterpolated placeholders. */
export interface RawLoungeFaqEntry {
  readonly id: string;
  readonly category: LoungeHelpEntryCategory;
  readonly authoritativePath: string;
  readonly title: string;
  readonly summary: string;
}

/** Interpolation tokens resolved dynamically from the active persona and portal config. */
export interface LoungePersonaPlaceholderValues {
  readonly CHARACTER_ENGLISH_NAME: string;
  readonly CHARACTER_NAME: string;
  readonly DEFAULT_HASHTAG: string;
  readonly X_HANDLE: string;
  readonly X_URL: string;
  readonly GITHUB_URL: string;
  readonly PIXAI_URL?: string;
  readonly PIXIV_URL?: string;
  readonly YOUTUBE_URL?: string;
  readonly ORG_NAME: string;
  readonly LEGAL_OPERATOR_NAME: string;
  readonly PORTAL_ORIGIN: string;
}

const VALID_ENTRY_CATEGORIES: ReadonlySet<string> = new Set(
  LOUNGE_HELP_CATEGORIES.filter((cat) => cat !== 'all'),
);

const PLACEHOLDER_TOKEN_PATTERN = /\{\{([^{}]*)\}\}/g;

const PLACEHOLDER_KEYS: ReadonlySet<string> = new Set<keyof LoungePersonaPlaceholderValues>([
  'CHARACTER_ENGLISH_NAME',
  'CHARACTER_NAME',
  'DEFAULT_HASHTAG',
  'X_HANDLE',
  'X_URL',
  'GITHUB_URL',
  'PIXAI_URL',
  'PIXIV_URL',
  'YOUTUBE_URL',
  'ORG_NAME',
  'LEGAL_OPERATOR_NAME',
  'PORTAL_ORIGIN',
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeOptionalUrl(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Computes the Euclidean norm (`L2` length) of a non-empty finite vector.
 *
 * @throws Error When vector is empty or contains non-finite values.
 */
export function computeVectorNorm(values: readonly number[]): number {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Cannot compute norm of an empty embedding vector');
  }
  let sumSquares = 0;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Embedding vector contains non-finite value at index ${i}`);
    }
    sumSquares += val * val;
  }
  return Math.sqrt(sumSquares);
}

/**
 * Manually L2-normalizes a numeric embedding vector to unit length.
 * Required for `gemini-embedding-001` when `outputDimensionality` is below 3072.
 *
 * @throws Error When vector is empty, contains non-finite numbers, or has zero Euclidean norm.
 */
export function l2NormalizeVector(values: readonly number[]): number[] {
  const norm = computeVectorNorm(values);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error('Cannot L2-normalize a zero-norm embedding vector');
  }
  return values.map((val) => val / norm);
}

/** Computes dot product between two equal-length unit-normalized embedding vectors. */
export function dotProduct(vecA: readonly number[], vecB: readonly number[]): number {
  if (vecA.length !== vecB.length) {
    throw new Error(
      `Cannot compute dot product for mismatched vector lengths (${vecA.length} vs ${vecB.length})`,
    );
  }
  let sum = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    sum += vecA[i] * vecB[i];
  }
  return sum;
}

/**
 * Validates raw FAQ/guideline catalog JSON entries strictly at load time.
 *
 * @throws Error When dataset is empty, contains duplicate IDs, invalid categories/paths, or lacks required fields.
 */
export function parseRawLoungeFaqEntries(raw: unknown): readonly RawLoungeFaqEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('loungeFaqEntries.json must be a non-empty array');
  }
  const seenIds = new Set<string>();
  return raw.map((entry, idx): RawLoungeFaqEntry => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`loungeFaqEntries.json[${idx}] must be an object`);
    }
    const obj = entry as Record<string, unknown>;
    const id = obj['id'];
    const category = obj['category'];
    const authoritativePath = obj['authoritativePath'];
    const title = obj['title'];
    const summary = obj['summary'];

    if (!isNonEmptyString(id)) {
      throw new Error(`loungeFaqEntries.json[${idx}].id must be a non-empty string`);
    }
    if (seenIds.has(id)) {
      throw new Error(`loungeFaqEntries.json contains duplicate id "${id}"`);
    }
    seenIds.add(id);

    if (typeof category !== 'string' || !VALID_ENTRY_CATEGORIES.has(category)) {
      throw new Error(
        `loungeFaqEntries.json entry "${id}" has invalid category "${String(category)}"`,
      );
    }
    if (
      !isNonEmptyString(authoritativePath) ||
      !authoritativePath.startsWith('/') ||
      authoritativePath.startsWith('//') ||
      authoritativePath.includes('\\')
    ) {
      throw new Error(
        `loungeFaqEntries.json entry "${id}".authoritativePath must start with a single "/" and contain no backslashes`,
      );
    }
    if (!isNonEmptyString(title) || !isNonEmptyString(summary)) {
      throw new Error(
        `loungeFaqEntries.json entry "${id}" requires non-empty title and summary`,
      );
    }
    return {
      id,
      category: category as LoungeHelpEntryCategory,
      authoritativePath,
      title,
      summary,
    };
  });
}

/**
 * Resolves placeholder dictionary strictly from the active persona and portal config
 * without importing character-specific constants or fabricating misleading fallback URLs.
 *
 * @throws Error When required portal origin, handle, X URL, GitHub URL, or legal operator name is empty.
 */
export function resolveLoungePersonaPlaceholders(
  persona: IPersonaDefinition,
  portalConfig: PortalBrandConfig,
  portalOriginOverride?: string,
): LoungePersonaPlaceholderValues {
  const portalOrigin = (portalOriginOverride ?? persona.metadata.lounge.portalOrigin)
    .trim()
    .replace(/\/+$/, '');
  if (!portalOrigin) {
    throw new Error(`Persona "${persona.metadata.id}" is missing lounge.portalOrigin`);
  }
  const xHandle = persona.metadata.socialHandle.trim();
  if (!xHandle.replace(/^@+/, '')) {
    throw new Error(`Persona "${persona.metadata.id}" is missing socialHandle`);
  }
  const xUrl = portalConfig.social.xUrl.trim();
  if (!xUrl) {
    throw new Error(`Portal config for persona "${persona.metadata.id}" is missing social.xUrl`);
  }
  const githubUrl =
    normalizeOptionalUrl(portalConfig.social.githubUrl) ??
    persona.metadata.hardware.coreArchitecture.repositoryUrl.trim();
  if (!githubUrl) {
    throw new Error(`Persona "${persona.metadata.id}" is missing repository URL`);
  }
  const legalOperatorName = portalConfig.legalOperatorName.trim();
  if (!legalOperatorName) {
    throw new Error(
      `Portal config for persona "${persona.metadata.id}" is missing legalOperatorName`,
    );
  }

  return {
    CHARACTER_ENGLISH_NAME: persona.metadata.englishName,
    CHARACTER_NAME: persona.metadata.displayName,
    DEFAULT_HASHTAG: persona.metadata.defaultHashtag,
    X_HANDLE: xHandle,
    X_URL: xUrl,
    GITHUB_URL: githubUrl,
    PIXAI_URL: normalizeOptionalUrl(portalConfig.social.pixaiUrl),
    PIXIV_URL: normalizeOptionalUrl(portalConfig.social.pixivUrl),
    YOUTUBE_URL: normalizeOptionalUrl(portalConfig.social.youtubeUrl),
    ORG_NAME: persona.metadata.profile.developer,
    LEGAL_OPERATOR_NAME: legalOperatorName,
    PORTAL_ORIGIN: portalOrigin,
  };
}

/**
 * Interpolates `{{TOKEN}}` placeholders in a template string using resolved persona values.
 * Fails fast on unknown placeholders or optional social placeholders that are unconfigured.
 *
 * @throws Error When the template references an unsupported or unconfigured `{{TOKEN}}`.
 */
export function interpolatePersonaPlaceholders(
  template: string,
  values: LoungePersonaPlaceholderValues,
): string {
  return template.replace(PLACEHOLDER_TOKEN_PATTERN, (_, rawToken: string) => {
    if (!PLACEHOLDER_KEYS.has(rawToken)) {
      throw new Error(`Unknown persona placeholder "{{${rawToken}}}" in FAQ template`);
    }
    const resolved = values[rawToken as keyof LoungePersonaPlaceholderValues];
    if (resolved === undefined || resolved.trim().length === 0) {
      throw new Error(
        `Persona placeholder "{{${rawToken}}}" is not configured on the active portal config`,
      );
    }
    return resolved;
  });
}
