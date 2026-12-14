/**
 * @fileoverview Unified publisher for X (Twitter) posts.
 * Embeds the single-pass `imageQuery`, retrieves top-3 vector illustration candidates,
 * selects the best match via a single batch judge call, uploads to X, and dispatches the tweet.
 *
 * Database persistence is deliberately decoupled from this service; callers (use cases)
 * retain responsibility for persisting timeline posts or conversation logs.
 */
import { parseUpstreamApiError } from '@rebecca/types';
import { AppDependencies, ImageDocWithId } from '../types';
import { logger } from '../utils/logger';

function resolveImageUploadMimeType(url: string): string {
  const cleanPath = url.split(/[?#]/, 1)[0].toLowerCase();
  if (cleanPath.endsWith('.png')) return 'image/png';
  if (cleanPath.endsWith('.gif')) return 'image/gif';
  if (cleanPath.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export interface PublishPostOptions {
  /** The text content to post. */
  text: string;
  /** Optional tweet ID to reply to. When specified, executes replyToMention instead of tweet. */
  inReplyToTweetId?: string;
  /** Optional tweet ID to quote (Quote Post). */
  quoteTweetId?: string;
  /** Optional X Poll attachment configuration. */
  poll?: {
    options: string[];
    durationMinutes: number;
  };
  /** Whether to search and attach a matching character illustration. Defaults to true. */
  attachImage?: boolean;
  /**
   * Inline illustration scene query emitted during single-pass post generation (`""` omits image lookup).
   */
  imageQuery?: string;
}

export interface PublishPostResult {
  /** Identifier of the created tweet on X. */
  tweetId?: string;
  /** Final text that was posted. */
  text: string;
  /** Whether an image media was uploaded and attached to the tweet. */
  attachedMedia: boolean;
  /** Array of media URLs attached to the post (empty if text-only). */
  mediaUrls: string[];
  /** Firestore asset ID if a database image asset was matched. */
  assetId?: string;
  /** Visual caption describing the attached image if available. */
  mediaCaption?: string;
}

/**
 * Publishes a post to X with single-batch illustration matching from inline `imageQuery`.
 *
 * @param deps - Injected application dependencies.
 * @param options - Post publication options including text, reply target, `imageQuery`, and attachment toggle.
 * @returns Publication result containing the tweet ID and attached media details.
 * @throws Error When X tweet publication (`xApi.tweet` / `xApi.replyToMention`) fails.
 * @remarks Fault-Isolation Contract: Optional illustration matching/download/upload failures and
 *   post-tweet `updateImageLastUsed` cooldown writes are isolated so posts degrade gracefully to
 *   text-only and never trigger duplicate-tweet retries after X publication succeeds.
 */
export const publishPost = async (
  deps: AppDependencies,
  options: PublishPostOptions,
): Promise<PublishPostResult> => {
  const { text, inReplyToTweetId, quoteTweetId, poll, attachImage = true, imageQuery } = options;

  const mediaIds: string[] = [];
  let bestImage: ImageDocWithId | null = null;
  const trimmedQuery = imageQuery?.trim() ?? '';
  const effectiveAttachImage = attachImage && !poll;

  if (effectiveAttachImage && trimmedQuery.length > 0) {
    try {
      logger.info('[PostPublisher] Searching illustrations with inline query', {
        imageQuery: trimmedQuery,
      });
      const queryVector = await deps.gemini.generateEmbedding(trimmedQuery);
      if (!queryVector || queryVector.length === 0) {
        logger.warn('[PostPublisher] Empty embedding for imageQuery; falling back to text-only');
      } else {
        const candidates = await deps.firestore.findImagesByVector(queryVector, undefined, 3);

        if (candidates.length > 0) {
          const selectedIndex = await deps.gemini.selectRelevantImageCandidate(
            text,
            candidates.map((c) => ({ caption: c.caption })),
          );

          if (selectedIndex !== null) {
            bestImage = candidates[selectedIndex];
            logger.info('[PostPublisher] Image selected by single-batch judge', {
              selectedIndex: selectedIndex + 1,
              totalCandidates: candidates.length,
              assetId: bestImage.id,
            });

            const buffer = await deps.storage.downloadImage(bestImage.url);
            const mimeType = resolveImageUploadMimeType(bestImage.url);

            const mediaId = await deps.xApi.uploadMedia(buffer, mimeType);
            if (mediaId) {
              mediaIds.push(mediaId);
              logger.info('[PostPublisher] Attached media ID', { mediaId });
            } else {
              bestImage = null;
              logger.warn('[PostPublisher] Media upload returned empty ID; falling back to text-only');
            }
          } else {
            logger.info('[PostPublisher] All image candidates rejected by batch judge, falling back to text-only');
          }
        } else {
          logger.info('[PostPublisher] No matching image found or all are in cooldown');
        }
      }
    } catch (err) {
      bestImage = null;
      mediaIds.length = 0;
      const upstream = parseUpstreamApiError(err);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(
          `[PostPublisher] Optional image attachment skipped due to upstream warning (${upstream.statusCode}); falling back to text-only: ${upstream.message}`,
        );
      } else {
        logger.warn('[PostPublisher] Optional image attachment failed; falling back to text-only', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } else if (effectiveAttachImage) {
    logger.info('[PostPublisher] No imageQuery provided, posting text-only');
  }

  let tweetRes: { data?: { id?: string } };
  if (inReplyToTweetId) {
    tweetRes = mediaIds.length > 0
      ? await deps.xApi.replyToMention(inReplyToTweetId, text, { mediaIds })
      : await deps.xApi.replyToMention(inReplyToTweetId, text);
  } else if (poll) {
    tweetRes = await deps.xApi.tweet(text, {
      poll,
      ...(quoteTweetId ? { quote_tweet_id: quoteTweetId } : {}),
    });
  } else {
    const tweetOptions: {
      mediaIds: string[];
      quote_tweet_id?: string;
    } = { mediaIds };
    if (quoteTweetId) {
      tweetOptions.quote_tweet_id = quoteTweetId;
    }
    tweetRes = await deps.xApi.tweet(text, tweetOptions);
  }

  if (mediaIds.length > 0 && bestImage) {
    try {
      await deps.firestore.updateImageLastUsed(bestImage.id);
    } catch (cooldownErr) {
      logger.warn('[PostPublisher] Failed to update image last-used cooldown after tweet publish (best-effort)', {
        assetId: bestImage.id,
        error: cooldownErr instanceof Error ? cooldownErr.message : String(cooldownErr),
      });
    }
  }

  const tweetId = tweetRes?.data?.id;
  const attachedMedia = mediaIds.length > 0;
  const mediaUrls = attachedMedia && bestImage?.url ? [bestImage.url] : [];
  const assetId = attachedMedia ? bestImage?.id : undefined;
  const mediaCaption = attachedMedia && bestImage?.caption ? bestImage.caption : undefined;

  return {
    tweetId,
    text,
    attachedMedia,
    mediaUrls,
    assetId,
    mediaCaption,
  };
};
