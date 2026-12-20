/**
 * @fileoverview Gemini API service wrapper.
 * Provides functions for generating structured replies and timeline posts with ReAct
 * `find_illustration` tool selection, dreaming, evolution, and semantic embeddings.
 */

import { FinishReason, FunctionCallingConfigMode, GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  DEFAULT_SELF_REFLECTION_SYSTEM_INSTRUCTION,
  formatHistoryWithInnerThought,
  sanitizeUntrustedPromptText,
} from '@rebecca/memory';
import {
  parsePersonaJsonObject,
  PERSONA_RESPONSE_SCHEMA,
  type StructuredPersonaObjectSchema,
  type StructuredPersonaResponse,
} from '@rebecca/persona';
import {
  isSupportedDialogueLanguage,
  type SupportedDialogueLanguage,
} from '@rebecca/prompt';
import {
  createFindIllustrationTool,
  createSearchWebTool,
  type DialogueTurn,
  EmptyDialogueResponseError,
  FIND_ILLUSTRATION_TOOL_NAME,
  type FindIllustrationCandidate,
  type ILLMToolDialogueClient,
  MAX_FIND_ILLUSTRATION_CANDIDATES,
  PersonaToolRegistry,
  runToolDialogueLoop,
} from '@rebecca/tools';
import type {
  BotIllustrationLookup,
  ConversationLogEntry,
  GenerateStructuredReplyOptions,
  IGeminiService,
  ImageDocWithId,
  StructuredBotReplyResponse,
  StructuredTimelinePostWithIllustrationResponse,
  UserCoreProfile,
} from '../types';
import type { StructuredNewsPostResponse } from '../features/news/types';
import type { StructuredPollPostResponse } from '../features/poll/types';
import type { StructuredSupportPostResponse } from '../features/support/types';
import {
  IMAGE_EMBEDDING_DIMENSION,
  isValidImageEmbeddingVector,
  parseUpstreamApiError,
} from '@rebecca/types';
import { logger } from '../utils/logger';
import { rethrowUpstreamApiError } from '../utils/httpError';
import {
  mapGeminiDialogueStepResult,
  toGeminiContents,
  toGeminiObjectSchema,
  toGeminiTools,
} from './geminiDialogueAdapter';
import {
  createStructuredNewsPostSchema,
  createStructuredReplySchema,
  createStructuredTimelinePostWithIllustrationSchema,
  STRUCTURED_POLL_POST_SCHEMA,
  STRUCTURED_SUPPORT_POST_SCHEMA,
} from './geminiSchemas';

/**
 * Configuration options required by GeminiService.
 */
export interface GeminiServiceConfig {
  apiKey?: string;
  model: string;
  embeddingModel: string;
  judgeModel?: string;
  visionModel: string;
  searchModel: string;
  backgroundModel: string;
  newsPostModel?: string;
  appTimezone?: string;
  temperature?: number;
  topP?: number;
  thinkingLevel?: ThinkingLevel;
}

const EMPTY_USER_PROFILE: UserCoreProfile = {};

const stripCrlf = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim();

const MAX_TOKENS_ERROR_MARKER = 'finishReason=MAX_TOKENS';
const TOOL_DISPATCH_MAX_OUTPUT_TOKENS = 256;
const TOOL_DISPATCH_PHASE_DIRECTIVE =
  '[Tool Dispatch Phase] Decide whether calling any registered tool (e.g., find_illustration, search_web) improves this turn; you may call multiple tools in parallel if helpful. Do NOT write the final reply or JSON in this step—if no tool is needed, reply ONLY with "NO_TOOL".';
const FORCED_ILLUSTRATION_LOOKUP_DIRECTIVE =
  '[Tool Dispatch Phase] Call find_illustration(sceneQuery) now to search candidate illustrations matching your planned post scene. Do NOT write the final post or JSON in this step.';

