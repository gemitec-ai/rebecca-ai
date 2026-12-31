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
import { getActivePersona, getActivePortalConfig } from '@rebecca/persona';
import {
  dotProduct,
  FAQ_EMBEDDING_DIMENSIONS,
  FAQ_EMBEDDING_MODEL,
  interpolatePersonaPlaceholders,
  l2NormalizeVector,
  parseRawLoungeFaqEntries,
  resolveLoungePersonaPlaceholders,
} from '../src/features/sessions/domain/loungeHelpPlaceholders.helpers';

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
  return l2NormalizeVector(values);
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
  return l2NormalizeVector(values);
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
  const portalConfig = getActivePortalConfig(persona.metadata.id);
  const tokens = resolveLoungePersonaPlaceholders(persona, portalConfig);
  const rawEntries = parseRawLoungeFaqEntries(
    JSON.parse(fs.readFileSync(ENTRIES_PATH, 'utf8')) as unknown,
  );

  const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
  const vectors: Array<{ id: string; values: number[] }> = [];

  for (const entry of rawEntries) {
    const title = interpolatePersonaPlaceholders(entry.title, tokens);
    const summary = interpolatePersonaPlaceholders(entry.summary, tokens);
    const normalizedValues = await embedDocument(ai, title, `${title}\n${summary}`);
    // Round to 6 decimals and re-normalize so stored JSON stays compact and unit-norm.
    const rounded = normalizedValues.map((value) => Number(value.toFixed(6)));
    const renormalized = l2NormalizeVector(rounded).map((value) => Number(value.toFixed(6)));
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
      '足りなくなったらどうしたらいい？',
      'ここで何ヶ国語話せるの？韓国語は？',
      '利用規約（Terms of Service）について教えて',
      'プライバシーポリシーとデータの保持期間は？',
      'お問い合わせ窓口や特定商取引法に基づく表記はどこ？',
      '公式サポータープログラムってラウンジの課金と同じ？',
      'GitHubのリポジトリやPixAIの公式LoRAのURLを教えて',
      '別の端末やブラウザからログインするには？',
      '画像を添付して送る時のサイズ制限はある？',
      `${persona.metadata.displayName}のイラストをXに投稿してもいいですか？`,
    ];
    for (const query of probeQueries) {
      const qVec = await embedQuery(ai, query);
      const top3 = vectors
        .map((v) => ({ id: v.id, score: Math.round(dotProduct(qVec, v.values) * 10000) / 10000 }))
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
