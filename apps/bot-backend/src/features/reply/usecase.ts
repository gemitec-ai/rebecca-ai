import {
  DEFAULT_RAG_SEARCH_LIMIT,
  indexVectorMemory,
  sanitizeUntrustedPromptText,
  vectorizeText,
} from '@rebecca/memory';
import {
  buildMultilingualAutoDetectGuidelines,
  routePromptScript,
} from '@rebecca/prompt';
import type { FirestoreUser, TimelinePost } from '@rebecca/types';
import { buildSystemPrompt } from '../../core/contextInjector';
import { getWorkingMemory, saveInteraction } from '../../core/memory';
import { publishPost } from '../../core/postPublisher';
import { checkAndIncrementRateLimits } from '../../core/rateLimiter';
import type { AppDependencies } from '../../types';
import { downloadImage } from '../../utils/image';
import { logger } from '../../utils/logger';
import { downloadAttachedImages } from '../../utils/mediaAttachments';
import {
  extractCleanTextForLanguageDetection,
  getTwitterTextWeightedLength,
  truncateTwitterText,
  TWITTER_MAX_WEIGHTED_LENGTH,
} from '../../utils/text';

/**
 * Objective visual caption prompt used strictly for Tier 3 lazy backfill of parent timeline posts
 * that already carry cached/registered image URLs.
 */
const OBJECTIVE_IMAGE_CAPTION_PROMPT = `この画像に写っている内容を、客観的かつ詳細に言語化してください。
・人物・キャラクターが描かれている場合：髪型・髪色、瞳の色、表情、服装や装飾、ポーズ、全体的な雰囲気を明確に描写してください。
・物や情景が描かれている場合：物体（プラモデル・模型、料理・飲食物、ペット・動物、商品、道具など）、背景、場所、色合い、状況を具体的に描写してください。
推測や創作は交えず、視覚的に描写されている要素をありのままに完全な日本語の文章（句点で終わる）で出力してください。`;

const REPLY_PLATFORM_GUIDELINES_JA = `【SNS機能制約：フォローバックおよびダイレクトメッセージ（DM）への対応指針】
・フォローバックの要求：「フォローしたよ」「フォロバするね」などの快諾や約束は絶対にしないでください。AIキャラクターとして自動フォロー機能は持っていません。フォローはシステムプロトコルや状態次第であるとして、設定されたキャラクターの魅力や距離感を保ちつつやんわりと断り、この公開タイムライン上での継続的な交流を促してください。
・ダイレクトメッセージ（DM）の要求：「DMで話そう」「DM送ってね」といった誘導や快諾は絶対にしないでください。DMは運営・サポート窓口への連絡用であり、私的な雑談の場ではありません。カジュアルな会話はこの公開リプライの場で楽しむよう、キャラクターのスタンスを保って促してください。
・口癖・定型フレーズの反復抑制：キャラクター固有の口癖、特徴的な用語、定型フレーズは毎回の返信で多用せずスパイスとして扱ってください。直前の会話ですでに使っている場合は、自分自身の主観的な意見や素直な感情を交えながら、会話を前に進める自然なラリーを優先してください。`;

const REPLY_PLATFORM_GUIDELINES_EN = `[SNS Platform Constraints: Follow-backs and Direct Messages (DMs)]
- Follow-back requests: Never promise or claim to follow back (e.g., "I followed you!", "I will follow you back!"). As an AI character, you do not have an automated follow function. Politely decline while keeping your configured persona charm and boundaries, encouraging continued conversation in public replies.
- Direct Message (DM) requests: Never promise or invite private chat (e.g., "Let's chat in DMs", "Send me a DM"). DMs are strictly reserved for administrative/operational support, not private casual chatting. Guide the user in character to continue casual conversation right here in the public replies.
- Repetitive Phrase Suppression: Treat character-specific catchphrases, distinctive jargon, and fixed patterns as an occasional spice. If used in the immediate previous turn, prioritize your own subjective thoughts, genuine feelings, and a forward-moving conversational catchball.`;