function throwIfMaxTokensTruncated(
  response: {
    candidates?: Array<{ finishReason?: FinishReason }>;
    usageMetadata?: { thoughtsTokenCount?: number; candidatesTokenCount?: number };
  },
  targetLabel: string,
  afterToolExecution = false,
): void {
  const finishReason = response.candidates?.[0]?.finishReason;
  if (finishReason === FinishReason.MAX_TOKENS) {
    logger.warn('[GeminiService] Truncated output due to finishReason=MAX_TOKENS', {
      targetLabel,
      afterToolExecution,
      thoughtsTokenCount: response.usageMetadata?.thoughtsTokenCount,
      candidatesTokenCount: response.usageMetadata?.candidatesTokenCount,
    });
    throw new Error(
      afterToolExecution
        ? `Gemini API truncated ${targetLabel} output after tool execution (${MAX_TOKENS_ERROR_MARKER}).`
        : `Gemini API truncated ${targetLabel} output (${MAX_TOKENS_ERROR_MARKER}).`,
    );
  }
}

const truncateCodepoints = (text: string, maxCodepoints: number): string =>
  Array.from(text).slice(0, maxCodepoints).join('').trim();

interface IllustrationToolBinding {
  readonly toolRegistry: PersonaToolRegistry;
  getExposedKeys(): readonly string[];
  resolveSelectedIllustration(rawKey: string): ImageDocWithId | undefined;
}

/**
 * Builds a turn-scoped ReAct `find_illustration` binding exposing up to 3 sanitized captions
 * with opaque keys (`cand_1..cand_3`) and resolving model output strictly from `candidateMap`.
 */
function createIllustrationToolBinding(
  findIllustrationCandidates?: BotIllustrationLookup,
  baseRegistry: PersonaToolRegistry = new PersonaToolRegistry(),
): IllustrationToolBinding {
  const candidateMap = new Map<string, ImageDocWithId>();
  let toolRegistry = baseRegistry;

  if (findIllustrationCandidates) {
    toolRegistry = toolRegistry.register(
      createFindIllustrationTool(
        async (sceneQuery: string): Promise<ReadonlyArray<FindIllustrationCandidate>> => {
          const matchedAssets = await findIllustrationCandidates(sceneQuery);
          const exposed: FindIllustrationCandidate[] = [];
          for (const asset of matchedAssets) {
            if (exposed.length >= MAX_FIND_ILLUSTRATION_CANDIDATES) {
              break;
            }
            const sanitizedCaption = sanitizeUntrustedPromptText(asset.caption, 260);
            if (!sanitizedCaption) {
              continue;
            }
            const key = `cand_${candidateMap.size + 1}`;
            candidateMap.set(key, asset);
            exposed.push({ key, caption: sanitizedCaption });
          }
          return exposed;
        },
        { maxCalls: 1 },
      ),
    );
  }

  return {
    toolRegistry,
    getExposedKeys(): readonly string[] {
      return Array.from(candidateMap.keys());
    },
    resolveSelectedIllustration(rawKey: string): ImageDocWithId | undefined {
      const trimmedKey = rawKey.trim();
      if (!trimmedKey || trimmedKey === 'NONE') {
        return undefined;
      }
      const matched = candidateMap.get(trimmedKey);
      if (!matched) {
        logger.warn('[GeminiService] Ignoring unrecognized selectedIllustrationKey', {
          selectedIllustrationKey: stripCrlf(trimmedKey),
        });
        return undefined;
      }
      return matched;
    },
  };
}

interface ParsedBotReplyPayload {
  readonly detectedLanguage: SupportedDialogueLanguage;
  readonly thought: string;
  readonly reply: string;
  readonly selectedIllustrationKey?: string;
  readonly imageSummary?: string;
}

/**
 * Parses and strictly validates structured bot reply JSON without speculative fallbacks.
 */
