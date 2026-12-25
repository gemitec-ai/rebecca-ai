/**
 * @fileoverview Domain service implementing {@link IGeminiDialogueService} for structured
 * conversational replies and proactive timeline post generation via {@link GeminiCoreClient}.
 */

import { ThinkingLevel } from '@google/genai';
import { formatHistoryWithInnerThought } from '@rebecca/memory';
import { PERSONA_RESPONSE_SCHEMA, type StructuredPersonaResponse } from '@rebecca/persona';
import {
  createSearchWebTool,
  type DialogueTurn,
  EmptyDialogueResponseError,
  type ILLMToolDialogueClient,
  PersonaToolRegistry,
  runToolDialogueLoop,
} from '@rebecca/tools';
import type { StructuredNewsPostResponse } from '../../features/news/types';
import type { StructuredPollPostResponse } from '../../features/poll/types';
import type { StructuredSupportPostResponse } from '../../features/support/types';
import type {
  BotIllustrationLookup,
  GenerateStructuredReplyOptions,
  IGeminiDialogueService,
  StructuredBotReplyResponse,
  StructuredTimelinePostWithIllustrationResponse,
} from '../../types';
import { rethrowUpstreamApiError } from '../../utils/httpError';
import {
  mapGeminiDialogueStepResult,
  toGeminiContents,
  toGeminiObjectSchema,
  toGeminiTools,
} from '../geminiDialogueAdapter';
import {
  createStructuredNewsPostSchema,
  createStructuredReplySchema,
  createStructuredTimelinePostWithIllustrationSchema,
  STRUCTURED_POLL_POST_SCHEMA,
  STRUCTURED_SUPPORT_POST_SCHEMA,
} from '../geminiSchemas';
import {
  createIllustrationToolBinding,
  type GeminiCoreClient,
  MAX_TOKENS_ERROR_MARKER,
  parseValidatedBotReplyPayload,
  throwIfMaxTokensTruncated,
  TOOL_DISPATCH_MAX_OUTPUT_TOKENS,
  TOOL_DISPATCH_PHASE_DIRECTIVE,
  truncateCodepoints,
} from './geminiCore.client';

/**
 * Generates structured persona dialogue replies and proactive timeline posts.
 */
export class GeminiDialogueService implements IGeminiDialogueService {
  constructor(private readonly core: GeminiCoreClient) {}