const USER_MESSAGE_MARKERS = [
  '【対話相手（ユーザー）の発言】\n',
  '[Interlocutor (User) Message]\n',
] as const;

const IMAGE_SUMMARY_MARKERS = [
  '\n\n【対話相手（ユーザー）が添付した画像の内容】',
  "\n\n[User's Attached Image Description]",
] as const;

/**
 * Extracts strictly the user-authored portion of a stored `episodicBuffer` user turn
 * (stripping injected parent timeline post wrappers and archival image descriptions) so
 * deterministic pre-LLM script routing is never skewed by the bot's own Japanese posts.
 */
function extractUserAuthoredText(storedTurn: string): string {
  let extracted = storedTurn;
  for (const marker of USER_MESSAGE_MARKERS) {
    const idx = extracted.indexOf(marker);
    if (idx !== -1) {
      extracted = extracted.slice(idx + marker.length);
      break;
    }
  }
  for (const marker of IMAGE_SUMMARY_MARKERS) {
    const idx = extracted.indexOf(marker);
    if (idx !== -1) {
      extracted = extracted.slice(0, idx);
    }
  }
  return extractCleanTextForLanguageDetection(extracted);
}

/**
 * Use case for handling mention reply tasks.
 * Consolidates script pre-routing, direct context-window RAG retrieval, inline multimodal
 * image understanding, and single-pass 8-language structured synthesis.
 */
export class ReplyTaskUseCase {
  constructor(private deps: AppDependencies) {}

