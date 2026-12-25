/**
 * @fileoverview Script to generate precomputed embedding vectors for all 120 persona patterns.
 *
 * Embeddings are calculated using Gemini Embedding API (gemini-embedding-2, 768 dimensions)
 * with strict rate-limit protection (700ms throttle + 30s retry on 429).
 *
 * Usage:
 *   npm run generate:persona-vectors --workspace=bot-backend
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { personaPatterns, PersonaPatternWithVector } from '@rebecca/persona';
import { isValidImageEmbeddingVector, parseUpstreamApiError } from '@rebecca/types';
import { createGeminiServices } from '../src/services/gemini';
import config from '../src/config';

const { geminiEmbedding } = createGeminiServices(config.gemini);
const MAX_429_RETRIES = 3;

async function generateAll() {
  console.log(`=======================================================`);
  console.log(` 🔮 Precomputing Embedding Vectors for ${personaPatterns.length} Persona Patterns`);
  console.log(`=======================================================\n`);

  const results: PersonaPatternWithVector[] = [];
  let retryCount = 0;

  for (let i = 0; i < personaPatterns.length; i++) {
    const pattern = personaPatterns[i];
    console.log(`[${i + 1}/${personaPatterns.length}] Embedding #${pattern.id}: [${pattern.category}]...`);

    try {
      const vector = await geminiEmbedding.generateEmbedding(pattern.trigger);
      retryCount = 0;
      if (isValidImageEmbeddingVector(vector)) {
        results.push({
          ...pattern,
          vector,
        });
      } else {
        console.warn(`⚠️ Invalid or empty embedding received for pattern #${pattern.id}`);
      }
    } catch (err: unknown) {
      const upstream = parseUpstreamApiError(err);
      const message = err instanceof Error ? err.message : String(err);
      console.error(`❌ Error on pattern #${pattern.id}:`, message);
      if (upstream?.statusCode === 429 || /\bRESOURCE_EXHAUSTED\b/.test(message)) {
        retryCount += 1;
        if (retryCount > MAX_429_RETRIES) {
          throw new Error(
            `Exceeded maximum rate-limit retries (${MAX_429_RETRIES}) for pattern #${pattern.id}`,
            { cause: err },
          );
        }
        console.log(`⏳ Rate limit hit (${retryCount}/${MAX_429_RETRIES}). Waiting 30 seconds before retrying...`);
        await new Promise((r) => setTimeout(r, 30000));
        i--; // Retry this pattern
        continue;
      }
      retryCount = 0;
    }

    // Throttle requests to safely respect Gemini Free Tier 100 req/min limit
    await new Promise((r) => setTimeout(r, 700));
  }

  console.log(`\n✅ Successfully generated vectors for ${results.length} patterns.`);

  if (results.length !== personaPatterns.length) {
    throw new Error(
      `Incomplete persona vector generation: expected ${personaPatterns.length}, received ${results.length}`,
    );
  }

  const outputPath = path.resolve(
    __dirname,
    '../../../packages/persona/src/data/personaPatternVectors.json',
  );
  const jsonContent = `[\n${results.map((entry) => `  ${JSON.stringify(entry)}`).join(',\n')}\n]\n`;
  fs.writeFileSync(outputPath, jsonContent, 'utf-8');
  console.log(`📁 Saved precomputed dataset to: ${outputPath}\n`);
}

generateAll().catch((err: unknown) => {
  console.error('Fatal error generating persona vectors:', err);
  process.exitCode = 1;
});
