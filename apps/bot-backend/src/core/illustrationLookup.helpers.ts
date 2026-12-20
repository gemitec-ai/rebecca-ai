/**
 * @fileoverview Shared illustration catalog lookup helper backing the ReAct `find_illustration`
 * tool across proactive X Bot use cases (`soliloquy`, `anniversary`, `news`, `random_engagement`).
 */
import { parseUpstreamApiError } from '@rebecca/types';
import type { AppDependencies, BotIllustrationLookup, ImageDocWithId } from '../types';
import { logger } from '../utils/logger';

/** Maximum number of illustration candidates returned per ReAct `find_illustration` lookup. */
export const BOT_ILLUSTRATION_CANDIDATE_LIMIT = 3;

/**
 * Builds a fault-isolated vector illustration lookup callback backed by `gemini.generateEmbedding`
 * and `firestore.findImagesByVector` (which scans at least 30 nearest neighbors and filters out
 * assets within the configured cooldown window).
 *
 * @remarks Fault-Isolation Contract: Optional illustration lookup failures (empty embeddings,
 *   upstream 429/4xx warnings, or transient Firestore/network errors) are logged cleanly as
 *   `WARNING` and return `[]` so tweet generation degrades gracefully to text-only without
 *   failing scheduled jobs.
 */
export function createBotIllustrationLookup(
  deps: Pick<AppDependencies, 'gemini' | 'firestore'>,
): BotIllustrationLookup {
  return async (sceneQuery: string): Promise<ReadonlyArray<ImageDocWithId>> => {
    const trimmedQuery = sceneQuery.trim();
    if (!trimmedQuery) {
      return [];
    }

    try {
      const queryVector = await deps.gemini.generateEmbedding(trimmedQuery);
      if (!queryVector || queryVector.length === 0) {
        logger.warn('[IllustrationLookup] Empty embedding for sceneQuery; returning no candidates');
        return [];
      }

      return await deps.firestore.findImagesByVector(
        queryVector,
        undefined,
        BOT_ILLUSTRATION_CANDIDATE_LIMIT,
      );
    } catch (err) {
      const upstream = parseUpstreamApiError(err);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(
          `[IllustrationLookup] Optional illustration lookup skipped due to upstream warning (${upstream.statusCode}): ${upstream.message}`,
        );
      } else {
        logger.warn('[IllustrationLookup] Optional illustration lookup failed; returning no candidates', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return [];
    }
  };
}
