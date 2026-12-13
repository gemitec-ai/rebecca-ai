import { AppDependencies, PostType, PollData, PollResultStatus } from '../types';
import { publishPost, PublishPostResult } from './postPublisher';

/**
 * Input parameters for executing the unified timeline post pipeline.
 */
export interface ExecutePostPipelineParams {
  /** Canonical category of the timeline post being published. */
  postType: PostType;
  /** Final sanitized text to post to X and persist. */
  text: string;
  /** Private internal monologue paired with the post. */
  thought?: string;
  /** Inline illustration search query generated alongside the post (`""` skips image attachment). */
  imageQuery?: string;
  /** Whether to evaluate and attach a matching illustration. Defaults to `true`. */
  attachImage?: boolean;
  /** Optional target tweet ID when publishing a quote post. */
  quoteTweetId?: string;
  /** Optional X Poll attachment settings. */
  poll?: {
    options: string[];
    durationMinutes: number;
  };
  /** Optional feature-specific persistence metadata attached to the timeline post document. */
  metadata?: {
    newsTitle?: string;
    newsEmbedding?: number[];
    anniversaryTitle?: string;
    pollData?: PollData;
    pollResultStatus?: PollResultStatus;
    pollResultTweetId?: string;
  };
}

/**
 * Result returned after successfully publishing and persisting a timeline post.
 */
export interface PostPipelineResult {
  status: 'success';
  post: string;
  attachedMedia: boolean;
  tweetId?: string;
  metadata?: {
    newsTitle?: string;
    anniversaryTitle?: string;
  };
}

/**
 * Unified pipeline that coordinates single-batch illustration matching from inline `imageQuery`,
 * X publication, and persistence to Firestore's timeline_posts collection.
 *
 * @param deps - Injected application dependencies.
 * @param params - Pipeline execution parameters including text, persona thought, and domain metadata.
 * @returns Execution result containing the published text, tweetId, and media attachment status.
 */
export const executePostPipeline = async (
  deps: AppDependencies,
  params: ExecutePostPipelineParams,
): Promise<PostPipelineResult> => {
  const {
    postType,
    text,
    thought,
    imageQuery,
    attachImage = true,
    quoteTweetId,
    poll,
    metadata,
  } = params;

  const publishResult: PublishPostResult = await publishPost(deps, {
    text,
    imageQuery,
    attachImage,
    ...(quoteTweetId ? { quoteTweetId } : {}),
    ...(poll ? { poll } : {}),
  });

  await deps.firestore.saveTimelinePost({
    text,
    thought,
    tweetId: publishResult.tweetId,
    mediaUrls: publishResult.mediaUrls,
    assetId: publishResult.assetId,
    mediaCaption: publishResult.mediaCaption,
    postType,
    ...(metadata?.newsTitle ? { newsTitle: metadata.newsTitle } : {}),
    ...(metadata?.newsEmbedding && metadata.newsEmbedding.length > 0
      ? { newsEmbedding: metadata.newsEmbedding }
      : {}),
    ...(metadata?.anniversaryTitle ? { anniversaryTitle: metadata.anniversaryTitle } : {}),
    ...(metadata?.pollData ? { poll: metadata.pollData } : {}),
    ...(metadata?.pollResultStatus ? { pollResultStatus: metadata.pollResultStatus } : {}),
    ...(metadata?.pollResultTweetId ? { pollResultTweetId: metadata.pollResultTweetId } : {}),
  });

  const resultMetadata =
    metadata?.newsTitle || metadata?.anniversaryTitle
      ? {
          ...(metadata.newsTitle ? { newsTitle: metadata.newsTitle } : {}),
          ...(metadata.anniversaryTitle ? { anniversaryTitle: metadata.anniversaryTitle } : {}),
        }
      : undefined;

  return {
    status: 'success',
    post: publishResult.text,
    attachedMedia: publishResult.attachedMedia,
    tweetId: publishResult.tweetId,
    ...(resultMetadata ? { metadata: resultMetadata } : {}),
  };
};
