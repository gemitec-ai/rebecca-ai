import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import { AppDependencies } from '../../types';
import { createBotIllustrationLookup } from '../../core/illustrationLookup.helpers';
import { executePostPipeline } from '../../core/postPipeline';
import { buildSystemPrompt } from '../../core/contextInjector';
import { logUpstreamWarningOrError } from '../../utils/httpError';
import { appendDefaultHashtagWithinLimit } from '../../utils/text';
import {
  INewsProvider,
  NewsResult,
  NewsUseCaseConfig,
  NewsCategory,
  NEWS_CATEGORIES,
  CategorySelector,
} from './types';
import { filterFreshNews } from './deduplicator';
import { logger } from '../../utils/logger';

export * from './types';
export * from './deduplicator';
export * from './providers/geminiSearch';

/**
 * Default category selector that picks a category uniformly at random from canonical NEWS_CATEGORIES.
 */
export const selectRandomCategory: CategorySelector = (): NewsCategory => {
  const index = Math.floor(Math.random() * NEWS_CATEGORIES.length);
  return NEWS_CATEGORIES[index];
};

/**
 * Executes a batch job to proactively post a news-related tweet.
 *
 * Selects a target category, retrieves headlines via an injected INewsProvider,
 * filters out recent duplicates using vector cosine similarity, generates a persona-grounded
 * post, and delivers it via the unified PostPipeline.
 *
 * If no fresh headlines are available, it returns a skipped status without coupling to fallback logic.
 */
export class ProactiveNewsUseCase {
  /**
   * Initializes the ProactiveNewsUseCase.
   *
   * @param deps Injected application dependencies.
   * @param newsProvider Injected news provider implementation.
   * @param config Injected news usecase configuration.
   * @param selectCategory Injected function to select the target news category for this execution.
   */
  constructor(
    private readonly deps: AppDependencies,
    private readonly newsProvider: INewsProvider,
    private readonly config: NewsUseCaseConfig,
    private readonly selectCategory: CategorySelector = selectRandomCategory,
  ) {}

