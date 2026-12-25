/**
 * @fileoverview Shared Google GenAI client wrapper, ReAct `find_illustration` tool binding,
 * strict payload validation, and structured generation runners for `bot-backend`.
 */

import {
  FinishReason,
  FunctionCallingConfigMode,
  GoogleGenAI,
  ThinkingLevel,
} from '@google/genai';
import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import {
  parsePersonaJsonObject,
  type StructuredPersonaObjectSchema,
} from '@rebecca/persona';
import {
  isSupportedDialogueLanguage,
  type SupportedDialogueLanguage,
} from '@rebecca/prompt';
import {
  createFindIllustrationTool,
  EmptyDialogueResponseError,
  FIND_ILLUSTRATION_TOOL_NAME,
  type FindIllustrationCandidate,
  MAX_FIND_ILLUSTRATION_CANDIDATES,
  PersonaToolRegistry,
  runToolDialogueLoop,
} from '@rebecca/tools';
import type { BotIllustrationLookup, ImageDocWithId } from '../../types';
import { rethrowUpstreamApiError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import {
  mapGeminiDialogueStepResult,
  toGeminiContents,
  toGeminiObjectSchema,
  toGeminiTools,
} from '../geminiDialogueAdapter';

/** Configuration options required to initialize Gemini domain services. */
export interface GeminiServiceConfig {
  readonly apiKey?: string;
  readonly model: string;
  readonly embeddingModel: string;
  readonly judgeModel?: string;
  readonly visionModel: string;
  readonly searchModel: string;
  readonly backgroundModel: string;
  readonly newsPostModel?: string;
  readonly appTimezone?: string;
  readonly temperature?: number;
  readonly topP?: number;
  readonly thinkingLevel?: ThinkingLevel;
}

/** Input contract for single-pass structured JSON generation via {@link GeminiCoreClient}. */
export interface StructuredJsonExecutionParams {
  readonly systemInstruction: string;
  readonly prompt: string;
  readonly responseSchema: StructuredPersonaObjectSchema;
  readonly operationErrorLabel: string;
  readonly targetLabel: string;
  readonly model?: string;
  readonly maxOutputTokens?: number;
  readonly errorContext?: Record<string, unknown>;
}

/** Input contract for two-phase ReAct generation with forced `find_illustration` lookup. */
export interface IllustrationToolExecutionParams {
  readonly systemInstruction: string;
  readonly prompt: string;
  readonly buildResponseSchema: (candidateKeys: readonly string[]) => StructuredPersonaObjectSchema;
  readonly operationErrorLabel: string;
  readonly targetLabel: string;
  readonly model?: string;
  readonly findIllustrationCandidates?: BotIllustrationLookup;
}

/** Turn-scoped binding mapping opaque tool keys (`cand_1..cand_3`) back to image assets. */
export interface IllustrationToolBinding {
  readonly toolRegistry: PersonaToolRegistry;
  getExposedKeys(): readonly string[];
  resolveSelectedIllustration(rawKey: string): ImageDocWithId | undefined;
}

/** Validated structured payload extracted from a conversational bot reply. */
export interface ParsedBotReplyPayload {
  readonly detectedLanguage: SupportedDialogueLanguage;
  readonly thought: string;
  readonly reply: string;
  readonly selectedIllustrationKey?: string;
  readonly imageSummary?: string;
}

/** Canonical error marker emitted when Gemini truncates output at `MAX_TOKENS`. */
export const MAX_TOKENS_ERROR_MARKER = 'finishReason=MAX_TOKENS';

/** Maximum output tokens allocated for Phase 1 tool dispatch turns. */
export const TOOL_DISPATCH_MAX_OUTPUT_TOKENS = 256;

/** System directive appended during conversational Phase 1 tool dispatch. */
export const TOOL_DISPATCH_PHASE_DIRECTIVE =
  '[Tool Dispatch Phase] Decide whether calling any registered tool (e.g., find_illustration, search_web) improves this turn; you may call multiple tools in parallel if helpful. Do NOT write the final reply or JSON in this step—if no tool is needed, reply ONLY with "NO_TOOL".';

/** System directive appended during proactive post Phase 1 forced illustration lookup. */
const FORCED_ILLUSTRATION_LOOKUP_DIRECTIVE =
  '[Tool Dispatch Phase] Call find_illustration(sceneQuery) now to search candidate illustrations matching your planned post scene. Do NOT write the final post or JSON in this step.';

/** Strips CR/LF characters and trims untrusted text before emitting structured logs. */
export const stripCrlf = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim();

/** Truncates text cleanly by Unicode codepoints rather than UTF-16 code units. */
export const truncateCodepoints = (text: string, maxCodepoints: number): string =>
  Array.from(text).slice(0, maxCodepoints).join('').trim();

/**
 * Throws a contextual error when a Gemini generation candidate finishes with `MAX_TOKENS`.
 *
 * @throws Error When `candidates[0].finishReason === FinishReason.MAX_TOKENS`.
 */
export function throwIfMaxTokensTruncated(
  response: {
    candidates?: Array<{ finishReason?: FinishReason }>;
    usageMetadata?: { thoughtsTokenCount?: number; candidatesTokenCount?: number };
  },
  targetLabel: string,
  afterToolExecution = false,
): void {
  const finishReason = response.candidates?.[0]?.finishReason;
  if (finishReason === FinishReason.MAX_TOKENS) {
    logger.warn('[GeminiCoreClient] Truncated output due to finishReason=MAX_TOKENS', {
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

/**
 * Builds a turn-scoped ReAct `find_illustration` binding exposing up to 3 sanitized captions
 * with opaque keys (`cand_1..cand_3`) and resolving model output strictly from `candidateMap`.
 */
export function createIllustrationToolBinding(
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
        logger.warn('[GeminiCoreClient] Ignoring unrecognized selectedIllustrationKey', {
          selectedIllustrationKey: stripCrlf(trimmedKey),
        });
        return undefined;
      }
      return matched;
    },
  };
}

/** Parses and strictly validates structured bot reply JSON without speculative fallbacks. */
export function parseValidatedBotReplyPayload(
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
 * Shared low-level Google GenAI transport client injected into
 * {@link GeminiDialogueService}, {@link GeminiMemoryService}, and {@link GeminiEmbeddingService}.
 */
export class GeminiCoreClient {
  public readonly ai: GoogleGenAI | null;
  public readonly config: GeminiServiceConfig;

  constructor(config: GeminiServiceConfig, client?: GoogleGenAI) {
    this.config = config;
    if (client) {
      this.ai = client;
    } else if (config.apiKey) {
      // `@google/genai` v3 defaults to `v1`; pin `v1beta` to preserve v2 `generateContent` parity.
      this.ai = new GoogleGenAI({ apiKey: config.apiKey, apiVersion: 'v1beta' });
    } else {
      this.ai = null;
    }
  }

  /**
   * Returns the initialized `GoogleGenAI` client or throws fail-fast.
   *
   * @throws Error When neither an injected client nor `config.apiKey` was provided.
   */
  public requireClient(): GoogleGenAI {
    if (!this.ai) {
      throw new Error('Gemini API client not initialized');
    }
    return this.ai;
  }

  /** Builds shared sampling, thinking, and max-token defaults for structured JSON generation. */
  public buildStructuredGenerationDefaults(maxOutputTokens = 8192): {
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
   * Executes a constrained structured JSON generation request via Gemini and returns
   * the parsed JSON object record, applying unified guardrails and error propagation.
   *
   * @throws Error When client is uninitialized, prompt is blank, response is truncated/empty/malformed, or upstream API fails.
   */
  public async executeStructuredJsonGeneration(
    options: StructuredJsonExecutionParams,
  ): Promise<Record<string, unknown>> {
    const aiClient = this.requireClient();
    if (!options.prompt || !options.prompt.trim()) {
      throw new Error(`Prompt cannot be empty for ${options.targetLabel} generation`);
    }

    const defaults = this.buildStructuredGenerationDefaults(options.maxOutputTokens ?? 8192);
    let response;
    try {
      response = await aiClient.models.generateContent({
        model: options.model ?? this.config.model,
        contents: options.prompt,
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
   * Executes a two-phase ReAct generation request forcing `find_illustration` lookup
   * in Phase 1 (when provided) before synthesizing strict structured JSON in Phase 2.
   *
   * @throws Error When client is uninitialized, prompt is blank, response is truncated/empty/malformed, or upstream API fails.
   */
  public async executeStructuredJsonWithIllustrationTool(
    options: IllustrationToolExecutionParams,
  ): Promise<{
    readonly parsed: Record<string, unknown>;
    readonly hasCandidates: boolean;
    readonly resolveSelectedIllustration: (rawKey: string) => ImageDocWithId | undefined;
  }> {
    const aiClient = this.requireClient();
    if (!options.prompt || !options.prompt.trim()) {
      throw new Error(`Prompt cannot be empty for ${options.targetLabel} generation`);
    }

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
          generateStep: async (stepCtx) => {
            const genAiTools = toGeminiTools(stepCtx.declarations);
            const isToolDispatchPhase = genAiTools.length > 0;
            const requestConfig = isToolDispatchPhase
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
              contents: toGeminiContents(stepCtx),
              config: requestConfig,
            });
            if (!isToolDispatchPhase) {
              throwIfMaxTokensTruncated(response, options.targetLabel, stepCtx.rounds.length > 0);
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
   * Executes Google Search Grounding for an arbitrary query.
   *
   * @remarks Fault-Isolation Contract: Live search is best-effort enrichment (upstream 429/5xx are
   *   isolated into an English tool error message so primary dialogue replies never fail solely
   *   because Google Search Grounding is rate-limited or temporarily unavailable).
   */
  public async executeWebSearch(query: string): Promise<string> {
    if (!this.ai) {
      return 'Web search client is not initialized.';
    }

    const trimmed = query.trim();
    if (!trimmed) {
      return 'Search query is empty.';
    }

    try {
      const res = await this.ai.models.generateContent({
        model: this.config.searchModel,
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
      logger.warn('[GeminiCoreClient] Failed to execute web search', {
        query: stripCrlf(trimmed),
        error: stripCrlf(rawError),
      });
      return 'Unable to fetch live search results due to a temporary search error.';
    }
  }
}
