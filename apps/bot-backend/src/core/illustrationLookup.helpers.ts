/**
 * @fileoverview Shared illustration catalog lookup helper backing the ReAct `find_illustration`
 * tool across proactive X Bot use cases (`soliloquy`, `anniversary`, `news`, `random_engagement`).
 */
import { parseUpstreamApiError } from '@rebecca/types';
import type { AppDependencies, BotIllustrationLookup, ImageDocWithId } from '../types';
import { logger } from '../utils/logger';

/** Maximum number of illustration candidates returned per ReAct `find_illustration` lookup. */
export const BOT_ILLUSTRATION_CANDIDATE_LIMIT = 3;

const stripCrlf = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim();

/**
 * Returns the shared character-agnostic ReAct `find_illustration` prompt instruction
 * for proactive X Bot use cases so scene-query and opaque-key rules stay consistent.
 */
export function buildIllustrationToolGuidance(lang: 'ja' | 'en'): string {
  if (lang === 'en') {
    return 'When attaching a matching character illustration enhances the post, call `find_illustration(sceneQuery)` BEFORE finalizing (keep sceneQuery focused on setting, activity, pose, mood, and specific costume/cosplay/franchise/prop/location proper nouns while omitting default hair/eye color and persona name) and set `selectedIllustrationKey` to the matching returned key (e.g., "cand_1"), or "NONE" when none fits.';
  }

  return '投稿に合うイラストを添えたい場合は、最終JSONを確定する前に `find_illustration(sceneQuery)` を呼び出して候補を確認すること（sceneQuery には場所・動作・ポーズ・雰囲気と具体的な衣装／コスプレ／作品名／小物／地名などの固有名詞を含め、デフォルトの髪色・瞳色・キャラ名は省くこと）。返却キャプションが投稿と自然に調和するときだけ `selectedIllustrationKey` に該当キー（例: "cand_1"）を設定し、該当なしや不自然な場合は必ず "NONE" を出力すること。';
}

/**
 * Builds a fault-isolated vector illustration lookup callback backed by `geminiEmbedding.generateEmbedding`
 * and `assetRepo.findImagesByVector` (which scans at least 30 nearest neighbors and filters out
 * assets within the configured cooldown window).
 *
 * @remarks Fault-Isolation Contract: Optional illustration lookup failures (empty embeddings,
 *   upstream 429/4xx warnings, or transient Firestore/network errors) are logged cleanly as
 *   `WARNING` and return `[]` so tweet generation degrades gracefully to text-only without
 *   failing scheduled jobs.
 */
export function createBotIllustrationLookup(
  deps: Pick<AppDependencies, 'geminiEmbedding' | 'assetRepo'>,
): BotIllustrationLookup {
  return async (sceneQuery: string): Promise<ReadonlyArray<ImageDocWithId>> => {
    const trimmedQuery = sceneQuery.trim();
    if (!trimmedQuery) {
      return [];
    }

    try {
      const queryVector = await deps.geminiEmbedding.generateEmbedding(trimmedQuery);
      if (!queryVector || queryVector.length === 0) {
        logger.warn('[IllustrationLookup] Empty embedding for sceneQuery; returning no candidates');
        return [];
      }

      return await deps.assetRepo.findImagesByVector(
        queryVector,
        undefined,
        BOT_ILLUSTRATION_CANDIDATE_LIMIT,
      );
    } catch (err) {
      const upstream = parseUpstreamApiError(err);
      if (upstream && upstream.statusCode < 500) {
        logger.warn('[IllustrationLookup] Optional illustration lookup skipped due to upstream warning', {
          statusCode: upstream.statusCode,
          error: stripCrlf(upstream.message),
        });
      } else {
        logger.warn('[IllustrationLookup] Optional illustration lookup failed; returning no candidates', {
          ...(upstream ? { statusCode: upstream.statusCode } : {}),
          error: stripCrlf(upstream ? upstream.message : err instanceof Error ? err.message : String(err)),
        });
      }
      return [];
    }
  };
}
