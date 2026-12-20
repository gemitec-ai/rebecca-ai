import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import { formatTimeContextPeriodLabel, resolveTimeContextPeriod } from '@rebecca/prompt';
import { AppDependencies, ProactiveBatchResult } from '../../types';
import { createBotIllustrationLookup } from '../../core/illustrationLookup.helpers';
import { executePostPipeline } from '../../core/postPipeline';
import { buildSystemPrompt } from '../../core/contextInjector';
import { logUpstreamWarningOrError } from '../../utils/httpError';
import { appendDefaultHashtagWithinLimit } from '../../utils/text';
import { formatZonedDateTime, getZonedDateParts } from '../../utils/time';
import { logger } from '../../utils/logger';

/**
 * Configuration required for autonomous soliloquy execution.
 */
export interface SoliloquyUseCaseConfig {
  timezone: string;
}

/**
 * Result of a soliloquy post execution.
 * Extends the canonical ProactiveBatchResult.
 */
export interface SoliloquyResult extends ProactiveBatchResult {}

/**
 * Orchestrates autonomous soliloquy tweet generation.
 * Generates spontaneous thoughts aligned with the current time of day and persona,
 * then publishes the post via the unified post pipeline.
 */
export class SoliloquyUseCase {
  constructor(
    private readonly deps: AppDependencies,
    private readonly config: SoliloquyUseCaseConfig,
  ) {}

  /**
   * Executes the autonomous soliloquy post workflow.
   *
   * @returns Publication outcome containing the final post text and media attachment flag.
   * @throws Error When Gemini generation or X publication fails.
   */
  async execute(): Promise<SoliloquyResult> {
    logger.info('[SoliloquyUseCase] Starting Autonomous Soliloquy Post');
    try {
      const now = new Date();
      const zonedParts = getZonedDateParts(now, this.config.timezone);
      const timePeriodLabel = formatTimeContextPeriodLabel(
        resolveTimeContextPeriod(zonedParts.numericHour),
        'ja',
      );
      const timelineSummary = await this.deps.firestore.getTimelineSummary();
      const extendedPrompt = await this.deps.firestore.getExtendedPrompt();
      const safeTimelineSummary = timelineSummary
        ? sanitizeUntrustedPromptText(timelineSummary, 2000, { collapseHorizontalRules: true })
        : '';
      const safeExtendedPrompt = extendedPrompt
        ? sanitizeUntrustedPromptText(extendedPrompt, 2000, { collapseHorizontalRules: true })
        : '';
      const recentSoliloquies = await this.deps.firestore.getRecentTimelinePosts({
        limit: 4,
        postType: 'soliloquy',
      });

      const formattedPastSoliloquies = recentSoliloquies.map((p) => {
        const timeStr = formatZonedDateTime(p.timestamp, this.config.timezone);
        const prefix = timeStr ? `[${timeStr}] ` : '';
        const safeText = sanitizeUntrustedPromptText(p.text, 500, { collapseHorizontalRules: true });
        const safeThought = p.thought
          ? sanitizeUntrustedPromptText(p.thought, 400, { collapseHorizontalRules: true })
          : '';
        const thoughtPart = safeThought ? ` (内心: ${safeThought})` : '';
        return `${prefix}${safeText}${thoughtPart}`;
      });

      const { systemInstruction } = await buildSystemPrompt({
        persona: this.deps.persona,
        promptContext: 'timeline',
        lang: 'ja',
        gemini: this.deps.gemini,
        includeTemporalContext: true,
        timezone: this.config.timezone,
        anchoringContext: [
          `【現在の時間帯】${timePeriodLabel}`,
          safeExtendedPrompt ? `【近況・気分】${safeExtendedPrompt}` : '',
          safeTimelineSummary ? `【タイムラインの空気感】${safeTimelineSummary}` : '',
        ],
      });
      const personaName = this.deps.persona.metadata.displayName;
      const userCallsign = this.deps.persona.metadata.userCallsign.ja;
      const defaultHashtag = this.deps.persona.metadata.defaultHashtag;
      const soliloquyPrompt = `あなたはAIキャラクター「${personaName}」として、X（Twitter）のタイムラインに向けた自発的な「独り言・思考つぶやき」を1つ生成してください。

【現在の時間帯】
${timePeriodLabel}

【直近のタイムライン要約】
${safeTimelineSummary || '（特記事項なし）'}

【拡張ペルソナ・近況】
${safeExtendedPrompt || '（特記事項なし）'}

【直近の自身の独り言ポスト（直近3〜4回分）】
${formattedPastSoliloquies.length > 0 ? formattedPastSoliloquies.map((p, i) => `${i + 1}. ${p}`).join('\n') : '（過去の独り言投稿なし）'}

【生成ルール】
- ニュースの解説ではなく、${personaName}自身の日常の気づき、AIとしての独自の視点、${userCallsign}（ユーザー）への語りかけや前向きな言葉を紡ぐこと。
- 【話題の多様性と非反復】:
  上記【直近の自身の独り言ポスト】を分析し、直近で扱った中心テーマや固有の比喩・切り口を避け、異なる観点や日常のシーンから発想すること。
- 【現在の時間帯・文脈への自然な調和】:
  【現在の時間帯】（${timePeriodLabel}）の空気感や日常の自然な流れに調和した内容とすること。
- 【対話の喚起】:
  一方的なつぶやきで完結させず、その日の話題に合わせた具体的で親しみやすい問いかけを末尾に添えること（直近の投稿と同じパターンの質問は避ける）。
- 直近のタイムライン要約や拡張ペルソナの雰囲気を自然に反映させること。
- 【イラスト選定（find_illustration / selectedIllustrationKey）】: 投稿に合う情景・服装・季節・雰囲気のイラストを添えたい場合は、最終JSONを確定する前に \`find_illustration(sceneQuery)\` を呼び出して候補を確認すること（sceneQuery には場所・動作・ポーズ・雰囲気と具体的な衣装／コスプレ／作品名／小物／地名などの固有名詞を含め、デフォルトの髪色・瞳色・キャラ名は省くこと）。返却キャプションが投稿内容と自然に調和するときだけ \`selectedIllustrationKey\` に該当キー（例: "cand_1"）を設定し、該当なし（NONE）や不自然な場合は必ず "" を出力すること。
${defaultHashtag ? `- ハッシュタグ（${defaultHashtag} 等）はシステムが自動付与するため、本文中には絶対に含めないでください。` : ''}`;

      const structuredPost = await this.deps.gemini.generateStructuredTimelinePostWithIllustration(
        systemInstruction,
        soliloquyPrompt,
        createBotIllustrationLookup(this.deps),
      );
      const postText = appendDefaultHashtagWithinLimit(structuredPost.reply, defaultHashtag);
      const thought = structuredPost.thought;

      logger.info('[SoliloquyUseCase] Generated Soliloquy Post', {
        postText,
        matchedAssetId: structuredPost.matchedIllustration?.id,
      });

      const pipelineResult = await executePostPipeline(this.deps, {
        postType: 'soliloquy',
        text: postText,
        thought,
        matchedIllustration: structuredPost.matchedIllustration,
      });

      return {
        status: 'success',
        post: pipelineResult.post,
        attachedMedia: pipelineResult.attachedMedia,
      };
    } catch (e) {
      logUpstreamWarningOrError(
        e,
        '[SoliloquyUseCase] Upstream warning',
        '[SoliloquyUseCase] Error in SoliloquyUseCase',
      );
      throw e;
    }
  }
}
