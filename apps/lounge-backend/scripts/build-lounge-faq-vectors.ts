/**
 * Offline embedding builder for Private Lounge FAQ & Creative Guidelines semantic search.
 *
 * Generates `src/features/sessions/data/loungeFaqVectors.json` using `gemini-embedding-001`
 * with `taskType: 'RETRIEVAL_DOCUMENT'`, `outputDimensionality: 768`, and manual L2 normalization
 * (required for `gemini-embedding-001` below 3072 dimensions).
 *
 * Self-bootstrapping: reads `loungeFaqEntries.json` directly so it runs cleanly even before
 * `loungeFaqVectors.json` exists.
 *
 * IMPORTANT: Whenever the active persona is swapped or `loungeFaqEntries.json` /
 * `apps/portal-web/guidelines.html` / legal documents change, regenerate vectors by running:
 *
 * ```powershell
 * npx tsx apps/lounge-backend/scripts/build-lounge-faq-vectors.ts --verify
 * ```
 */

import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { getActivePersona, REBECCA_PORTAL_CONFIG } from '@rebecca/persona';

const FAQ_EMBEDDING_MODEL = 'gemini-embedding-001';
const FAQ_EMBEDDING_DIMENSIONS = 768;

const ENTRIES_PATH = path.resolve(
  __dirname,
  '..',
  'src',
  'features',
  'sessions',
  'data',
  'loungeFaqEntries.json',
);
const VECTORS_OUTPUT_PATH = path.resolve(
  __dirname,
  '..',
  'src',
  'features',
  'sessions',
  'data',
  'loungeFaqVectors.json',
);

interface RawFaqEntry {
  readonly id: string;
  readonly category: string;
  readonly authoritativePath: string;
  readonly title: string;
  readonly summary: string;
}

function loadEnvQuietly(): void {
  const localEnvPath = path.resolve(__dirname, '..', '.env');
  const rootEnvPath = path.resolve(__dirname, '..', '..', '..', '.env');
  if (fs.existsSync(localEnvPath)) {
    dotenv.config({ path: localEnvPath, quiet: true });
  }
  if (!process.env['GEMINI_API_KEY'] && fs.existsSync(rootEnvPath)) {
    dotenv.config({ path: rootEnvPath, quiet: true });
  }
}

function l2Normalize(values: readonly number[]): number[] {
  if (values.length === 0) {
    throw new Error('Cannot L2-normalize an empty embedding vector');
  }
  let sumSquares = 0;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Non-finite embedding value at index ${i}`);
    }
    sumSquares += val * val;
  }
  const norm = Math.sqrt(sumSquares);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error('Cannot L2-normalize a zero-norm embedding vector');
  }
  return values.map((val) => val / norm);
}

function parseEntries(raw: unknown): RawFaqEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('loungeFaqEntries.json must be a non-empty array');
  }
  return raw.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`loungeFaqEntries.json[${idx}] must be an object`);
    }
    const obj = item as Record<string, unknown>;
    if (
      typeof obj['id'] !== 'string' ||
      typeof obj['category'] !== 'string' ||
      typeof obj['authoritativePath'] !== 'string' ||
      typeof obj['title'] !== 'string' ||
      typeof obj['summary'] !== 'string'
    ) {
      throw new Error(`loungeFaqEntries.json[${idx}] is missing required string fields`);
    }
    return {
      id: obj['id'],
      category: obj['category'],
      authoritativePath: obj['authoritativePath'],
      title: obj['title'],
      summary: obj['summary'],
    };
  });
}

function buildPlaceholderMap(personaId: string): Readonly<Record<string, string>> {
  const persona = getActivePersona(personaId);
  const portalOrigin = persona.metadata.lounge.portalOrigin.replace(/\/+$/, '');
  const matchingPortalConfig =
    persona.metadata.id === REBECCA_PORTAL_CONFIG.characterId ? REBECCA_PORTAL_CONFIG : undefined;
  return {
    CHARACTER_ENGLISH_NAME: persona.metadata.englishName,
    CHARACTER_NAME: persona.metadata.displayName,
    DEFAULT_HASHTAG: persona.metadata.defaultHashtag,
    X_HANDLE: persona.metadata.socialHandle,
    PIXAI_URL: matchingPortalConfig?.social.pixaiUrl ?? `${portalOrigin}/guidelines`,
    ORG_NAME: persona.metadata.profile.developer,
    PORTAL_ORIGIN: portalOrigin,
  };
}

function interpolate(template: string, tokens: Readonly<Record<string, string>>): string {
  return template.replace(
    /\{\{(CHARACTER_ENGLISH_NAME|CHARACTER_NAME|DEFAULT_HASHTAG|X_HANDLE|PIXAI_URL|ORG_NAME|PORTAL_ORIGIN)\}\}/g,
    (_, token: string) => tokens[token] ?? '',
  );
}

function dot(vecA: readonly number[], vecB: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    sum += vecA[i] * vecB[i];
  }
  return sum;
}

async function embedDocument(
  ai: GoogleGenAI,
  title: string,
  text: string,
): Promise<number[]> {
  const response = await ai.models.embedContent({
    model: FAQ_EMBEDDING_MODEL,
    contents: text,
    config: {
      taskType: 'RETRIEVAL_DOCUMENT',
      title,
      outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
    },
  });
  const values = response.embeddings?.[0]?.values;
  if (!values || values.length !== FAQ_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${FAQ_EMBEDDING_DIMENSIONS}-dim embedding for "${title}", received ${values?.length ?? 0}`,
    );
  }
  return l2Normalize(values);
}