  /**
   * Executes the reply task logic for an incoming X mention.
   */
  async execute(payload: {
    tweetId: string;
    text: string;
    authorId: string;
    mediaUrls?: string[];
    inReplyToTweetId?: string;
  }): Promise<{ status: string; reason?: string }> {
    const { tweetId, text, authorId, mediaUrls, inReplyToTweetId } = payload;
    const { deps } = this;

    if (await deps.firestore.hasProcessedMention(tweetId)) {
      logger.info('[ReplyTaskUseCase] Mention already processed. Skipping', { tweetId });
      return { status: 'already_processed' };
    }

    const rateLimit = await checkAndIncrementRateLimits(deps, authorId);
    if (!rateLimit.allowed) {
      logger.warn('[ReplyTaskUseCase] Rate limit exceeded for user', {
        userId: authorId,
        reason: rateLimit.reason,
      });
      return { status: 'rate_limited', reason: rateLimit.reason };
    }

    const existingUser = await deps.firestore.getUserDoc(authorId);
    if (existingUser?.status === 'BLOCKED') {
      logger.info('[ReplyTaskUseCase] User is blocked by admin. Skipping reply', {
        userId: authorId,
        tweetId,
      });
      await deps.firestore.markMentionProcessed(tweetId);
      return { status: 'blocked', reason: 'User is blocked by admin' };
    }

    const { userData, isFirstTime } = await this.loadOrOnboardUser(authorId, existingUser);
    const parentInfo = await this.lookupParentPost(tweetId, inReplyToTweetId);

    const workingMemory = getWorkingMemory(userData.episodicBuffer);
    const personaName = deps.persona.metadata.displayName;
    const safeParentPostText = parentInfo.text
      ? sanitizeUntrustedPromptText(parentInfo.text, 1000, { collapseHorizontalRules: true })
      : undefined;
    const safeParentPostMediaCaption = parentInfo.mediaCaption
      ? sanitizeUntrustedPromptText(parentInfo.mediaCaption, 1000, { collapseHorizontalRules: true })
      : undefined;

    // Route script strictly on interlocutor-authored turns so Japanese parent post wrappers never bias promptLang
    const recentUserInputs = (userData.episodicBuffer ?? [])
      .filter((item) => item.role === 'user')
      .slice(-3)
      .map((item) => extractUserAuthoredText(item.content))
      .filter(Boolean);
    const promptLang = routePromptScript(text, recentUserInputs);

    const parentPostContext = this.buildParentPostContext(
      promptLang,
      safeParentPostText,
      safeParentPostMediaCaption,
    );
    const processedText = this.buildProcessedUserText(
      promptLang,
      personaName,
      sanitizeUntrustedPromptText(text, 2000, { collapseHorizontalRules: true }),
      safeParentPostText,
      safeParentPostMediaCaption,
    );

    const attachedImages =
      mediaUrls && mediaUrls.length > 0
        ? await downloadAttachedImages(mediaUrls, '[ReplyTaskUseCase] Failed to download mention image', {
            tweetId,
          })
        : [];

    const [extendedPrompt, timelineSummary, activeCampaign, contextualRetrieval] = await Promise.all([
      deps.firestore.getExtendedPrompt(),
      deps.firestore.getTimelineSummary(),
      deps.firestore.getActiveCampaign(),
      this.retrieveContextualMemories(authorId, isFirstTime, workingMemory, processedText),
    ]);

    let campaignContext = '';
    if (activeCampaign && !activeCampaign.isPaused && activeCampaign.replyContextSummary.trim()) {
      campaignContext = activeCampaign.replyContextSummary.trim();
    }

    const baseGuidelines =
      promptLang === 'en' ? REPLY_PLATFORM_GUIDELINES_EN : REPLY_PLATFORM_GUIDELINES_JA;
    const multilingualGuidelines = buildMultilingualAutoDetectGuidelines(promptLang, {
      cjkMaxChars: 110,
      latinMaxChars: 150,
    });
    const platformGuidelines = `${baseGuidelines}\n\n${multilingualGuidelines}`;

    const { systemInstruction: systemPrompt } = await buildSystemPrompt({
      persona: deps.persona,
      promptContext: 'reply',
      lang: promptLang,
      gemini: contextualRetrieval.anchoringEmbedder,
      anchoringContext: [processedText],
      topK: 3,
      includeTemporalContext: true,
      userData,
      extendedPrompt,
      timelineSummary,
      ragMemories: contextualRetrieval.ragMemories,
      campaignContext,
      parentPostContext,
      platformGuidelines,
    });

    const structuredReply = await deps.gemini.generateStructuredReply({
      systemInstruction: systemPrompt,
      history: workingMemory,
      userInput: processedText,
      promptLang,
      ...(attachedImages.length > 0 ? { attachedImages, includeImageSummary: true } : {}),
    });

    const aiResponseText = this.clampReplyText(tweetId, structuredReply.reply);
    logger.info('[ReplyTaskUseCase] Generated AI Reply for tweet', {
      tweetId,
      detectedLanguage: structuredReply.detectedLanguage,
      replyLength: aiResponseText.length,
    });

    await publishPost(deps, {
      text: aiResponseText,
      inReplyToTweetId: tweetId,
      attachImage: false,
    });

    await deps.firestore.markMentionProcessed(tweetId);
    await this.persistConversationMemory(
      authorId,
      processedText,
      aiResponseText,
      structuredReply.thought,
      promptLang,
      structuredReply.imageSummary,
    );

    logger.info('[ReplyTaskUseCase] Successfully replied to tweet', {
      tweetId,
      userId: authorId,
      detectedLanguage: structuredReply.detectedLanguage,
    });
    return { status: 'success' };
  }