function parseValidatedBotReplyPayload(
  rawText: string,
  options: { readonly requireIllustrationKey: boolean; readonly requireImageSummary: boolean },
): ParsedBotReplyPayload | undefined {
  const parsed = parsePersonaJsonObject(rawText);
  if (!parsed) {
    return undefined;
  }

  const rawLang = parsed['detectedLanguage'];
  if (!isSupportedDialogueLanguage(rawLang)) {
    return undefined;
  }
  const detectedLanguage: SupportedDialogueLanguage = rawLang;

  const rawThought = parsed['thought'];
  if (typeof rawThought !== 'string') {
    return undefined;
  }
  const thought = rawThought.trim();

  const rawReply = parsed['reply'];
  if (typeof rawReply !== 'string') {
    return undefined;
  }
  const reply = rawReply.trim();
  if (!reply) {
    return undefined;
  }

  let selectedIllustrationKey: string | undefined;
  if (options.requireIllustrationKey) {
    const rawKey = parsed['selectedIllustrationKey'];
    if (typeof rawKey !== 'string') {
      return undefined;
    }
    selectedIllustrationKey = rawKey.trim();
  }

  let imageSummary: string | undefined;
  if (options.requireImageSummary) {
    const rawSummary = parsed['imageSummary'];
    if (typeof rawSummary !== 'string') {
      return undefined;
    }
    const normalized = rawSummary.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return undefined;
    }
    imageSummary = truncateCodepoints(normalized, 260);
  }

  return {
    detectedLanguage,
    thought,
    reply,
    ...(selectedIllustrationKey !== undefined ? { selectedIllustrationKey } : {}),
    ...(imageSummary !== undefined ? { imageSummary } : {}),
  };
}

/**
 * Encapsulates interactions with Google Gemini Large Language Models.
 * Implements IGeminiService with explicit constructor injection and fail-fast schema boundaries.
 */
export class GeminiService implements IGeminiService {
  private ai: GoogleGenAI | null = null;

  constructor(
    private readonly config: GeminiServiceConfig,
    client?: GoogleGenAI,
  ) {
    if (client) {
      this.ai = client;
    } else if (config.apiKey) {
      this.ai = new GoogleGenAI({ apiKey: config.apiKey });
    }
  }