  /**
   * Generates a structured news post (`selectedTitle`, `thought`, `reply`, optional ReAct
   * `find_illustration` asset) constrained to candidate headlines via enum.
   *
   * @throws Error When client is uninitialized, candidateHeadlines is empty, model selects unknown title, or schema/API fails.
   */
  public async generateStructuredNewsPost(
    systemInstruction: string,
    prompt: string,
    candidateHeadlines: string[],
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredNewsPostResponse> {
    if (!candidateHeadlines || candidateHeadlines.length === 0) {
      throw new Error('Candidate headlines cannot be empty for structured news post generation');
    }

    const { parsed, hasCandidates, resolveSelectedIllustration } =
      await this.core.executeStructuredJsonWithIllustrationTool({
        systemInstruction,
        prompt,
        buildResponseSchema: (candidateKeys) =>
          createStructuredNewsPostSchema(candidateHeadlines, candidateKeys),
        operationErrorLabel: 'Error generating structured news post',
        targetLabel: 'structured news post',
        model: this.core.config.newsPostModel ?? this.core.config.model,
        findIllustrationCandidates,
      });

    if (
      typeof parsed['thought'] !== 'string' ||
      typeof parsed['reply'] !== 'string' ||
      typeof parsed['selectedTitle'] !== 'string' ||
      (hasCandidates && typeof parsed['selectedIllustrationKey'] !== 'string')
    ) {
      throw new Error('Gemini API returned malformed response schema for structured news post');
    }

    const trimmedReply = parsed['reply'].trim();
    if (!trimmedReply) {
      throw new Error('Gemini API returned structured news post with empty reply');
    }

    const selectedTitle = parsed['selectedTitle'].trim();
    if (!candidateHeadlines.includes(selectedTitle)) {
      throw new Error(
        `Gemini API returned selectedTitle "${selectedTitle}" outside candidateHeadlines`,
      );
    }

    const matchedIllustration =
      hasCandidates && typeof parsed['selectedIllustrationKey'] === 'string'
        ? resolveSelectedIllustration(parsed['selectedIllustrationKey'])
        : undefined;

    return {
      selectedTitle,
      thought: parsed['thought'].trim(),
      reply: trimmedReply,
      ...(matchedIllustration ? { matchedIllustration } : {}),
    };
  }

  /**
   * Generates a structured poll post (`thought`, `reply`, and 3-4 poll options).
   *
   * @throws Error When client is uninitialized, reply is empty, fewer than 3 valid options exist, or schema/API fails.
   */
  public async generateStructuredPollPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPollPostResponse> {
    const parsed = await this.core.executeStructuredJsonGeneration({
      systemInstruction,
      prompt,
      responseSchema: STRUCTURED_POLL_POST_SCHEMA,
      operationErrorLabel: 'Error generating structured poll post',
      targetLabel: 'structured poll post',
    });

    if (
      typeof parsed['thought'] !== 'string' ||
      typeof parsed['reply'] !== 'string' ||
      !Array.isArray(parsed['options'])
    ) {
      throw new Error('Gemini API returned malformed response schema for structured poll post');
    }

    const trimmedReply = parsed['reply'].trim();
    if (!trimmedReply) {
      throw new Error('Gemini API returned structured poll post with empty reply');
    }

    const validOptions = parsed['options']
      .filter((opt: unknown): opt is string => typeof opt === 'string' && opt.trim().length > 0)
      .map((opt: string) => truncateCodepoints(opt.trim(), 25))
      .slice(0, 4);

    if (validOptions.length < 3) {
      throw new Error('Gemini API returned fewer than 3 valid poll options');
    }

    return {
      thought: parsed['thought'].trim(),
      reply: trimmedReply,
      options: validOptions,
    };
  }

  /**
   * Generates a structured support appreciation post (`thought` and `replyBody`).
   *
   * @throws Error When client is uninitialized, replyBody is empty, or schema/API fails.
   */
  public async generateStructuredSupportPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredSupportPostResponse> {
    const parsed = await this.core.executeStructuredJsonGeneration({
      systemInstruction,
      prompt,
      responseSchema: STRUCTURED_SUPPORT_POST_SCHEMA,
      operationErrorLabel: 'Failed to generate structured support post via Gemini',
      targetLabel: 'structured support post',
      errorContext: { promptLength: prompt.length },
    });

    if (typeof parsed['thought'] !== 'string' || typeof parsed['replyBody'] !== 'string') {
      throw new Error('Gemini API returned malformed response schema for structured support post');
    }

    const trimmedReply = parsed['replyBody'].trim();
    if (!trimmedReply) {
      throw new Error('Gemini API returned structured support post with empty replyBody');
    }

    return {
      thought: parsed['thought'].trim(),
      replyBody: trimmedReply,
    };
  }

  /**
   * Generates a structured timeline post (`thought` + `reply`) without ReAct `find_illustration`.
   *
   * @throws Error When client is uninitialized, reply is empty, or schema/API fails.
   */
  public async generateStructuredTimelinePost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPersonaResponse> {
    const parsed = await this.core.executeStructuredJsonGeneration({
      systemInstruction,
      prompt,
      responseSchema: PERSONA_RESPONSE_SCHEMA,
      operationErrorLabel: 'Error generating structured timeline post',
      targetLabel: 'structured post',
    });

    if (typeof parsed['thought'] !== 'string' || typeof parsed['reply'] !== 'string') {
      throw new Error('Gemini API returned malformed response schema for structured timeline post');
    }

    const reply = parsed['reply'].trim();
    if (!reply) {
      throw new Error('Gemini API returned structured response with empty reply');
    }
    return { thought: parsed['thought'].trim(), reply };
  }

  /**
   * Generates a structured timeline post (`thought`, `reply`, optional ReAct `find_illustration` asset).
   *
   * @throws Error When client is uninitialized, reply/selectedIllustrationKey are malformed, or upstream API fails.
   */
  public async generateStructuredTimelinePostWithIllustration(
    systemInstruction: string,
    prompt: string,
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredTimelinePostWithIllustrationResponse> {
    const { parsed, hasCandidates, resolveSelectedIllustration } =
      await this.core.executeStructuredJsonWithIllustrationTool({
        systemInstruction,
        prompt,
        buildResponseSchema: (candidateKeys) =>
          createStructuredTimelinePostWithIllustrationSchema(candidateKeys),
        operationErrorLabel: 'Error generating structured timeline post with illustration',
        targetLabel: 'structured timeline post with illustration',
        findIllustrationCandidates,
      });

    if (
      typeof parsed['thought'] !== 'string' ||
      typeof parsed['reply'] !== 'string' ||
      (hasCandidates && typeof parsed['selectedIllustrationKey'] !== 'string')
    ) {
      throw new Error(
        'Gemini API returned malformed response schema for structured timeline post with illustration',
      );
    }

    const reply = parsed['reply'].trim();
    if (!reply) {
      throw new Error('Gemini API returned structured response with empty reply');
    }

    const matchedIllustration =
      hasCandidates && typeof parsed['selectedIllustrationKey'] === 'string'
        ? resolveSelectedIllustration(parsed['selectedIllustrationKey'])
        : undefined;

    return {
      thought: parsed['thought'].trim(),
      reply,
      ...(matchedIllustration ? { matchedIllustration } : {}),
    };
  }

  /**
   * Generates a structured conversational reply (`detectedLanguage`, `thought`, `reply`,
   * plus optional ReAct `find_illustration` asset and `imageSummary`) with `search_web` tool
   * calling and inline multimodal image understanding.
   *
   * @throws Error When the client is uninitialized, response is empty/malformed, or upstream API fails.
   */
  public async generateStructuredReply(
    options: GenerateStructuredReplyOptions,
  ): Promise<StructuredBotReplyResponse> {
    const aiClient = this.core.requireClient();

    const {
      systemInstruction,
      history,
      userInput,
      promptLang,
      attachedImages,
      findIllustrationCandidates,
      includeImageSummary: requestedImageSummary = false,
    } = options;

    const hasImages = Boolean(attachedImages && attachedImages.length > 0);
    const includeImageSummary = Boolean(requestedImageSummary && hasImages);
    const includeIllustrationKey = Boolean(findIllustrationCandidates);

    const defaults = this.core.buildStructuredGenerationDefaults(8192);
    const toolDispatchInstruction = `${systemInstruction}\n\n${TOOL_DISPATCH_PHASE_DIRECTIVE}`;

    const initialTurns: DialogueTurn[] = formatHistoryWithInnerThought(
      history,
      this.core.config.appTimezone,
      promptLang,
    ).map((turn) => ({
      role: turn.role === 'model' ? 'assistant' : 'user',
      text: turn.text,
    }));

    const baseRegistry = new PersonaToolRegistry().register(
      createSearchWebTool({ search: (q) => this.core.executeWebSearch(q) }),
    );
    const illustrationBinding = createIllustrationToolBinding(
      findIllustrationCandidates,
      baseRegistry,
    );

    const dialogueClient: ILLMToolDialogueClient = {
      generateStep: async (stepCtx) => {
        const genAiTools = toGeminiTools(stepCtx.declarations);
        const isToolDispatchPhase = genAiTools.length > 0;
        const requestConfig = isToolDispatchPhase
          ? {
              systemInstruction: toolDispatchInstruction,
              maxOutputTokens: TOOL_DISPATCH_MAX_OUTPUT_TOKENS,
              tools: genAiTools,
              safetySettings: [],
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            }
          : {
              systemInstruction,
              maxOutputTokens: defaults.maxOutputTokens,
              responseMimeType: 'application/json',
              responseSchema: toGeminiObjectSchema(
                createStructuredReplySchema({
                  illustrationCandidateKeys: illustrationBinding.getExposedKeys(),
                  includeImageSummary,
                }),
              ),
              safetySettings: [],
              temperature: defaults.temperature,
              topP: defaults.topP,
              thinkingConfig: defaults.thinkingConfig,
            };

        const response = await aiClient.models.generateContent({
          model: this.core.config.model,
          contents: toGeminiContents(stepCtx, attachedImages),
          config: requestConfig,
        });

        if (!isToolDispatchPhase) {
          throwIfMaxTokensTruncated(response, 'structured reply', stepCtx.rounds.length > 0);
        }

        return mapGeminiDialogueStepResult(response);
      },
    };

    try {
      const parsed = await runToolDialogueLoop({
        initialTurns,
        userInput,
        toolRegistry: illustrationBinding.toolRegistry,
        maxToolRounds: includeIllustrationKey ? 2 : 1,
        client: dialogueClient,
        tryAcceptStepOutput: () => undefined,
        parseOutput: (rawText, afterToolExecution) => {
          const result = parseValidatedBotReplyPayload(rawText, {
            requireIllustrationKey: illustrationBinding.getExposedKeys().length > 0,
            requireImageSummary: includeImageSummary,
          });
          if (!result) {
            throw new Error(
              afterToolExecution
                ? 'Gemini API returned invalid or incomplete structured response after function execution.'
                : 'Gemini API returned invalid or incomplete structured response.',
            );
          }
          return result;
        },
      });
      const matchedIllustration =
        parsed.selectedIllustrationKey !== undefined
          ? illustrationBinding.resolveSelectedIllustration(parsed.selectedIllustrationKey)
          : undefined;
      return {
        detectedLanguage: parsed.detectedLanguage,
        thought: parsed.thought,
        reply: parsed.reply,
        ...(matchedIllustration ? { matchedIllustration } : {}),
        ...(parsed.imageSummary !== undefined ? { imageSummary: parsed.imageSummary } : {}),
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes(MAX_TOKENS_ERROR_MARKER)) {
        throw error;
      }
      if (error instanceof EmptyDialogueResponseError) {
        return rethrowUpstreamApiError(
          new Error(
            error.afterToolExecution
              ? 'Gemini API returned empty structured response after function execution.'
              : 'Gemini API returned empty structured response.',
            { cause: error },
          ),
          'Error generating structured reply with Gemini',
        );
      }
      return rethrowUpstreamApiError(error, 'Error generating structured reply with Gemini');
    }
  }
}