  /**
   * Loads user memory and performs best-effort X profile onboarding for new/incomplete accounts.
   *
   * @remarks Fault-Isolation Contract: Profile lookup/analysis failures warn cleanly so replies
   *   never abort when optional onboarding metadata is temporarily unavailable.
   */
  private async loadOrOnboardUser(
    authorId: string,
    existingUser: FirestoreUser | null,
  ): Promise<{ userData: FirestoreUser; isFirstTime: boolean }> {
    const isFirstTime = !existingUser;
    const userData: FirestoreUser = existingUser ?? { episodicBuffer: [], coreProfile: {} };

    if (isFirstTime || !userData.username || !userData.name) {
      try {
        const profileRes = await this.deps.xApi.getUserProfile(authorId);
        const xUser = profileRes?.data;
        if (xUser) {
          const profileUpdates: Partial<FirestoreUser> = {};
          if (xUser.username) {
            userData.username = xUser.username;
            profileUpdates.username = xUser.username;
          }
          if (xUser.name) {
            userData.name = xUser.name;
            profileUpdates.name = xUser.name;
          }
          if (Object.keys(profileUpdates).length > 0) {
            await this.deps.firestore.updateUserDoc(authorId, profileUpdates);
          }
        }
        const desc = xUser?.description;
        if (desc && isFirstTime) {
          const safeDesc = sanitizeUntrustedPromptText(desc, 500, {
            collapseHorizontalRules: true,
          });
          const profilePrompt = `あなたはAIキャラクターのシステムです。ユーザーのX(Twitter)のプロフィール文を分析し、ユーザーの属性や好みをJSONで出力してください。
【プロフィール文】
${safeDesc}

出力フォーマット（必ずJSONのみ）:
{
  "attributes": ["社会人", "エンジニア"など],
  "preferences": ["ゲーム", "酒"など]
}`;
          userData.coreProfile = await this.deps.gemini.analyzeUserProfile(profilePrompt);
          userData.episodicBuffer.push({
            role: 'model',
            content: `（${this.deps.persona.metadata.displayName}はユーザーのプロフィール文を確認した）`,
          });
        }
      } catch (e) {
        logger.warn('[ReplyTaskUseCase] Failed to fetch or analyze user profile', {
          userId: authorId,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    return { userData, isFirstTime };
  }

  /**
   * Resolves optional parent timeline post text and image caption (best-effort fault isolation).
   */
  private async lookupParentPost(
    tweetId: string,
    inReplyToTweetId?: string,
  ): Promise<{ text?: string; mediaCaption?: string }> {
    if (!inReplyToTweetId) {
      return {};
    }
    try {
      const parentPost = await this.deps.firestore.getTimelinePostByTweetId(inReplyToTweetId);
      if (!parentPost) {
        return {};
      }
      const mediaCaption = await this.resolveParentPostMediaCaption(parentPost);
      logger.info('[ReplyTaskUseCase] Resolved parent timeline post context from Firestore cache', {
        tweetId,
        inReplyToTweetId,
        hasText: !!parentPost.text,
        hasMediaCaption: !!mediaCaption,
      });
      return {
        text: parentPost.text.trim() ? parentPost.text : undefined,
        mediaCaption,
      };
    } catch (error) {
      logger.warn('[ReplyTaskUseCase] Failed to lookup parent timeline post', {
        tweetId,
        inReplyToTweetId,
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  private buildParentPostContext(
    promptLang: 'ja' | 'en',
    safeParentPostText?: string,
    safeParentPostMediaCaption?: string,
  ): string | undefined {
    const contextParts: string[] = [];
    if (safeParentPostText) {
      contextParts.push(safeParentPostText);
    }
    if (safeParentPostMediaCaption) {
      contextParts.push(
        promptLang === 'en'
          ? `[Attached Image]\n${safeParentPostMediaCaption}`
          : `【添付画像】\n${safeParentPostMediaCaption}`,
      );
    }
    return contextParts.length > 0 ? contextParts.join('\n') : undefined;
  }

  private buildProcessedUserText(
    promptLang: 'ja' | 'en',
    personaName: string,
    safeUserText: string,
    safeParentPostText?: string,
    safeParentPostMediaCaption?: string,
  ): string {
    const sections: string[] = [];
    if (safeParentPostText) {
      sections.push(
        promptLang === 'en'
          ? `[Original Post by ${personaName}]\n${safeParentPostText}`
          : `【返信元の${personaName}の投稿】\n${safeParentPostText}`,
      );
    }
    if (safeParentPostMediaCaption) {
      sections.push(
        promptLang === 'en'
          ? `[Attached Image in Original Post]\n${safeParentPostMediaCaption}`
          : `【返信元の投稿の添付画像】\n${safeParentPostMediaCaption}`,
      );
    }
    if (sections.length > 0) {
      sections.push(
        promptLang === 'en'
          ? `[Interlocutor (User) Message]\n${safeUserText}`
          : `【対話相手（ユーザー）の発言】\n${safeUserText}`,
      );
      return sections.join('\n\n');
    }
    return safeUserText;
  }

  private async retrieveContextualMemories(
    authorId: string,
    isFirstTime: boolean,
    workingMemory: ReturnType<typeof getWorkingMemory>,
    processedText: string,
  ): Promise<{
    ragMemories: string[];
    anchoringEmbedder: { generateEmbedding: (anchorText: string) => Promise<number[]> };
  }> {
    const vectorCache = new Map<string, Promise<number[]>>();
    const embedMemoized = (input: string): Promise<number[]> => {
      const key = input.trim();
      const cached = vectorCache.get(key);
      if (cached) {
        return cached;
      }
      const pending = vectorizeText(this.deps.gemini, input);
      vectorCache.set(key, pending);
      return pending;
    };

    if (isFirstTime) {
      return {
        ragMemories: [],
        anchoringEmbedder: { generateEmbedding: embedMemoized },
      };
    }

    // Method C: Direct context-window embedding (last exchange + current message) without LLM rewrite
    const lastTurnSnippet = workingMemory
      .slice(-2)
      .map((m) => sanitizeUntrustedPromptText(m.content, 200, { collapseHorizontalRules: true }))
      .filter(Boolean)
      .join(' / ');
    const ragQueryText = lastTurnSnippet ? `${lastTurnSnippet}\n${processedText}` : processedText;
    const ragQueryVector = await embedMemoized(ragQueryText);
    const ragMemories =
      ragQueryVector.length > 0
        ? await this.deps.firestore.findRagMemories(authorId, ragQueryVector, DEFAULT_RAG_SEARCH_LIMIT)
        : [];

    return {
      ragMemories,
      anchoringEmbedder: { generateEmbedding: embedMemoized },
    };
  }

  private clampReplyText(tweetId: string, replyText: string): string {
    const truncatedReply = truncateTwitterText(replyText, TWITTER_MAX_WEIGHTED_LENGTH);
    if (truncatedReply !== replyText) {
      logger.info('[ReplyTaskUseCase] Truncated AI Reply to fit Twitter weighted limit', {
        tweetId,
        originalLength: replyText.length,
        originalWeight: getTwitterTextWeightedLength(replyText),
        truncatedLength: truncatedReply.length,
        truncatedWeight: getTwitterTextWeightedLength(truncatedReply),
      });
    }
    return truncatedReply;
  }

  private async persistConversationMemory(
    authorId: string,
    processedText: string,
    aiResponseText: string,
    internalThought: string,
    promptLang: 'ja' | 'en',
    imageSummary?: string,
  ): Promise<void> {
    let persistedUserText = processedText;
    if (imageSummary) {
      const safeImageSummary = sanitizeUntrustedPromptText(imageSummary, 260, {
        collapseHorizontalRules: true,
      });
      if (safeImageSummary) {
        persistedUserText +=
          promptLang === 'ja'
            ? `\n\n【対話相手（ユーザー）が添付した画像の内容】\n${safeImageSummary}`
            : `\n\n[User's Attached Image Description]\n${safeImageSummary}`;
      }
    }

    await saveInteraction(this.deps, authorId, persistedUserText, aiResponseText, internalThought);

    const personaEnglishName = this.deps.persona.metadata.englishName;
    const combinedText = `User: ${persistedUserText}\n${personaEnglishName}: ${aiResponseText}`;
    await indexVectorMemory(this.deps.gemini, this.deps.firestore, authorId, combinedText);

    await this.deps.firestore.saveRawConversationLog(
      authorId,
      persistedUserText,
      aiResponseText,
      internalThought,
    );
  }

  /**
   * Resolves the visual caption for an image attached to the parent timeline post (Tier 1 -> 2 -> 3).
   *
   * @remarks Fault-Isolation Contract: Asset lookup, Tier 3 lazy vision download, and timeline cache
   *   write-backs degrade gracefully (`WARN`) so parent-post enrichment never blocks user replies.
   */
  private async resolveParentPostMediaCaption(
    parentPost: TimelinePost & { id?: string },
  ): Promise<string | undefined> {
    if (parentPost.mediaCaption) {
      logger.info('[ReplyTaskUseCase] Resolved parent post image caption from timeline cache (Tier 1)', {
        docId: parentPost.id,
      });
      return parentPost.mediaCaption;
    }

    if (parentPost.assetId) {
      try {
        const asset = await this.deps.firestore.getImageByHash(parentPost.assetId);
        if (asset?.caption) {
          logger.info('[ReplyTaskUseCase] Resolved parent post image caption from asset (Tier 2)', {
            assetId: parentPost.assetId,
            docId: parentPost.id,
          });
          if (parentPost.id) {
            await this.deps.firestore
              .updateTimelinePost(parentPost.id, {
                mediaCaption: asset.caption,
              })
              .catch((err: unknown) => {
                logger.warn('[ReplyTaskUseCase] Failed to backfill mediaCaption to timeline_history', {
                  docId: parentPost.id,
                  error: err instanceof Error ? err.message : String(err),
                });
              });
          }
          return asset.caption;
        }
      } catch (err) {
        logger.warn('[ReplyTaskUseCase] Failed to resolve caption from assetId', {
          assetId: parentPost.assetId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (parentPost.mediaUrls && parentPost.mediaUrls.length > 0) {
      try {
        const firstUrl = parentPost.mediaUrls[0];
        let buffer: Buffer;
        let mimeType = 'image/jpeg';
        if (firstUrl.startsWith('gs://')) {
          buffer = await this.deps.storage.downloadImage(firstUrl);
          const cleanPath = firstUrl.split(/[?#]/, 1)[0].toLowerCase();
          if (cleanPath.endsWith('.png')) mimeType = 'image/png';
          else if (cleanPath.endsWith('.gif')) mimeType = 'image/gif';
          else if (cleanPath.endsWith('.webp')) mimeType = 'image/webp';
        } else {
          const downloaded = await downloadImage(firstUrl);
          buffer = downloaded.buffer;
          mimeType = downloaded.mimeType;
        }
        const analyzedCaption = await this.deps.gemini.analyzeImageCaption(
          buffer,
          mimeType,
          OBJECTIVE_IMAGE_CAPTION_PROMPT,
        );

        if (analyzedCaption) {
          logger.info('[ReplyTaskUseCase] Lazily analyzed parent post image caption (Tier 3)', {
            docId: parentPost.id,
            url: firstUrl,
          });
          if (parentPost.id) {
            await this.deps.firestore
              .updateTimelinePost(parentPost.id, {
                mediaCaption: analyzedCaption,
              })
              .catch((err: unknown) => {
                logger.warn(
                  '[ReplyTaskUseCase] Failed to write-back analyzed mediaCaption to timeline_history',
                  {
                    docId: parentPost.id,
                    error: err instanceof Error ? err.message : String(err),
                  },
                );
              });
          }
          return analyzedCaption;
        }
      } catch (err) {
        logger.warn('[ReplyTaskUseCase] Failed to lazily analyze parent post image', {
          mediaUrls: parentPost.mediaUrls,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return undefined;
  }
}
