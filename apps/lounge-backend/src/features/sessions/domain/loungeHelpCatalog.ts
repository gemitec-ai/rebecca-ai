import { getActivePersona, getActivePortalConfig } from '@rebecca/persona';
import {
  MAX_LOOKUP_LOUNGE_HELP_ENTRIES,
  type LoungeHelpCategory,
  type LoungeHelpEntryResult,
  type LookupLoungeHelpResponse,
} from '@rebecca/tools';
import rawFaqEntries from '../data/loungeFaqEntries.json';
import rawFaqVectors from '../data/loungeFaqVectors.json';
import {
  computeVectorNorm,
  dotProduct,
  FAQ_EMBEDDING_DIMENSIONS,
  FAQ_EMBEDDING_MODEL,
  interpolatePersonaPlaceholders,
  l2NormalizeVector,
  parseRawLoungeFaqEntries,
  resolveLoungePersonaPlaceholders,
  type LoungePersonaPlaceholderValues,
  type RawLoungeFaqEntry,
} from './loungeHelpPlaceholders.helpers';

export {
  computeVectorNorm,
  dotProduct,
  FAQ_EMBEDDING_DIMENSIONS,
  FAQ_EMBEDDING_MODEL,
  interpolatePersonaPlaceholders,
  l2NormalizeVector,
  parseRawLoungeFaqEntries,
  resolveLoungePersonaPlaceholders,
  type LoungePersonaPlaceholderValues,
  type RawLoungeFaqEntry,
};

const UNIT_NORM_TOLERANCE = 1e-3;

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

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validates the precomputed `loungeFaqVectors.json` dataset against expected model metadata,
 * entry IDs from `loungeFaqEntries.json`, and stored unit-norm integrity.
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
    const norm = computeVectorNorm(values);
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > UNIT_NORM_TOLERANCE) {
      throw new Error(
        `loungeFaqVectors.json entry "${id}" is not L2-normalized (norm=${norm.toFixed(6)})`,
      );
    }
    return { id, values };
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
  const portalConfig = getActivePortalConfig(activePersonaId);
  const tokens = resolveLoungePersonaPlaceholders(persona, portalConfig, portalOriginOverride);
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
 * @throws Error When `queryVector` is invalid/zero-norm, `topK` is not a positive safe integer,
 *               or only one of `options.entries` / `options.vectorsById` is supplied.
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
  if (!Number.isSafeInteger(rawTopK) || rawTopK < 1) {
    throw new Error(`topK must be a positive safe integer, got ${String(rawTopK)}`);
  }
  const topK = Math.min(rawTopK, MAX_LOOKUP_LOUNGE_HELP_ENTRIES);

  const hasEntriesOverride = options?.entries !== undefined;
  const hasVectorsOverride = options?.vectorsById !== undefined;
  if (hasEntriesOverride !== hasVectorsOverride) {
    throw new Error(
      'Both options.entries and options.vectorsById must be supplied together when overriding the FAQ catalog',
    );
  }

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
  const portalConfig = getActivePortalConfig(options?.activePersonaId);
  const tokens = resolveLoungePersonaPlaceholders(
    persona,
    portalConfig,
    options?.portalOriginOverride,
  );

  const scored: LoungeHelpEntryResult[] = [];
  for (const entry of rawEntries) {
    if (category !== 'all' && entry.category !== category) {
      continue;
    }
    const storedVec = vectorsById.get(entry.id);
    if (!storedVec) {
      throw new Error(`Missing precomputed FAQ vector for entry "${entry.id}"`);
    }
    if (!Array.isArray(storedVec) || storedVec.length !== normalizedQuery.length) {
      throw new Error(
        `Precomputed FAQ vector for entry "${entry.id}" must have length ${normalizedQuery.length}`,
      );
    }
    const storedNorm = computeVectorNorm(storedVec);
    if (!Number.isFinite(storedNorm) || Math.abs(storedNorm - 1) > UNIT_NORM_TOLERANCE) {
      throw new Error(
        `Precomputed FAQ vector for entry "${entry.id}" is not L2-normalized (norm=${storedNorm.toFixed(6)})`,
      );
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