async function embedQuery(ai: GoogleGenAI, query: string): Promise<number[]> {
  const response = await ai.models.embedContent({
    model: FAQ_EMBEDDING_MODEL,
    contents: query,
    config: {
      taskType: 'RETRIEVAL_QUERY',
      outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
    },
  });
  const values = response.embeddings?.[0]?.values;
  if (!values || values.length !== FAQ_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${FAQ_EMBEDDING_DIMENSIONS}-dim query embedding, received ${values?.length ?? 0}`,
    );
  }
  return l2Normalize(values);
}

async function main(): Promise<void> {
  loadEnvQuietly();
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY must be set in environment or .env before generating FAQ vectors',
    );
  }

  const rawPersonaId = process.env['ACTIVE_PERSONA_ID']?.trim();
  const personaId = rawPersonaId && rawPersonaId.length > 0 ? rawPersonaId : undefined;
  const persona = getActivePersona(personaId);
  const tokens = buildPlaceholderMap(persona.metadata.id);
  const rawEntries = parseEntries(
    JSON.parse(fs.readFileSync(ENTRIES_PATH, 'utf8')) as unknown,
  );

  const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
  const vectors: Array<{ id: string; values: number[] }> = [];

  for (const entry of rawEntries) {
    const title = interpolate(entry.title, tokens);
    const summary = interpolate(entry.summary, tokens);
    const normalizedValues = await embedDocument(ai, title, `${title}\n${summary}`);
    // Round to 6 decimals and re-normalize so stored JSON stays compact and unit-norm.
    const rounded = normalizedValues.map((value) => Number(value.toFixed(6)));
    const renormalized = l2Normalize(rounded).map((value) => Number(value.toFixed(6)));
    vectors.push({ id: entry.id, values: renormalized });
    console.log(`[embedded] ${entry.id} (${renormalized.length}-dim, L2-normalized)`);
  }

  const dataset = {
    model: FAQ_EMBEDDING_MODEL,
    outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
    normalized: true,
    generatedAt: new Date().toISOString(),
    vectors,
  };

  fs.writeFileSync(VECTORS_OUTPUT_PATH, `${JSON.stringify(dataset, null, 2)}\n`, 'utf8');
  console.log(
    `Wrote ${vectors.length} ${FAQ_EMBEDDING_DIMENSIONS}-dim normalized vectors (${FAQ_EMBEDDING_MODEL}) to ${path.relative(process.cwd(), VECTORS_OUTPUT_PATH)}`,
  );

  if (process.argv.includes('--verify')) {
    const probeQueries = [
      'It resets every 9 jtc right?',
      `${persona.metadata.displayName}のイラストをXに投稿してもいいですか？`,
      'フォローしてないと利用できませんか？',
    ];
    for (const query of probeQueries) {
      const qVec = await embedQuery(ai, query);
      const top3 = vectors
        .map((v) => ({ id: v.id, score: Math.round(dot(qVec, v.values) * 10000) / 10000 }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);
      console.log(
        `[verify] query=${JSON.stringify(query)} top3=${top3
          .map((e) => `${e.id}(${e.score})`)
          .join(', ')}`,
      );
    }
  }
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
