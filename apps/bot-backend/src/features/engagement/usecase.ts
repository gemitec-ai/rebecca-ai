import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import {
  buildMultilingualAutoDetectGuidelines,
  routePromptScript,
} from '@rebecca/prompt';
import type { XApiUser } from '@rebecca/types';
import { buildSystemPrompt } from '../../core/contextInjector';
import { createBotIllustrationLookup } from '../../core/illustrationLookup.helpers';
import { executePostPipeline } from '../../core/postPipeline';
import { checkAndIncrementRateLimits } from '../../core/rateLimiter';
import type { AppDependencies } from '../../types';
import { logUpstreamWarningOrError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { downloadAttachedImages } from '../../utils/mediaAttachments';
import { truncateTwitterText, TWITTER_MAX_WEIGHTED_LENGTH } from '../../utils/text';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Configuration options for {@link RandomEngagementUseCase}.
 */
export interface RandomEngagementConfig {
  /** Minimum days before re-engaging a previously contacted follower (injected from config). */
  cooldownDays: number;
}

/**
 * Returns a uniformly shuffled shallow copy using Fisher-Yates.
 */
function shuffleArray<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Orchestrates proactive follower engagement outreach.
 * Passes raw sanitized profile bio and downloaded tweet images into a multilingual generation
 * call (`detectedLanguage`, `thought`, `reply`, optional ReAct `find_illustration` asset).
 */
export class RandomEngagementUseCase {
  constructor(
    private deps: AppDependencies,
    private config: RandomEngagementConfig,
  ) {}

  /**
   * Executes the random engagement workflow.
   */
  async execute(): Promise<{ status: string; processedUser?: string; reason?: string }> {
    logger.info('[RandomEngagementUseCase] Starting Random Engagement Batch');
    try {
      const members = await this.deps.firestore.getListMembersFromCache();

      if (members.length === 0) {
        logger.info('[RandomEngagementUseCase] List cache is empty');
        return { status: 'success' };
      }

      const targetUser = await this.selectTargetUser(members);

      if (!targetUser) {
        logger.info('[RandomEngagementUseCase] No eligible users found for random engagement');
        return { status: 'success' };
      }

      logger.info('[RandomEngagementUseCase] Targeting user for random engagement', {
        userId: targetUser.id,
      });

      const profileResp = await this.deps.xApi.getUserProfile(targetUser.id);
      const xUser = profileResp?.data;
      if (!xUser?.username) {
        logger.info('[RandomEngagementUseCase] Target user profile unavailable. Skipping', {
          userId: targetUser.id,
        });
        return { status: 'skipped', reason: 'Target user profile unavailable' };
      }
      const username = xUser.username;
      const description = xUser.description ?? '';

      const latestTweet = await this.fetchLatestUserTweet(targetUser.id);
      if (!latestTweet.tweetId) {
        logger.info('[RandomEngagementUseCase] User has no recent organic tweets to engage with. Skipping', {
          userId: targetUser.id,
        });
        return { status: 'skipped', reason: 'No valid tweets to engage with' };
      }

      const rateLimitResult = await checkAndIncrementRateLimits(this.deps, targetUser.id);
      if (!rateLimitResult.allowed) {
        logger.warn('[RandomEngagementUseCase] Rate limit hit for user', {
          userId: targetUser.id,
          reason: rateLimitResult.reason,
        });
        return { status: 'skipped', reason: 'rate_limited' };
      }

      const safeUsername = sanitizeUntrustedPromptText(username, 64);
      const safeDescription = sanitizeUntrustedPromptText(description, 500, {
        collapseHorizontalRules: true,
      });
      const safeTweetText = sanitizeUntrustedPromptText(latestTweet.text, 1000, {
        collapseHorizontalRules: true,
      });

      // Route based strictly on raw user tweet + bio (without Japanese template headers biasing detection)
      const promptLang = routePromptScript(latestTweet.text, safeDescription ? [safeDescription] : []);

      const tweetContext =
        promptLang === 'en'
          ? `\n[Latest Tweet]\n${safeTweetText}`
          : `\n【直近の投稿内容】\n${safeTweetText}`;
      const attachedImages = await downloadAttachedImages(
        latestTweet.photoUrls,
        '[RandomEngagementUseCase] Failed to download tweet photo attachment',
        { tweetId: latestTweet.tweetId },
      );

      const anchoringContext =
        promptLang === 'en'
          ? [
              '[Situation] Spontaneous friendly first public mention to a new follower',
              safeDescription ? `[Target Profile] ${safeDescription}` : '',
              tweetContext,
            ]
          : [
              '【シチュエーション】フォローしてくれたフォロワーへの親しみやすい不意打ち挨拶・絡みメンション',
              safeDescription ? `【相手プロフィール】${safeDescription}` : '',
              tweetContext,
            ];

      const { systemInstruction: systemPrompt } = await buildSystemPrompt({
        persona: this.deps.persona,
        promptContext: 'random_engagement',
        lang: promptLang,
        gemini: this.deps.gemini,
        anchoringContext,
        platformGuidelines: buildMultilingualAutoDetectGuidelines(promptLang, {
          cjkMaxChars: 110,
          latinMaxChars: 150,
        }),
      });

      const userInput = this.buildEngagementUserInput(
        promptLang,
        safeUsername,
        safeDescription,
        tweetContext,
        attachedImages.length > 0,
      );

      const structured = await this.deps.gemini.generateStructuredReply({
        systemInstruction: systemPrompt,
        history: [],
        userInput,
        promptLang,
        ...(attachedImages.length > 0 ? { attachedImages } : {}),
        findIllustrationCandidates: createBotIllustrationLookup(this.deps),
      });

      let finalText = structured.reply.trim();
      const thought = structured.thought;

      if (!finalText.toLowerCase().includes(`@${username.toLowerCase()}`)) {
        finalText = `@${username}\n${finalText}`;
      }
      finalText = truncateTwitterText(finalText, TWITTER_MAX_WEIGHTED_LENGTH);

      logger.info('[RandomEngagementUseCase] Generated Engagement Text', {
        userId: targetUser.id,
        detectedLanguage: structured.detectedLanguage,
        replyLength: finalText.length,
        matchedAssetId: structured.matchedIllustration?.id,
      });

      await executePostPipeline(this.deps, {
        postType: 'random_engagement',
        text: finalText,
        thought,
        matchedIllustration: structured.matchedIllustration,
      });

      await this.deps.firestore.updateLastListInteraction(targetUser.id);

      return { status: 'success', processedUser: username };
    } catch (e) {
      logUpstreamWarningOrError(
        e,
        '[RandomEngagementUseCase] Execution aborted due to upstream warning',
        '[RandomEngagementUseCase] Error in RandomEngagementUseCase.execute',
      );
      throw e;
    }
  }

  private async fetchLatestUserTweet(userId: string): Promise<{
    tweetId?: string;
    text: string;
    photoUrls: string[];
  }> {
    const recentTweets = await this.deps.xApi.getUserTweets(userId, 5);
    if (!recentTweets.data || recentTweets.data.length === 0) {
      return { text: '', photoUrls: [] };
    }

    const latestTweet = recentTweets.data[0];
    const mediaKeys = latestTweet.attachments?.mediaKeys ?? [];
    const mediaByKey = new Map<string, string>();
    for (const media of recentTweets.includes?.media ?? []) {
      if (media.mediaKey && media.type === 'photo' && media.url) {
        mediaByKey.set(media.mediaKey, media.url);
      }
    }

    const photoUrls: string[] = [];
    for (const key of mediaKeys) {
      const url = mediaByKey.get(key);
      if (url) {
        photoUrls.push(url);
      }
    }

    return {
      tweetId: latestTweet.id,
      text: latestTweet.text,
      photoUrls,
    };
  }

  private buildEngagementUserInput(
    promptLang: 'ja' | 'en',
    safeUsername: string,
    safeDescription: string,
    tweetContext: string,
    hasAttachedImages: boolean,
  ): string {
    if (promptLang === 'en') {
      return `[Target Account Info]
Username: @${safeUsername}
Bio: ${safeDescription}
${tweetContext}
${hasAttachedImages ? '\n(Photo(s) are attached to the target tweet. React naturally to relevant visual details.)' : ''}

Based on the context above, craft a spontaneous public mention greeting @${safeUsername} referencing their recent activity or post. When attaching a matching character illustration enhances the mention, call \`find_illustration(sceneQuery)\` BEFORE finalizing (keep sceneQuery focused on setting, activity, pose, mood, and specific costume/cosplay/franchise/prop/location proper nouns while omitting default hair/eye color and persona name) and set "selectedIllustrationKey" to the matching returned key (or "" if none fits).`;
    }

    return `【ターゲットユーザー情報】
ユーザー名: @${safeUsername}
プロフィール: ${safeDescription}
${tweetContext}
${hasAttachedImages ? '\n（ターゲットの直近投稿には画像が添付されています。画像の要素も踏まえて自然に言及してください。）' : ''}

上記を踏まえて、ターゲットユーザーの最近の活動や投稿内容に言及しつつ、不意打ちで話しかける独立したメンション投稿を生成してください。投稿に合うイラストを添えたい場合は最終JSON確定前に \`find_illustration(sceneQuery)\` を呼び出し（sceneQuery には場所・動作・ポーズ・雰囲気と具体的な衣装／コスプレ／作品名／小物／地名などの固有名詞を含め、デフォルトの髪色・瞳色・キャラ名は省くこと）、調和する候補があれば "selectedIllustrationKey" に該当キーを設定してください（不要・該当なしの場合は ""）。`;
  }

  /**
   * Selects a non-blocked engagement target from cached followers.
   */
  private async selectTargetUser(
    members: Pick<XApiUser, 'id'>[],
  ): Promise<Pick<XApiUser, 'id'> | null> {
    const interactionsMap = await this.deps.firestore.getAllListInteractions();
    const cooldownMs = this.config.cooldownDays * MS_PER_DAY;
    const now = Date.now();

    const untouchedCandidates: Pick<XApiUser, 'id'>[] = [];
    const expiredCooldownCandidates: Pick<XApiUser, 'id'>[] = [];

    for (const user of members) {
      const lastInteraction = interactionsMap.get(user.id);
      if (!lastInteraction) {
        untouchedCandidates.push(user);
      } else if (now - lastInteraction.getTime() >= cooldownMs) {
        expiredCooldownCandidates.push(user);
      }
    }

    const prioritizedPool = [
      ...shuffleArray(untouchedCandidates),
      ...shuffleArray(expiredCooldownCandidates),
    ];

    for (const user of prioritizedPool) {
      const userDoc = await this.deps.firestore.getUserDoc(user.id);
      if (userDoc?.status !== 'BLOCKED') {
        return user;
      }
    }

    return null;
  }
}
