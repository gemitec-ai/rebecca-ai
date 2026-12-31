import {
  getActivePersona,
  REBECCA_PORTAL_CONFIG,
  type IPersonaDefinition,
} from '@rebecca/persona';
import {
  LOUNGE_HELP_CATEGORIES,
  MAX_LOOKUP_LOUNGE_HELP_ENTRIES,
  type LoungeHelpCategory,
  type LoungeHelpEntryCategory,
  type LoungeHelpEntryResult,
  type LookupLoungeHelpResponse,
} from '@rebecca/tools';
import rawFaqEntries from '../data/loungeFaqEntries.json';
import rawFaqVectors from '../data/loungeFaqVectors.json';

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

/** Validated precomputed embedding vector record persisted in `loungeFaqVectors.json`. */
export interface LoungeFaqVectorRecord {
  readonly id: string;
  readonly values: readonly number[];
}

/** Validated metadata envelope persisted in `loungeFaqVectors.json`. */
export interface LoungeFaqVectorsDataset {
  readonly model: string;
  readonly outputDimensionality: number;
  readonly normalized: true;
  readonly generatedAt: string;
  readonly vectors: readonly LoungeFaqVectorRecord[];
}

/** Interpolation tokens resolved dynamically from the active persona definition. */
export interface LoungePersonaPlaceholderValues {
  readonly CHARACTER_ENGLISH_NAME: string;
  readonly CHARACTER_NAME: string;
  readonly DEFAULT_HASHTAG: string;
  readonly X_HANDLE: string;
  readonly PIXAI_URL: string;
  readonly ORG_NAME: string;
  readonly PORTAL_ORIGIN: string;
}

const VALID_ENTRY_CATEGORIES: ReadonlySet<string> = new Set(
  LOUNGE_HELP_CATEGORIES.filter((cat) => cat !== 'all'),
);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Manually L2-normalizes a numeric embedding vector to unit length.
 * Required for `gemini-embedding-001` when `outputDimensionality` is below 3072.
 *
 * @throws Error When vector is empty, contains non-finite numbers, or has zero Euclidean norm.
 */