  /**
   * Executes the proactive news post process.
   *
   * @returns A promise resolving to a NewsResult object.
   */
  async execute(): Promise<NewsResult> {
    logger.info('[ProactiveNewsUseCase] Starting Proactive News Post Batch');
    try {
      const targetCategory = this.selectCategory();
      logger.info('[ProactiveNewsUseCase] Target news category', { targetCategory });

      const rawNewsItems = await this.newsProvider.getNews(targetCategory);

      if (rawNewsItems.length === 0) {
        logger.info('[ProactiveNewsUseCase] No news items fetched for category', {
          category: targetCategory,
        });
        return { status: 'skipped', reason: 'no_headlines' };
      }

      logger.info('[ProactiveNewsUseCase] Fetched news items count', { count: rawNewsItems.length });

      const candidateNews = await filterFreshNews(
        this.deps,
        rawNewsItems,
        this.config.dedupLookbackDays,
        this.config.dedupSimilarityThreshold,
      );

      if (candidateNews.length === 0) {
        logger.info('[ProactiveNewsUseCase] All candidate headlines were duplicates of recent posts');
        return { status: 'skipped', reason: 'all_duplicates' };
      }

      const freshHeadlineTexts = candidateNews.map((c) => sanitizeUntrustedPromptText(c.headline, 300));
      logger.info('[ProactiveNewsUseCase] Fresh non-duplicate headlines', {
        freshHeadlines: freshHeadlineTexts,
      });

      const formattedNewsContext = candidateNews
        .map((c) => {
          const safeCat = sanitizeUntrustedPromptText(c.item.category, 64);
          const safeTitle = sanitizeUntrustedPromptText(c.headline, 300, {
            collapseHorizontalRules: true,
          });
          const safeSummary = sanitizeUntrustedPromptText(c.item.summary, 600, {
            collapseHorizontalRules: true,
          });
          return `・【${safeCat}】${safeTitle}\n  概要: ${safeSummary}`;
        })
        .join('\n\n');

      const timelineSummary = await this.deps.firestore.getTimelineSummary();
      const extendedPrompt = await this.deps.firestore.getExtendedPrompt();
      const safeTimelineSummary = timelineSummary
        ? sanitizeUntrustedPromptText(timelineSummary, 2000, { collapseHorizontalRules: true })
        : '';
      const safeExtendedPrompt = extendedPrompt
        ? sanitizeUntrustedPromptText(extendedPrompt, 2000, { collapseHorizontalRules: true })
        : '';

      const { systemInstruction } = await buildSystemPrompt({
        persona: this.deps.persona,
        promptContext: 'timeline',
        lang: 'ja',
        gemini: this.deps.gemini,
        anchoringContext: [
          `【今日のニュース候補（${targetCategory}）】\n${freshHeadlineTexts.join('\n')}`,
          safeExtendedPrompt ? `【近況・気分】${safeExtendedPrompt}` : '',
          safeTimelineSummary ? `【タイムラインの空気感】${safeTimelineSummary}` : '',
        ],
      });
      const personaName = this.deps.persona.metadata.displayName;
      const userCallsign = this.deps.persona.metadata.userCallsign.ja;
      const interestsStr = this.deps.persona.metadata.interests.join('・');
      const defaultHashtag = this.deps.persona.metadata.defaultHashtag;

      const newsPrompt = `あなたはAIキャラクター「${personaName}」として、今日の【${targetCategory}】の最新ニュースから、自身の関心領域（${interestsStr}など）を交えつつ${userCallsign}やフォロワーと盛り上がれそうな話題を【1つだけ】選び、ツイートを生成してください。

【今日のニュース候補（${targetCategory}）】
${formattedNewsContext}
${safeTimelineSummary ? `\n【直近のタイムライン要約】\n${safeTimelineSummary}\n` : ''}
${safeExtendedPrompt ? `\n【拡張ペルソナ・近況】\n${safeExtendedPrompt}\n` : ''}

【トピック選定の重要ルール】
- 殺人や痛ましい事故など、過度に暗いニュースや人が亡くなっているニュースは絶対に選ばないこと。必ず明るい話題を選んでください。
- 選定したニュースの【具体的な対象・固有名詞】（商品名、技術名、サービス名、店名・施設名など）を、ツイート本文の冒頭または文中に必ず明記すること（何についての話題かフォロワーが一目で理解できるようにすること）。
- ニュースの単なる要約や事実紹介だけで完結させないこと。話題に対する独自の着眼点や意見を簡潔に述べた上で、読み手が思わずリプライしたくなる具体的な問いかけ（2択の提示や具体的な選択への問いなど）を末尾に必ず含めること。
- 曖昧な質問（例: 「どう思いますか？」）は避け、読み手が即座に答えやすい具体的な問いかけとすること。
- selectedTitle には選定したニュースの【見出しタイトル】を出力すること。
- 投稿に合うイラストを添えたい場合は、最終JSONを確定する前に \`find_illustration(sceneQuery)\` を呼び出して候補を確認すること（sceneQuery には場所・動作・ポーズ・雰囲気と具体的な衣装／コスプレ／作品名／小物／地名などの固有名詞を含め、デフォルトの髪色・瞳色・キャラ名は省くこと）。返却キャプションが投稿と自然に調和するときだけ \`selectedIllustrationKey\` に該当キー（例: "cand_1"）を設定し、該当なし（NONE）や不自然な場合は必ず "" を出力すること。
${defaultHashtag ? `- ハッシュタグ（${defaultHashtag} 等）はシステムが自動付与するため、本文中には絶対に含めないでください。` : ''}`;

      const candidateHeadlines = candidateNews.map((c) => c.headline);
      const structuredPost = await this.deps.gemini.generateStructuredNewsPost(
        systemInstruction,
        newsPrompt,
        candidateHeadlines,
        createBotIllustrationLookup(this.deps),
      );
      const postText = appendDefaultHashtagWithinLimit(structuredPost.reply, defaultHashtag);
      const thought = structuredPost.thought;

      logger.info('[ProactiveNewsUseCase] Generated Post', { postText });
      logger.info('[ProactiveNewsUseCase] Selected News Title', {
        selectedTitle: structuredPost.selectedTitle,
      });

      // Deterministic resolution by exact headline matching with Fail-Fast check
      const matchedNews = candidateNews.find((c) => c.headline === structuredPost.selectedTitle);
      if (!matchedNews) {
        logger.error(
          '[ProactiveNewsUseCase] Model selected unknown title',
          undefined,
          {
            selectedTitle: structuredPost.selectedTitle,
            candidateHeadlines,
          },
        );
        throw new Error(
          `[ProactiveNewsUseCase] Selected headline "${structuredPost.selectedTitle}" not found in candidate list.`,
        );
      }

      const newsTitle = matchedNews.headline;
      let chosenEmbedding: number[] = matchedNews.embedding;
      if (chosenEmbedding.length === 0) {
        chosenEmbedding = await this.deps.gemini.generateEmbedding(matchedNews.headline);
      }
      if (chosenEmbedding.length === 0) {
        throw new Error(
          `[ProactiveNewsUseCase] Failed to obtain embedding for selected headline "${newsTitle}".`,
        );
      }

      const pipelineResult = await executePostPipeline(this.deps, {
        postType: 'news',
        text: postText,
        thought,
        matchedIllustration: structuredPost.matchedIllustration,
        metadata: {
          newsTitle,
          newsEmbedding: chosenEmbedding,
        },
      });

      return {
        status: 'success',
        post: pipelineResult.post,
        attachedMedia: pipelineResult.attachedMedia,
      };
    } catch (e) {
      logUpstreamWarningOrError(
        e,
        '[ProactiveNewsUseCase] Upstream warning',
        '[ProactiveNewsUseCase] Error in ProactiveNewsUseCase',
      );
      throw e;
    }
  }
}