  /**
   * Generates an updated core profile by assimilating recent episodic memories.
   *
   * @throws Error When the client is uninitialized, output is empty/non-object, or upstream API fails.
   */
  async generateDreaming(
    systemPrompt: string,
    episodicBuffer: ConversationLogEntry[],
    coreProfile: UserCoreProfile,
  ): Promise<UserCoreProfile> {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }
    try {
      const prompt = `
        【過去のCore Profile】
        ${JSON.stringify(coreProfile, null, 2)}
        
        【今日の未統合ログ】
        ${JSON.stringify(episodicBuffer, null, 2)}
        `;

      const response = await this.ai.models.generateContent({
        model: this.config.backgroundModel,
        contents: prompt,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: 'application/json',
          safetySettings: [],
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error('Gemini API returned empty Dreaming consolidation response');
      }
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Gemini API returned non-object Dreaming consolidation response');
      }
      return parsed as UserCoreProfile;
    } catch (error) {
      return rethrowUpstreamApiError(error, 'Error in Dreaming generation');
    }
  }

  /**
   * Builds shared sampling, thinking, and max-token defaults for structured JSON generation.
   */
  private buildStructuredGenerationDefaults(maxOutputTokens = 8192): {
    readonly maxOutputTokens: number;
    readonly temperature: number;
    readonly topP: number;
    readonly thinkingConfig: { readonly thinkingLevel: ThinkingLevel };
  } {
    return {
      maxOutputTokens,
      temperature: this.config.temperature ?? 1.2,
      topP: this.config.topP ?? 0.95,
      thinkingConfig: {
        thinkingLevel: this.config.thinkingLevel ?? ThinkingLevel.MEDIUM,
      },
    };
  }

  /**
   * Analyzes conversation logs to extract user trends and issues, outputting an evolution prompt for the AI persona.
   *
   * @throws Error When upstream API fails with HTTP errors or network failure.
   */
  async generateEvolutionPrompt(prompt: string): Promise<string> {
    if (!this.ai) return '';

    try {
      const response = await this.ai.models.generateContent({
        model: this.config.model,
        contents: prompt,
        config: {
          safetySettings: [],
        },
      });
      return response.text?.trim() ?? '';
    } catch (e) {
      return rethrowUpstreamApiError(e, 'Error in Evolution generation');
    }
  }

  /**
   * Audits a generated evolution prompt to ensure it adheres to safety and persona guidelines.
   */
  async auditEvolutionPrompt(
    _candidatePrompt: string,
    auditInstruction: string,
  ): Promise<{ pass: boolean; reason?: string }> {
    if (!this.ai) {
      return { pass: false, reason: 'Gemini API client not initialized' };
    }

    try {
      const response = await this.ai.models.generateContent({
        model: this.config.judgeModel ?? this.config.model,
        contents: auditInstruction,
        config: {
          responseMimeType: 'application/json',
        },
      });
      const parsed = response.text ? parsePersonaJsonObject(response.text) : null;
      if (!parsed || typeof parsed['pass'] !== 'boolean') {
        return { pass: false, reason: 'Invalid audit JSON response' };
      }
      return {
        pass: parsed['pass'],
        ...(typeof parsed['reason'] === 'string' ? { reason: parsed['reason'] } : {}),
      };
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Evolution audit upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error in Evolution audit', e);
      }
      return { pass: false, reason: 'Audit API Error' };
    }
  }

  /**
   * Analyzes a user's social media profile description to extract attributes and preferences.
   *
   * @remarks Fault-Isolation Contract: Best-effort onboarding helper; failures log severity by
   *   upstream status and return an empty profile so user replies proceed without interruption.
   */
  async analyzeUserProfile(prompt: string): Promise<UserCoreProfile> {
    if (!this.ai || !prompt) return EMPTY_USER_PROFILE;
    try {
      const response = await this.ai.models.generateContent({
        model: this.config.backgroundModel,
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error('Gemini API returned empty user profile analysis response');
      }
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Gemini API returned non-object user profile analysis response');
      }
      return parsed as UserCoreProfile;
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`User profile analysis upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error analyzing user profile', e);
      }
      return EMPTY_USER_PROFILE;
    }
  }

  /**
   * Executes a constrained structured JSON generation request via Gemini and returns
   * the parsed JSON object record, applying unified guardrails and error propagation.
   *
   * @throws Error When the client is uninitialized, prompt is blank, response is truncated/empty/malformed, or upstream API fails.
   */
  private async executeStructuredJsonGeneration(options: {
    systemInstruction: string;
    prompt: string;
    responseSchema: StructuredPersonaObjectSchema;
    operationErrorLabel: string;
    targetLabel: string;
    model?: string;
    maxOutputTokens?: number;
    errorContext?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }
    const contentStr = options.prompt;
    if (!contentStr || !contentStr.trim()) {
      throw new Error(`Prompt cannot be empty for ${options.targetLabel} generation`);
    }

    const aiClient = this.ai;
    const defaults = this.buildStructuredGenerationDefaults(options.maxOutputTokens ?? 8192);
    let response;
    try {
      response = await aiClient.models.generateContent({
        model: options.model ?? this.config.model,
        contents: contentStr,
        config: {
          systemInstruction: options.systemInstruction,
          maxOutputTokens: defaults.maxOutputTokens,
          responseMimeType: 'application/json',
          responseSchema: toGeminiObjectSchema(options.responseSchema),
          safetySettings: [],
          temperature: defaults.temperature,
          topP: defaults.topP,
          thinkingConfig: defaults.thinkingConfig,
        },
      });
    } catch (e) {
      return rethrowUpstreamApiError(e, options.operationErrorLabel, options.errorContext);
    }

    throwIfMaxTokensTruncated(response, options.targetLabel);

    const rawText = response.text?.trim();
    if (!rawText) {
      throw new Error(`Gemini API returned empty response for ${options.targetLabel}`);
    }

    const parsed = parsePersonaJsonObject(rawText);
    if (!parsed) {
      throw new Error(`Gemini API returned malformed response schema for ${options.targetLabel}`);
    }
    return parsed;
  }

  /**
   * Executes a two-phase ReAct generation request:
   * - Phase 1 (Tool Dispatch, when `findIllustrationCandidates` is provided): `MINIMAL` thinking,
   *   no `responseSchema`, `FunctionCallingConfigMode.ANY` forcing `find_illustration` lookup.
   * - Phase 2 (Structured Synthesis): `MEDIUM` thinking, strict `responseSchema` dynamically
   *   including `selectedIllustrationKey` with `enum` ONLY when Phase 1 exposed candidates.
   */
  private async executeStructuredJsonWithIllustrationTool(options: {
    systemInstruction: string;
    prompt: string;
    buildResponseSchema: (candidateKeys: readonly string[]) => StructuredPersonaObjectSchema;
    operationErrorLabel: string;
    targetLabel: string;
    model?: string;
    findIllustrationCandidates?: BotIllustrationLookup;
  }): Promise<{
    readonly parsed: Record<string, unknown>;
    readonly hasCandidates: boolean;
    readonly resolveSelectedIllustration: (rawKey: string) => ImageDocWithId | undefined;
  }> {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }
    if (!options.prompt || !options.prompt.trim()) {
      throw new Error(`Prompt cannot be empty for ${options.targetLabel} generation`);
    }

    const aiClient = this.ai;
    const defaults = this.buildStructuredGenerationDefaults(8192);
    const binding = createIllustrationToolBinding(options.findIllustrationCandidates);
    const toolDispatchInstruction = `${options.systemInstruction}\n\n${FORCED_ILLUSTRATION_LOOKUP_DIRECTIVE}`;

    const parseJsonRecord = (rawText: string): Record<string, unknown> | undefined => {
      const trimmed = rawText.trim();
      if (!trimmed) {
        return undefined;
      }
      return parsePersonaJsonObject(trimmed) ?? undefined;
    };

    try {
      const parsed = await runToolDialogueLoop({
        initialTurns: [],
        userInput: options.prompt,
        toolRegistry: binding.toolRegistry,
        maxToolRounds: options.findIllustrationCandidates ? 1 : 0,
        client: {
          generateStep: async (ctx) => {
            const genAiTools = toGeminiTools(ctx.declarations);
            const isToolDispatchPhase = genAiTools.length > 0;
            const config = isToolDispatchPhase
              ? {
                  systemInstruction: toolDispatchInstruction,
                  maxOutputTokens: TOOL_DISPATCH_MAX_OUTPUT_TOKENS,
                  tools: genAiTools,
                  toolConfig: {
                    functionCallingConfig: {
                      mode: FunctionCallingConfigMode.ANY,
                      allowedFunctionNames: [FIND_ILLUSTRATION_TOOL_NAME],
                    },
                  },
                  safetySettings: [],
                  thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                }
              : {
                  systemInstruction: options.systemInstruction,
                  maxOutputTokens: defaults.maxOutputTokens,
                  responseMimeType: 'application/json',
                  responseSchema: toGeminiObjectSchema(
                    options.buildResponseSchema(binding.getExposedKeys()),
                  ),
                  safetySettings: [],
                  temperature: defaults.temperature,
                  topP: defaults.topP,
                  thinkingConfig: defaults.thinkingConfig,
                };

            const response = await aiClient.models.generateContent({
              model: options.model ?? this.config.model,
              contents: toGeminiContents(ctx),
              config,
            });
            if (!isToolDispatchPhase) {
              throwIfMaxTokensTruncated(response, options.targetLabel, ctx.rounds.length > 0);
            }
            return mapGeminiDialogueStepResult(response);
          },
        },
        tryAcceptStepOutput: () => undefined,
        parseOutput: (rawText) => {
          if (!rawText.trim()) {
            throw new Error(`Gemini API returned empty response for ${options.targetLabel}`);
          }
          const result = parseJsonRecord(rawText);
          if (!result) {
            throw new Error(`Gemini API returned malformed response schema for ${options.targetLabel}`);
          }
          return result;
        },
      });
      return {
        parsed,
        hasCandidates: binding.getExposedKeys().length > 0,
        resolveSelectedIllustration: (rawKey) => binding.resolveSelectedIllustration(rawKey),
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes(MAX_TOKENS_ERROR_MARKER)) {
        throw error;
      }
      if (error instanceof EmptyDialogueResponseError) {
        throw new Error(`Gemini API returned empty response for ${options.targetLabel}`, {
          cause: error,
        });
      }
      if (
        error instanceof Error &&
        (error.message.includes(`empty response for ${options.targetLabel}`) ||
          error.message.includes(`malformed response schema for ${options.targetLabel}`))
      ) {
        throw error;
      }
      return rethrowUpstreamApiError(error, options.operationErrorLabel);
    }
  }

  /**
   * Generates a structured news post (`selectedTitle`, `thought`, `reply`, optional ReAct
   * `find_illustration` asset) constrained to candidate headlines via enum.
   *
   * @throws Error When client is uninitialized, candidateHeadlines is empty, model selects unknown title, or schema/API fails.
   */
  async generateStructuredNewsPost(
    systemInstruction: string,
    prompt: string,
    candidateHeadlines: string[],
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredNewsPostResponse> {
    if (!candidateHeadlines || candidateHeadlines.length === 0) {
      throw new Error('Candidate headlines cannot be empty for structured news post generation');
    }

    const { parsed, hasCandidates, resolveSelectedIllustration } =
      await this.executeStructuredJsonWithIllustrationTool({
        systemInstruction,
        prompt,
        buildResponseSchema: (candidateKeys) =>
          createStructuredNewsPostSchema(candidateHeadlines, candidateKeys),
        operationErrorLabel: 'Error generating structured news post',
        targetLabel: 'structured news post',
        model: this.config.newsPostModel ?? this.config.model,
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
  async generateStructuredPollPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPollPostResponse> {
    const parsed = await this.executeStructuredJsonGeneration({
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
  async generateStructuredSupportPost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredSupportPostResponse> {
    const parsed = await this.executeStructuredJsonGeneration({
      systemInstruction,
      prompt,
      responseSchema: STRUCTURED_SUPPORT_POST_SCHEMA,
      operationErrorLabel: 'Failed to generate structured support post via Gemini',
      targetLabel: 'structured support post',
      errorContext: { promptLength: prompt.length },
    });

    if (
      typeof parsed['thought'] !== 'string' ||
      typeof parsed['replyBody'] !== 'string'
    ) {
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
   * Generates a structured timeline post (`thought` + `reply`) without ReAct `find_illustration`
   * (used by campaign slots and poll result commentary).
   *
   * @throws Error When client is uninitialized, reply is empty, or schema/API fails.
   */
  async generateStructuredTimelinePost(
    systemInstruction: string,
    prompt: string,
  ): Promise<StructuredPersonaResponse> {
    const parsed = await this.executeStructuredJsonGeneration({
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
   * Generates a structured timeline post (`thought`, `reply`, optional ReAct `find_illustration` asset)
   * so proactive posts (`soliloquy`, `anniversary`) ground illustration selection before drafting text.
   *
   * @throws Error When client is uninitialized, reply/selectedIllustrationKey are malformed, or upstream API fails.
   */
  async generateStructuredTimelinePostWithIllustration(
    systemInstruction: string,
    prompt: string,
    findIllustrationCandidates?: BotIllustrationLookup,
  ): Promise<StructuredTimelinePostWithIllustrationResponse> {
    const { parsed, hasCandidates, resolveSelectedIllustration } =
      await this.executeStructuredJsonWithIllustrationTool({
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
   * Summarizes the latest timeline events and integrates them with a previous summary context.
   *
   * @throws Error When client is uninitialized, prompt is empty, summary is blank, or upstream API fails.
   */
  async generateTimelineSummary(
    prompt: string | string[],
    systemInstruction: string = DEFAULT_SELF_REFLECTION_SYSTEM_INSTRUCTION,
  ): Promise<string> {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }
    const contentStr = Array.isArray(prompt) ? prompt.join('\n') : prompt;
    if (!contentStr || contentStr.trim().length === 0) {
      throw new Error('[GeminiService] Prompt for timeline summary cannot be empty.');
    }

    try {
      const response = await this.ai.models.generateContent({
        model: this.config.backgroundModel,
        contents: contentStr,
        config: {
          systemInstruction,
          maxOutputTokens: 400,
        },
      });
      const summary = response.text?.trim();
      if (!summary) {
        throw new Error('[GeminiService] Gemini returned empty response for timeline summary.');
      }
      return summary;
    } catch (e) {
      return rethrowUpstreamApiError(e, '[GeminiService] Failed to generate timeline summary');
    }
  }

  /**
   * Computes a 768-dimensional vector embedding for the provided text.
   */
  async generateEmbedding(text: string): Promise<number[]> {
    if (!this.ai || !text) return [];
    try {
      const response = await this.ai.models.embedContent({
        model: this.config.embeddingModel,
        contents: text,
        config: {
          outputDimensionality: 768,
        },
      });
      const values = response.embeddings?.[0]?.values;
      return values ?? [];
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Embedding API warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error generating embedding', e);
      }
      return [];
    }
  }

  /**
   * Computes a 768-dimensional multimodal embedding combining an image binary and caption text
   * on `gemini-embedding-2` (aligned with Private Lounge and Dashboard asset pipelines).
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on missing client/inputs or API errors after
   *   logging `WARNING` (4xx/429) or `ERROR` (5xx).
   */
  async generateMultimodalEmbedding(
    text: string,
    imageBuffer: Buffer,
    mimeType: string,
  ): Promise<number[]> {
    const trimmedText = text.trim();
    const trimmedMime = mimeType.trim();
    if (!this.ai || !trimmedText || imageBuffer.length === 0 || !trimmedMime) {
      return [];
    }
    try {
      const response = await this.ai.models.embedContent({
        model: this.config.embeddingModel,
        contents: [
          {
            inlineData: {
              data: imageBuffer.toString('base64'),
              mimeType: trimmedMime,
            },
          },
          { text: trimmedText },
        ],
        config: {
          outputDimensionality: IMAGE_EMBEDDING_DIMENSION,
        },
      });
      const values = response.embeddings?.[0]?.values;
      const receivedLength = Array.isArray(values) ? values.length : 0;
      if (!isValidImageEmbeddingVector(values)) {
        logger.warn('Multimodal embedding returned invalid or empty vector', {
          expectedDimension: IMAGE_EMBEDDING_DIMENSION,
          receivedLength,
        });
        return [];
      }
      return values;
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        const safeMessage = upstream.message.replace(/[\r\n]+/g, ' ');
        logger.warn(`Multimodal embedding API warning (${upstream.statusCode}): ${safeMessage}`);
      } else {
        logger.error('Error generating multimodal embedding', e);
      }
      return [];
    }
  }

  /**
   * Analyzes an image buffer and generates a detailed descriptive caption in Japanese
   * (used for asset ingestion and Tier 3 parent timeline post lazy caption backfill).
   *
   * @remarks Fault-Isolation Contract: Returns `''` on missing client or API errors after logging
   *   appropriate severity (`WARN` for 4xx/429, `ERROR` for 5xx) so ingestion/backfill degrades gracefully.
   */
  async analyzeImageCaption(
    imageBuffer: Buffer,
    mimeType: string,
    prompt = 'この画像に写っている対象物・人物・背景・状況を客観的かつ詳細に日本語で説明してください。',
  ): Promise<string> {
    if (!this.ai) return '';
    try {
      const response = await this.ai.models.generateContent({
        model: this.config.visionModel,
        contents: [
          {
            inlineData: {
              data: imageBuffer.toString('base64'),
              mimeType,
            },
          },
          prompt,
        ],
        config: {
          maxOutputTokens: 500,
        },
      });
      const text = response.text?.trim();
      return text ?? '';
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Image caption analysis upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error analyzing image caption', e);
      }
      return '';
    }
  }

  /**
   * Executes Google Search Grounding for an arbitrary query.
   *
   * @remarks Fault-Isolation Contract: Live search is best-effort enrichment (upstream 429/5xx are
   *   intentionally isolated into an English tool error message so primary dialogue replies never fail
   *   solely because Google Search Grounding is rate-limited or temporarily unavailable).
   */
  private async executeWebSearch(query: string): Promise<string> {
    if (!this.ai) {
      return 'Web search client is not initialized.';
    }

    const trimmed = query.trim();
    if (!trimmed) {
      return 'Search query is empty.';
    }

    const searchModel = this.config.searchModel;
    try {
      const res = await this.ai.models.generateContent({
        model: searchModel,
        contents: [{ role: 'user', parts: [{ text: trimmed }] }],
        config: {
          tools: [{ googleSearch: {} }],
          safetySettings: [],
        },
      });
      const text = res.text?.trim();
      return text && text.length > 0 ? text : 'No matching web search results found.';
    } catch (err) {
      const rawError = err instanceof Error ? err.message : String(err);
      logger.warn('[executeWebSearch] Failed to search for query', {
        query: stripCrlf(trimmed),
        error: stripCrlf(rawError),
      });
      return 'Unable to fetch live search results due to a temporary search error.';
    }
  }

  /**
   * Generates a structured conversational reply (`detectedLanguage`, `thought`, `reply`,
   * plus optional ReAct `find_illustration` asset and `imageSummary`) with `search_web` tool
   * calling and inline multimodal image understanding.
   *
   * @throws Error When the client is uninitialized, response is empty/malformed, or upstream API fails.
   */
  async generateStructuredReply(
    options: GenerateStructuredReplyOptions,
  ): Promise<StructuredBotReplyResponse> {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }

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

    const aiClient = this.ai;
    const defaults = this.buildStructuredGenerationDefaults(8192);
    const toolDispatchInstruction = `${systemInstruction}\n\n${TOOL_DISPATCH_PHASE_DIRECTIVE}`;

    const initialTurns: DialogueTurn[] = formatHistoryWithInnerThought(
      history,
      this.config.appTimezone,
      promptLang,
    ).map((turn) => ({
      role: turn.role === 'model' ? 'assistant' : 'user',
      text: turn.text,
    }));

    const baseRegistry = new PersonaToolRegistry().register(
      createSearchWebTool({ search: (q) => this.executeWebSearch(q) }),
    );
    const illustrationBinding = createIllustrationToolBinding(
      findIllustrationCandidates,
      baseRegistry,
    );

    const dialogueClient: ILLMToolDialogueClient = {
      generateStep: async (ctx) => {
        const genAiTools = toGeminiTools(ctx.declarations);
        const isToolDispatchPhase = genAiTools.length > 0;
        const config = isToolDispatchPhase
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
          model: this.config.model,
          contents: toGeminiContents(ctx, attachedImages),
          config,
        });

        if (!isToolDispatchPhase) {
          throwIfMaxTokensTruncated(response, 'structured reply', ctx.rounds.length > 0);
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