export function l2NormalizeVector(values: readonly number[]): number[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Cannot L2-normalize an empty embedding vector');
  }
  let sumSquares = 0;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Embedding vector contains non-finite value at index ${i}`);
    }
    sumSquares += val * val;
  }
  const norm = Math.sqrt(sumSquares);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error('Cannot L2-normalize a zero-norm embedding vector');
  }
  return values.map((val) => val / norm);
}

/**
 * Validates raw FAQ/guideline catalog JSON entries strictly at load time.
 *
 * @throws Error When dataset is empty, contains duplicate IDs, or lacks required fields.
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
    if (!isNonEmptyString(authoritativePath) || !authoritativePath.startsWith('/')) {
      throw new Error(
        `loungeFaqEntries.json entry "${id}".authoritativePath must start with "/"`,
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
 * Validates the precomputed `loungeFaqVectors.json` dataset against expected model metadata
 * and entry IDs from `loungeFaqEntries.json`.
 *
 * @throws Error When metadata mismatches, vectors have invalid dimensions/norms, or IDs are missing/duplicated.
 */
export function parseLoungeFaqVectors(
  raw: unknown,
  expectedEntryIds?: ReadonlySet<string>,
  expectedModel: string = FAQ_EMBEDDING_MODEL,
): LoungeFaqVectorsDataset {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('loungeFaqVectors.json must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const model = obj['model'];
  const outputDimensionality = obj['outputDimensionality'];
  const normalized = obj['normalized'];
  const generatedAt = obj['generatedAt'];
  const rawVectors = obj['vectors'];

  if (!isNonEmptyString(model)) {
    throw new Error('loungeFaqVectors.json.model must be a non-empty string');
  }
  if (model !== expectedModel) {
    throw new Error(
      `loungeFaqVectors.json.model mismatch: expected "${expectedModel}", got "${model}"`,
    );
  }
  if (outputDimensionality !== FAQ_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `loungeFaqVectors.json.outputDimensionality must equal ${FAQ_EMBEDDING_DIMENSIONS}, got ${String(outputDimensionality)}`,
    );
  }
  if (normalized !== true) {
    throw new Error('loungeFaqVectors.json.normalized must be true');
  }
  if (!isNonEmptyString(generatedAt)) {
    throw new Error('loungeFaqVectors.json.generatedAt must be a non-empty string');
  }
  if (!Array.isArray(rawVectors) || rawVectors.length === 0) {
    throw new Error('loungeFaqVectors.json.vectors must be a non-empty array');
  }

  const seenIds = new Set<string>();
  const vectors: LoungeFaqVectorRecord[] = rawVectors.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`loungeFaqVectors.json.vectors[${idx}] must be an object`);
    }
    const rec = item as Record<string, unknown>;
    const id = rec['id'];
    const values = rec['values'];
    if (!isNonEmptyString(id)) {
      throw new Error(`loungeFaqVectors.json.vectors[${idx}].id must be a non-empty string`);
    }
    if (seenIds.has(id)) {
      throw new Error(`loungeFaqVectors.json contains duplicate vector id "${id}"`);
    }
    seenIds.add(id);

    if (expectedEntryIds && !expectedEntryIds.has(id)) {
      throw new Error(`loungeFaqVectors.json contains unknown entry id "${id}"`);
    }
    if (!Array.isArray(values) || values.length !== FAQ_EMBEDDING_DIMENSIONS) {
      throw new Error(
        `loungeFaqVectors.json entry "${id}" must have length ${FAQ_EMBEDDING_DIMENSIONS}`,
      );
    }
    const unitValues = l2NormalizeVector(values);
    return { id, values: unitValues };
  });

  if (expectedEntryIds) {
    for (const entryId of expectedEntryIds) {
      if (!seenIds.has(entryId)) {
        throw new Error(`loungeFaqVectors.json is missing vector for entry "${entryId}"`);
      }
    }
  }

  return {
    model,
    outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
    normalized: true,
    generatedAt,
    vectors,
  };
}

/**
 * Resolves placeholder dictionary strictly from the active persona definition without
 * hardcoding character literals in application code.
 */
export function resolveLoungePersonaPlaceholders(
  persona: IPersonaDefinition,
  portalOriginOverride?: string,
): LoungePersonaPlaceholderValues {
  const portalOrigin = (portalOriginOverride ?? persona.metadata.lounge.portalOrigin).replace(
    /\/+$/,
    '',
  );
  const matchingPortalConfig =
    persona.metadata.id === REBECCA_PORTAL_CONFIG.characterId ? REBECCA_PORTAL_CONFIG : undefined;
  const pixaiUrl = matchingPortalConfig?.social.pixaiUrl ?? `${portalOrigin}/guidelines`;

  return {
    CHARACTER_ENGLISH_NAME: persona.metadata.englishName,
    CHARACTER_NAME: persona.metadata.displayName,
    DEFAULT_HASHTAG: persona.metadata.defaultHashtag,
    X_HANDLE: persona.metadata.socialHandle,
    PIXAI_URL: pixaiUrl,
    ORG_NAME: persona.metadata.profile.developer,
    PORTAL_ORIGIN: portalOrigin,
  };
}

/**
 * Interpolates `{{TOKEN}}` placeholders in a template string using resolved persona values.
 */
export function interpolatePersonaPlaceholders(
  template: string,
  values: LoungePersonaPlaceholderValues,
): string {
  return template.replace(
    /\{\{(CHARACTER_ENGLISH_NAME|CHARACTER_NAME|DEFAULT_HASHTAG|X_HANDLE|PIXAI_URL|ORG_NAME|PORTAL_ORIGIN)\}\}/g,
    (_, token: keyof LoungePersonaPlaceholderValues) => values[token],
  );
}

/** Returns validated raw FAQ/guideline entries bundled with `lounge-backend`. */
export function getRawLoungeFaqEntries(): readonly RawLoungeFaqEntry[] {
  return parseRawLoungeFaqEntries(rawFaqEntries);
}

/** Returns persona-interpolated FAQ/guideline entries paired with authoritative absolute URLs. */
export function getInterpolatedLoungeFaqEntries(
  activePersonaId?: string,
  portalOriginOverride?: string,
): ReadonlyArray<Omit<LoungeHelpEntryResult, 'score'>> {
  const persona = getActivePersona(activePersonaId);
  const tokens = resolveLoungePersonaPlaceholders(persona, portalOriginOverride);
  return getRawLoungeFaqEntries().map((entry) => ({
    id: entry.id,
    category: entry.category,
    title: interpolatePersonaPlaceholders(entry.title, tokens),
    summary: interpolatePersonaPlaceholders(entry.summary, tokens),
    authoritativeUrl: `${tokens.PORTAL_ORIGIN}${entry.authoritativePath}`,
  }));
}

let cachedDataset: {
  readonly entriesById: ReadonlyMap<string, RawLoungeFaqEntry>;
  readonly vectors: LoungeFaqVectorsDataset;
  readonly vectorsById: ReadonlyMap<string, readonly number[]>;
} | null = null;

function getValidatedCatalog(
  expectedModel: string = FAQ_EMBEDDING_MODEL,
): NonNullable<typeof cachedDataset> {
  if (cachedDataset && cachedDataset.vectors.model === expectedModel) {
    return cachedDataset;
  }
  const entries = parseRawLoungeFaqEntries(rawFaqEntries);
  const entriesById = new Map<string, RawLoungeFaqEntry>(entries.map((e) => [e.id, e]));
  const vectors = parseLoungeFaqVectors(rawFaqVectors, new Set(entriesById.keys()), expectedModel);
  const vectorsById = new Map<string, readonly number[]>(
    vectors.vectors.map((v) => [v.id, v.values]),
  );
  cachedDataset = { entriesById, vectors, vectorsById };
  return cachedDataset;
}

/** Computes dot product between two equal-length unit-normalized embedding vectors. */
function dotProduct(vecA: readonly number[], vecB: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    sum += vecA[i] * vecB[i];
  }
  return sum;
}

/** Optional ranking controls for {@link rankLoungeHelpEntriesByVector}. */
export interface RankLoungeHelpOptions {
  readonly activePersonaId?: string;
  readonly expectedModel?: string;
  readonly portalOriginOverride?: string;
  readonly topK?: number;
  readonly entries?: readonly RawLoungeFaqEntry[];
  readonly vectorsById?: ReadonlyMap<string, readonly number[]>;
}

/**
 * Ranks Private Lounge FAQ and creative-guideline entries strictly via cosine similarity
 * over L2-normalized 768-dimensional `gemini-embedding-001` vectors.
 * Zero keyword or alias fallback is performed: invalid, empty, or zero-norm query vectors fail fast.
 *
 * @throws Error When `queryVector` is empty, wrong dimensionality, non-finite, or zero-norm.
 */
export function rankLoungeHelpEntriesByVector(
  queryVector: readonly number[],
  category: LoungeHelpCategory = 'all',
  options?: RankLoungeHelpOptions,
): LookupLoungeHelpResponse {
  if (!Array.isArray(queryVector) || queryVector.length !== FAQ_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `FAQ query embedding must have length ${FAQ_EMBEDDING_DIMENSIONS}, got ${Array.isArray(queryVector) ? queryVector.length : 'non-array'}`,
    );
  }
  const normalizedQuery = l2NormalizeVector(queryVector);
  const rawTopK = options?.topK ?? MAX_LOOKUP_LOUNGE_HELP_ENTRIES;
  if (!Number.isFinite(rawTopK)) {
    throw new Error(`topK must be a finite number, got ${String(rawTopK)}`);
  }
  const topK = Math.max(1, Math.min(MAX_LOOKUP_LOUNGE_HELP_ENTRIES, Math.trunc(rawTopK)));

  let rawEntries: readonly RawLoungeFaqEntry[];
  let vectorsById: ReadonlyMap<string, readonly number[]>;
  if (options?.entries && options?.vectorsById) {
    rawEntries = options.entries;
    vectorsById = options.vectorsById;
  } else {
    const catalog = getValidatedCatalog(options?.expectedModel);
    rawEntries = Array.from(catalog.entriesById.values());
    vectorsById = catalog.vectorsById;
  }

  const persona = getActivePersona(options?.activePersonaId);
  const tokens = resolveLoungePersonaPlaceholders(persona, options?.portalOriginOverride);

  const scored: LoungeHelpEntryResult[] = [];
  for (const entry of rawEntries) {
    if (category !== 'all' && entry.category !== category) {
      continue;
    }
    const storedVec = vectorsById.get(entry.id);
    if (!storedVec) {
      throw new Error(`Missing precomputed FAQ vector for entry "${entry.id}"`);
    }
    const score = dotProduct(normalizedQuery, storedVec);
    scored.push({
      id: entry.id,
      category: entry.category,
      title: interpolatePersonaPlaceholders(entry.title, tokens),
      summary: interpolatePersonaPlaceholders(entry.summary, tokens),
      authoritativeUrl: `${tokens.PORTAL_ORIGIN}${entry.authoritativePath}`,
      score: Math.round(score * 10000) / 10000,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const topEntries = scored.slice(0, topK);

  return {
    entries: topEntries,
    ...(topEntries.length > 0 ? { authoritativeUrl: topEntries[0].authoritativeUrl } : {}),
  };
}
