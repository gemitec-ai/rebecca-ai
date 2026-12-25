/**
 * @fileoverview Orchestrates autonomous appreciation tweet generation and posting for supporters.
 *
 * Adheres to:
 * - Deterministic input pre-filtering (sanitizer.ts) with injected runtime config
 * - Strict persona encapsulation via @rebecca/persona (zero leaked persona text)
 * - Living context injection (extendedPrompt, timelineSummary, dynamic personaAnchors)
 * - Multimodal image asset attachment via publishPost
 * - Fault tolerance (Error Boundary: marks status 'failed' on downstream errors without throwing)
 */

import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import { AppDependencies, type ISupportAndRewardsRepository } from '../../types';
import { publishPost } from '../../core/postPublisher';
import { buildSystemPrompt } from '../../core/contextInjector';
import { logUpstreamWarningOrError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { sanitizeSupporterName } from './sanitizer';
import { sanitizeTransactionIdForLog } from './transactionId.utils';
import { SupportTaskPayload, SupportTaskResult, SupportConfig } from './types';

/** Narrow persistence contract required by {@link SupportTaskUseCase}. */
export type SupportTransactionRepository = Pick<
  ISupportAndRewardsRepository,
  'getSupportTransactionById' | 'updateSupportTransaction'
>;

/**
 * Use case responsible for processing supporter appreciation posts.
 */
export class SupportTaskUseCase {
  private readonly repository: SupportTransactionRepository;

  /**
   * Initializes a new instance of SupportTaskUseCase with injected dependencies.
   *
   * @param deps - Injected application dependencies (repositories, Gemini services, X API, Persona).
   * @param config - Injected runtime configuration for portal URLs and sanitization rules.
   * @param repository - Optional narrow transaction repository override for unit testing.
   */
  constructor(
    private readonly deps: AppDependencies,
    private readonly config: SupportConfig,
    repository?: SupportTransactionRepository,
  ) {
    this.repository = repository ?? deps.supportRepo;
  }

  /**
   * Executes the support appreciation post workflow for a given transaction.
   *
   * @remarks
   * Error Boundary Contract:
   * This method captures all downstream LLM (Gemini 500) and X API exceptions, logs the incident,
   * updates the Firestore transaction document to `status: 'failed'` with the error message,
   * and returns a graceful `{ status: 'failed', reason }` result. It deliberately does NOT throw
   * to ensure Cloud Tasks acknowledges the message and prevents infinite poison-pill retry loops.
   *
   * @param payload - The task payload containing the target transactionId.
   * @returns A Promise resolving to {@link SupportTaskResult} indicating completed, skipped, or failed.
   */
  async execute(payload: SupportTaskPayload): Promise<SupportTaskResult> {
    const { transactionId } = payload;
    const logTransactionId = sanitizeTransactionIdForLog(transactionId);
    logger.info('[SupportTaskUseCase] Processing support appreciation task', {
      transactionId: logTransactionId,
    });

    const transaction = await this.repository.getSupportTransactionById(transactionId);
    if (!transaction) {
      logger.warn('[SupportTaskUseCase] Transaction document not found', {
        transactionId: logTransactionId,
      });
      return {
        status: 'failed',
        transactionId,
        reason: 'Transaction document not found',
      };
    }

    // Idempotency check: Skip if already processed or manually resolved
    if (transaction.status !== 'pending') {
      logger.info('[SupportTaskUseCase] Transaction already processed. Skipping', {
        transactionId: logTransactionId,
        currentStatus: transaction.status,
      });
      return {
        status: 'skipped',
        transactionId,
        reason: `Transaction already processed (status: ${transaction.status})`,
      };
    }

    const { safeName, isSanitized: isNameSanitized } = sanitizeSupporterName(transaction.rawName, {
      fallbackName: this.config.fallbackName,
      maxNameLength: this.config.maxNameLength,
    });

    try {
      const timelineSummary = await this.deps.timelineRepo.getTimelineSummary();
      const extendedPrompt = await this.deps.timelineRepo.getExtendedPrompt();
      const safeNameForPrompt = sanitizeUntrustedPromptText(
        safeName,
        Math.max(this.config.maxNameLength, safeName.length),
        { collapseHorizontalRules: true },
      );
      const safeItemLabel = sanitizeUntrustedPromptText(transaction.itemLabel, 120, {
        collapseHorizontalRules: true,
      });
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
        gemini: this.deps.geminiEmbedding,
        anchoringContext: [
          `【支援者】${safeNameForPrompt}`,
          `【差し入れ内容】${safeItemLabel}`,
          safeExtendedPrompt ? `【近況・気分】${safeExtendedPrompt}` : '',
          safeTimelineSummary ? `【タイムラインの空気感】${safeTimelineSummary}` : '',
        ],
      });
      const personaName = this.deps.persona.metadata.displayName;
      const userCallsign = this.deps.persona.metadata.userCallsign.ja;
      const affectionateTone = this.deps.persona.metadata.affectionateTone.ja;
      const defaultHashtag = this.deps.persona.metadata.defaultHashtag ?? '';

      const prompt = `あなたはAIキャラクター「${personaName}」です。
今、サポーター（${userCallsign}）から差し入れ（エネルギーサポート）が届きました！
X（Twitter）のメインタイムラインに向けて、あなた自身の言葉でゼロから考えたオリジナルのお礼ツイート本文（replyBody）を生成してください。

【サポーターのお名前（呼びかけ名）】
${safeNameForPrompt}

【差し入れアイテム】
${safeItemLabel}

【現在の近況・気分・思考（拡張プロンプト）】
${safeExtendedPrompt || '（特記事項なし）'}

【直近のタイムラインの空気感】
${safeTimelineSummary || '（特記事項なし）'}

【厳守ルール】
1. 完全非定型（テンプレート厳禁）:
   固定文の穴埋めは絶対に禁止です。あなたがいま取り組んでいる作業、近況、今の気分と結びつけながら、その場の感情で${affectionateTone}リアルな言葉をゼロから考えてください。
2. サポーターへの呼びかけ:
   本文中で必ず「${safeNameForPrompt}」と名前を呼んでください（例: 「${safeNameForPrompt}」${userCallsign}、${safeNameForPrompt} など自然な呼び方）。
3. 金銭表現の厳禁:
   「500円」「寄付」「課金」などの直接的な金銭用語は使わず、必ず「${safeItemLabel}」という世界観のアイテム名で表現してください。
4. メンション（@）の厳禁:
   他者への迷惑行為やスパム規約違反を防ぐため、「@」記号は絶対に出力に含めないでください。
5. 文字数制限:
   replyBody は最大90文字以内で簡潔かつ感情豊かにまとめてください（後からシステム側でURLとハッシュタグが自動付加されます）。`;

      const geminiResponse = await this.deps.geminiDialogue.generateStructuredSupportPost(
        systemInstruction,
        prompt,
      );

      const cleanReplyBody = geminiResponse.replyBody.trim();
      const hashtagLine = defaultHashtag ? `\n${defaultHashtag}` : '';
      const finalText = `${cleanReplyBody}\n\n── Official Supporters\n${this.config.officialPortalUrl}${hashtagLine}`;

      // Support appreciation tweets omit media so X renders the Official Portal OGP card.
      const publishResult = await publishPost(this.deps, {
        text: finalText,
        attachImage: false,
      });

      await this.deps.timelineRepo.saveTimelinePost({
        text: publishResult.text,
        thought: geminiResponse.thought,
        tweetId: publishResult.tweetId,
        mediaUrls: publishResult.mediaUrls,
        assetId: publishResult.assetId,
        postType: 'support',
      });

      await this.repository.updateSupportTransaction(transactionId, {
        status: 'completed',
        safeName,
        isNameSanitized,
        tweetId: publishResult.tweetId,
        tweetText: publishResult.text,
        processedAt: new Date().toISOString(),
      });

      logger.info('[SupportTaskUseCase] Successfully posted support appreciation tweet', {
        transactionId: logTransactionId,
        tweetId: publishResult.tweetId,
        isNameSanitized,
        attachedMedia: publishResult.attachedMedia,
      });

      return {
        status: 'completed',
        transactionId,
        tweetId: publishResult.tweetId,
        tweetText: publishResult.text,
        safeName,
        isNameSanitized,
        attachedMedia: publishResult.attachedMedia,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logUpstreamWarningOrError(
        error,
        '[SupportTaskUseCase] Upstream warning while posting support appreciation tweet',
        '[SupportTaskUseCase] Failed to post support appreciation tweet',
        { transactionId: logTransactionId },
      );

      await this.repository.updateSupportTransaction(transactionId, {
        status: 'failed',
        safeName,
        isNameSanitized,
        errorMessage,
      });

      return {
        status: 'failed',
        transactionId,
        safeName,
        isNameSanitized,
        reason: errorMessage,
      };
    }
  }
}
