import {
  BlockedReason,
  FinishReason,
  GoogleGenAI,
  PartMediaResolutionLevel,
  ThinkingLevel,
  createPartFromBase64,
  type Content,
  type Part,
  type Schema,
  type Tool,
  Type,
} from '@google/genai';
import {
  sanitizeUntrustedPromptText,
  type IDreamingSynthesizer,
} from '@rebecca/memory';
import {
  createStructuredPersonaSchema,
  parsePersonaJsonObject,
  type StructuredPersonaObjectSchema,
  type StructuredPersonaSchemaField,
} from '@rebecca/persona';
import {
  createFindIllustrationTool,
  createLookupLoungeHelpTool,
  createSearchWebTool,
  type DialogueTurn,
  type FindIllustrationCandidate,
  type JsonSchemaPrimitiveType,
  MAX_FIND_ILLUSTRATION_CANDIDATES,
  PersonaToolRegistry,
  runToolDialogueLoop,
  type ToolDeclaration,
  type ToolDialogueStepContext,
  type ToolDialogueStepResult,
} from '@rebecca/tools';
import {
  type ConversationLogEntry,
  type LoungeEmotionState,
  type LoungeSafetySignal,
  type LoungeTokenUsage,
  type UserCoreProfile,
} from '@rebecca/types';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';
import {
  buildLoungeToolDispatchInstruction,
  buildToolDispatchTurns,
  computeIllustrationPacingState,
} from '../domain/loungeIllustrationPacing.helpers';
import {
  buildLoungeEmotionSchemaDescription,
  buildLoungeImageSummarySchemaDescription,
  buildLoungeReplySchemaDescriptions,
  buildLoungeSafetySignalSchemaDescription,
  buildLoungeSelectedIllustrationKeySchemaDescription,
  buildLoungeSynthesisReminder,
  type LoungeIllustrationLookupOutcome,
} from '../domain/loungeLanguagePolicy.constants';
import {
  FAQ_EMBEDDING_DIMENSIONS,
  FAQ_EMBEDDING_MODEL,
  l2NormalizeVector,
  rankLoungeHelpEntriesByVector,
} from '../domain/loungeHelpCatalog';
import { composeLoungeDialoguePrompt } from '../domain/loungePrompt.composer';
import { stripLeakedInternalReplyMetadata } from '../domain/loungeReplySanitizer.helpers';
import { LoungeUpstreamUnavailableError } from '../../../utils/errors';
import type {
  ILoungeChatPipelinePort,
  ILoungeEmbeddingPort,
  LoungeChatPipelineInput,
  LoungeChatPipelineOutput,
  LoungeThinkingLevel,
  MatchedBotImageAsset,
} from '../ports/loungeAi.port';
import { executeWithGeminiRetry } from './geminiRetry.helpers';

const EMBEDDING_DIMENSIONS = 768;
const EMOTION_VALUES: readonly LoungeEmotionState[] = [
  'NEUTRAL',
  'HAPPY',
  'TEASING',
  'SHY',
  'EXCITED',
  'THOUGHTFUL',
  'SURPRISED',
];
const SAFETY_SIGNAL_VALUES: readonly LoungeSafetySignal[] = ['NONE', 'SOFT', 'CRISIS'];

const JSON_SCHEMA_TO_GEMINI_TYPE: Readonly<Record<JsonSchemaPrimitiveType, Type>> = {
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
  object: Type.OBJECT,
};

function toGeminiSchemaField(field: StructuredPersonaSchemaField): Schema {
  const properties: Record<string, Schema> = {};
  if (field.properties) {
    for (const [key, prop] of Object.entries(field.properties)) {
      properties[key] = toGeminiSchemaField(prop);
    }
  }
  return {
    type: JSON_SCHEMA_TO_GEMINI_TYPE[field.type],
    ...(field.description ? { description: field.description } : {}),
    ...(field.enum ? { enum: [...field.enum] } : {}),
    ...(field.items ? { items: toGeminiSchemaField(field.items) } : {}),
    ...(field.minItems !== undefined ? { minItems: String(field.minItems) } : {}),
    ...(field.maxItems !== undefined ? { maxItems: String(field.maxItems) } : {}),
    ...(field.properties ? { properties } : {}),
    ...(field.required ? { required: [...field.required] } : {}),
    ...(field.propertyOrdering && field.propertyOrdering.length > 0
      ? { propertyOrdering: [...field.propertyOrdering] }
      : {}),
  };
}

function toGeminiObjectSchema(schemaDef: StructuredPersonaObjectSchema): Schema {
  const properties: Record<string, Schema> = {};
  for (const [key, prop] of Object.entries(schemaDef.properties)) {
    properties[key] = toGeminiSchemaField(prop);
  }
  return {
    type: Type.OBJECT,
    properties,
    required: [...schemaDef.required],
    ...(schemaDef.propertyOrdering && schemaDef.propertyOrdering.length > 0
      ? { propertyOrdering: [...schemaDef.propertyOrdering] }
      : {}),
  };
}

const THINKING_LEVEL_MAP: Readonly<Record<LoungeThinkingLevel, ThinkingLevel>> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

function throwIfMaxTokensTruncated(
  response: {
    candidates?: Array<{ finishReason?: FinishReason }>;
    usageMetadata?: { thoughtsTokenCount?: number; candidatesTokenCount?: number };
  },
  operation: string,
  afterToolExecution = false,
): void {
  const finishReason = response.candidates?.[0]?.finishReason;
  if (finishReason === FinishReason.MAX_TOKENS) {
    loungeLogger.warn('Gemini Lounge output truncated by MAX_TOKENS', {
      operation,
      afterToolExecution,
      thoughtsTokenCount: response.usageMetadata?.thoughtsTokenCount,
      candidatesTokenCount: response.usageMetadata?.candidatesTokenCount,
    });
    throw new Error(
      afterToolExecution
        ? `Gemini Lounge truncated ${operation} output after tool execution (finishReason=MAX_TOKENS).`
        : `Gemini Lounge truncated ${operation} output (finishReason=MAX_TOKENS).`,
    );
  }
}

const DREAMING_MAX_OUTPUT_TOKENS = 2048;

type DreamingAttemptStage = 'full' | 'without_thought' | 'model_content_only';

const DREAMING_STANDARD_FOOTER =
  'Output a single valid JSON object matching the consolidated user profile.';
const DREAMING_MODEL_ONLY_FOOTER =
  'Direct user utterances were omitted due to content filtering. Preserve previous_core_profile and infer only safe, clearly evidenced user context from assistant replies without attributing assistant persona traits to the user. Output a single valid JSON object matching the consolidated user profile.';

const DREAMING_POLICY_BLOCK_REASONS: ReadonlySet<BlockedReason> = new Set([
  BlockedReason.SAFETY,
  BlockedReason.PROHIBITED_CONTENT,
  BlockedReason.BLOCKLIST,
  BlockedReason.MODEL_ARMOR,
  BlockedReason.JAILBREAK,
]);

const DREAMING_POLICY_BLOCK_FINISH_REASONS: ReadonlySet<FinishReason> = new Set([
  FinishReason.SAFETY,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.BLOCKLIST,
  FinishReason.SPII,
  FinishReason.MODEL_ARMOR,
]);

function isDreamingPolicyBlock(
  promptBlockReason: BlockedReason | undefined,
  finishReason: FinishReason | undefined,
): boolean {
  if (promptBlockReason !== undefined && DREAMING_POLICY_BLOCK_REASONS.has(promptBlockReason)) {
    return true;
  }
  return finishReason !== undefined && DREAMING_POLICY_BLOCK_FINISH_REASONS.has(finishReason);
}

const DREAMING_PROFILE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    attributes: { type: Type.ARRAY, items: { type: Type.STRING } },
    preferences: { type: Type.ARRAY, items: { type: Type.STRING } },
    concerns: { type: Type.ARRAY, items: { type: Type.STRING } },
    important_memories: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['attributes', 'preferences', 'concerns', 'important_memories'],
};

const REQUIRED_CORE_PROFILE_ARRAY_KEYS = [
  'attributes',
  'preferences',
  'concerns',
  'important_memories',
] as const;

/**
 * Validates and normalizes Dreaming output JSON into structured `UserCoreProfile` arrays.
 * Rejects non-objects or malformed fields instead of blindly casting LLM outputs.
 *
 * @throws Error When output is non-object or any required key is not a string array.
 */
export function parseAndNormalizeCoreProfile(raw: unknown): UserCoreProfile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Dreaming profile output must be a JSON object');
  }
  const candidate = raw as Record<string, unknown>;
  const normalized: Record<string, string[]> = {};
  for (const key of REQUIRED_CORE_PROFILE_ARRAY_KEYS) {
    const val = candidate[key];
    if (!Array.isArray(val) || val.some((entry) => typeof entry !== 'string')) {
      throw new Error(`Dreaming profile field "${key}" must be an array of strings`);
    }
    normalized[key] = val.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  }
  return normalized;
}

function extractTokenUsage(
  usage?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
    readonly totalTokenCount?: number;
  } | null,
): LoungeTokenUsage {
  const promptTokens = typeof usage?.promptTokenCount === 'number' ? usage.promptTokenCount : 0;
  const candidatesTokens =
    typeof usage?.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : 0;
  const totalTokens =
    typeof usage?.totalTokenCount === 'number'
      ? usage.totalTokenCount
      : promptTokens + candidatesTokens;
  return { promptTokens, candidatesTokens, totalTokens };
}

function toGeminiTools(declarations: ReadonlyArray<ToolDeclaration>): Tool[] {
  if (declarations.length === 0) {
    return [];
  }
  return [
    {
      functionDeclarations: declarations.map((decl) => {
        const properties: Record<string, Schema> = {};
        for (const [key, prop] of Object.entries(decl.parameters.properties)) {
          properties[key] = {
            type: JSON_SCHEMA_TO_GEMINI_TYPE[prop.type],
            description: prop.description,
            ...(prop.enum ? { enum: [...prop.enum] } : {}),
          };
        }
        return {
          name: decl.name,
          description: decl.description,
          parameters: {
            type: Type.OBJECT,
            properties,
            required: [...decl.parameters.required],
          },
        };
      }),
    },
  ];
}

function isGeminiContent(value: unknown): value is Content {
  return typeof value === 'object' && value !== null && 'parts' in value;
}

/**
 * Normalizes Gemini `contents` to guarantee a valid alternating conversation turn structure:
 * drops leading `model` turns and merges consecutive identical roles by concatenating `parts`.
 */
export function normalizeGeminiContents(contents: ReadonlyArray<Content>): Content[] {
  let startIdx = 0;
  while (startIdx < contents.length && contents[startIdx].role === 'model') {
    startIdx += 1;
  }
  const normalized: Content[] = [];
  for (let i = startIdx; i < contents.length; i += 1) {
    const turn = contents[i];
    const turnParts = turn.parts ?? [];
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === turn.role) {
      normalized[normalized.length - 1] = {
        role: prev.role,
        parts: [...(prev.parts ?? []), ...turnParts],
      };
    } else {
      normalized.push({
        role: turn.role,
        parts: [...turnParts],
      });
    }
  }
  return normalized;
}

function toGeminiContents(
  ctx: ToolDialogueStepContext,
  attachedImage?: { readonly base64: string; readonly mimeType: 'image/webp' },
): Content[] {
  const contents: Content[] = ctx.initialTurns.map((turn) => ({
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: turn.text }],
  }));
  const currentTurnText =
    ctx.userInput.trim().length > 0
      ? ctx.userInput
      : '(User shared an image without accompanying text. React naturally to the image.)';
  const currentTurnParts: Part[] = [{ text: currentTurnText }];
  if (attachedImage) {
    // Only the current turn sends image bytes (`MEDIA_RESOLUTION_MEDIUM` = 560 tokens).
    currentTurnParts.push(
      createPartFromBase64(
        attachedImage.base64,
        attachedImage.mimeType,
        PartMediaResolutionLevel.MEDIA_RESOLUTION_MEDIUM,
      ),
    );
  }
  contents.push({ role: 'user', parts: currentTurnParts });
  for (const round of ctx.rounds) {
    if (isGeminiContent(round.opaqueProviderTurn)) {
      contents.push(round.opaqueProviderTurn);
    }
    contents.push({
      role: 'user',
      parts: round.outcomes.map((outcome) => ({
        functionResponse: {
          name: outcome.name,
          response: outcome.result,
        },
      })),
    });
  }
  return normalizeGeminiContents(contents);
}

function mapGeminiStepResult(response: {
  text?: string;
  candidates?: Array<{ content?: Content }>;
  functionCalls?: Array<{ name?: string; args?: Record<string, unknown> }>;
}): ToolDialogueStepResult {
  const rawContent = response.candidates?.[0]?.content;
  const toolCalls = (response.functionCalls ?? [])
    .filter(
      (call): call is { name: string; args?: Record<string, unknown> } =>
        typeof call.name === 'string' && call.name.length > 0,
    )
    .map((call) => ({
      name: call.name,
      ...(call.args ? { args: call.args } : {}),
    }));
  return {
    text: toolCalls.length === 0 ? response.text : undefined,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(rawContent ? { opaqueProviderTurn: rawContent } : {}),
  };
}

const TOOL_DISPATCH_MAX_OUTPUT_TOKENS = 384;

interface ParsedStructuredReplyPayload {
  readonly thought: string;
  readonly replyText: string;
  readonly emotion: LoungeEmotionState;
  readonly safetySignal: LoungeSafetySignal;
  readonly safetySignalFallback: boolean;
  readonly selectedIllustrationKey?: string;
  readonly imageSummary?: string;
}

function parseStructuredReplyPayload(
  rawText: string,
  options: { readonly requireIllustrationKey: boolean; readonly requireImageSummary: boolean },
): ParsedStructuredReplyPayload | undefined {
  const parsed = parsePersonaJsonObject(rawText);
  if (parsed === null) {
    return undefined;
  }

  const rawThought = parsed['thought'];
  if (typeof rawThought !== 'string') {
    return undefined;
  }
  const thought = rawThought.trim();

  const rawReply = parsed['reply'];
  if (typeof rawReply !== 'string') {
    return undefined;
  }
  const trimmedReply = rawReply.trim();
  if (trimmedReply.length === 0) {
    return undefined;
  }
  if (/^\s*\{[\s\S]*?"thought"\s*:/.test(trimmedReply)) {
    return undefined;
  }
  const sanitizedReply = stripLeakedInternalReplyMetadata(trimmedReply);
  if (sanitizedReply.stripped) {
    loungeLogger.warn('Stripped leaked internal metadata marker from Gemini Lounge reply', {
      event: 'reply_metadata_stripped',
      becameEmpty: sanitizedReply.text.length === 0,
    });
  }
  const replyText = sanitizedReply.text;
  if (replyText.length === 0) {
    return undefined;
  }

  const rawEmotion = parsed['emotion'];
  if (typeof rawEmotion !== 'string') {
    return undefined;
  }
  const normalizedEmotion = rawEmotion.trim().toUpperCase();
  const emotion = EMOTION_VALUES.find((v) => v === normalizedEmotion);
  if (emotion === undefined) {
    return undefined;
  }

  // Per safety specification, fall back explicitly to 'NONE' when safetySignal is missing or unrecognized.
  const rawSafetySignal = parsed['safetySignal'];
  let safetySignal: LoungeSafetySignal = 'NONE';
  let safetySignalFallback = true;
  if (typeof rawSafetySignal === 'string') {
    const normalizedSafety = rawSafetySignal.trim().toUpperCase();
    const matchedSafety = SAFETY_SIGNAL_VALUES.find((v) => v === normalizedSafety);
    if (matchedSafety !== undefined) {
      safetySignal = matchedSafety;
      safetySignalFallback = false;
    }
  }

  let selectedIllustrationKey: string | undefined;
  if (options.requireIllustrationKey) {
    const rawSelectedKey = parsed['selectedIllustrationKey'];
    if (typeof rawSelectedKey !== 'string') {
      return undefined;
    }
    selectedIllustrationKey = rawSelectedKey.trim();
  }

  if (options.requireImageSummary) {
    const rawSummary = parsed['imageSummary'];
    if (typeof rawSummary !== 'string') {
      return undefined;
    }
    const normalizedSummary = rawSummary.replace(/\s+/g, ' ').trim();
    if (normalizedSummary.length === 0) {
      return undefined;
    }
    const imageSummary = normalizedSummary.slice(0, 260).trim();
    return {
      thought,
      replyText,
      emotion,
      safetySignal,
      safetySignalFallback,
      ...(selectedIllustrationKey !== undefined ? { selectedIllustrationKey } : {}),
      imageSummary,
    };
  }

  return {
    thought,
    replyText,
    emotion,
    safetySignal,
    safetySignalFallback,
    ...(selectedIllustrationKey !== undefined ? { selectedIllustrationKey } : {}),
  };
}

/**
 * Gemini 3.5 Flash-Lite (`MEDIUM` thinking by default, structured reply + emotion + `safetySignal` +
 * ReAct `find_illustration` opaque-key selection + `lookup_lounge_help` semantic FAQ/guidelines)
 * + Gemini 3.1 Flash-Lite (`search_web` grounding & Nightly Dreaming synthesis capped at 2048 tokens)
 * + `gemini-embedding-2` (768-dim memory/image search) + `gemini-embedding-001` (768-dim L2-normalized
 * FAQ/guidelines search) adapter with bounded 503 exponential backoff retry and `MAX_TOKENS` fail-fast
 * guards backed strictly by `@rebecca/persona`, `@rebecca/prompt`, `@rebecca/memory`, and `@rebecca/tools`.
 */
export class GeminiLoungeAiAdapter
  implements ILoungeEmbeddingPort, ILoungeChatPipelinePort, IDreamingSynthesizer
{
  private readonly ai: GoogleGenAI;
  private readonly faqEmbeddingModel: string;

  constructor(
    private readonly options: {
      readonly apiKey: string;
      readonly chatModel: string;
      readonly searchModel: string;
      readonly dreamingModel: string;
      readonly embeddingModel: string;
      readonly faqEmbeddingModel?: string;
      readonly maxOutputTokens: number;
      readonly activePersonaId: string;
      readonly thinkingLevel?: LoungeThinkingLevel;
      readonly maxRetries?: number;
      readonly baseDelayMs?: number;
      readonly maxDelayMs?: number;
      readonly random?: () => number;
      readonly sleep?: (ms: number) => Promise<void>;
    },
    client?: GoogleGenAI,
  ) {
    // `@google/genai` v3 defaults to `v1`; pin `v1beta` to preserve v2 `generateContent` parity.
    this.ai = client ?? new GoogleGenAI({ apiKey: options.apiKey, apiVersion: 'v1beta' });
    this.faqEmbeddingModel = options.faqEmbeddingModel ?? FAQ_EMBEDDING_MODEL;
  }

  /**
   * Computes a manually L2-normalized 768-dim query embedding via `gemini-embedding-001`
   * strictly for Private Lounge FAQ / guidelines semantic retrieval.
   * Zero keyword fallback: fails fast with `LoungeUpstreamUnavailableError` (HTTP `503`)
   * on exhausted retries, rate limits, empty vectors, wrong dimensions, or zero-norm vectors.
   *
   * @throws LoungeUpstreamUnavailableError When embedding fails or returns an invalid vector.
   */
  public async embedFaqQuery(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error('Help lookup query must not be empty');
    }
    const response = await executeWithGeminiRetry({
      operation: 'embedFaqQuery',
      run: () =>
        this.ai.models.embedContent({
          model: this.faqEmbeddingModel,
          contents: trimmed,
          config: {
            taskType: 'RETRIEVAL_QUERY',
            outputDimensionality: FAQ_EMBEDDING_DIMENSIONS,
          },
        }),
      maxRetries: this.options.maxRetries,
      baseDelayMs: this.options.baseDelayMs,
      maxDelayMs: this.options.maxDelayMs,
      random: this.options.random,
      sleep: this.options.sleep,
    });
    const rawValues = response.embeddings?.[0]?.values;
    if (!rawValues || rawValues.length !== FAQ_EMBEDDING_DIMENSIONS) {
      throw new LoungeUpstreamUnavailableError(
        'Help lookup service is temporarily unavailable; please retry shortly',
        503,
      );
    }
    try {
      return l2NormalizeVector(rawValues);
    } catch (err) {
      throw new LoungeUpstreamUnavailableError(
        'Help lookup service returned an invalid embedding vector; please retry shortly',
        503,
        { cause: err },
      );
    }
  }

  /** Computes 768-dim semantic embedding via `gemini-embedding-2`. */
  public async embedQuery(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) {
      return [];
    }
    const response = await executeWithGeminiRetry({
      operation: 'embedQuery',
      run: () =>
        this.ai.models.embedContent({
          model: this.options.embeddingModel,
          contents: trimmed,
          config: {
            outputDimensionality: EMBEDDING_DIMENSIONS,
          },
        }),
      maxRetries: this.options.maxRetries,
      baseDelayMs: this.options.baseDelayMs,
      maxDelayMs: this.options.maxDelayMs,
      random: this.options.random,
      sleep: this.options.sleep,
    });
    return response.embeddings?.[0]?.values ?? [];
  }

  private async executeWebSearchWithMeta(query: string): Promise<{
    readonly text: string;
    readonly succeeded: boolean;
    readonly tokenUsage: LoungeTokenUsage;
  }> {
    const trimmed = query.trim();
    if (!trimmed) {
      return {
        text: 'No search query specified.',
        succeeded: false,
        tokenUsage: { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      };
    }
    try {
      const response = await executeWithGeminiRetry({
        operation: 'search_web',
        run: () =>
          this.ai.models.generateContent({
            model: this.options.searchModel,
            contents: [{ role: 'user', parts: [{ text: trimmed }] }],
            config: {
              tools: [{ googleSearch: {} }],
              safetySettings: [],
            },
          }),
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.baseDelayMs,
        maxDelayMs: this.options.maxDelayMs,
        random: this.options.random,
        sleep: this.options.sleep,
      });
      let text = '';
      if (typeof response.text === 'string') {
        text = response.text.trim();
      }
      let resolvedText = 'No matching web search results found.';
      if (text.length > 0) {
        resolvedText = text;
      }
      return {
        text: resolvedText,
        succeeded: true,
        tokenUsage: extractTokenUsage(response.usageMetadata),
      };
    } catch (err) {
      let reason = String(err);
      if (err instanceof Error) {
        reason = err.message;
      }
      loungeLogger.warn('Lounge search_web grounding failed cleanly', {
        reason: toSingleLineLog(reason),
      });
      return {
        text: 'Unable to fetch live search results due to a temporary search error.',
        succeeded: false,
        tokenUsage: { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      };
    }
  }

  /** Executes Google Search grounding (`gemini-3.1-flash-lite` by default) for `search_web` tool calls. */
  public async executeWebSearch(query: string): Promise<string> {
    const outcome = await this.executeWebSearchWithMeta(query);
    return outcome.text;
  }

  /**
   * Composes multi-layer persona prompt via `composeLoungeDialoguePrompt` and runs
   * Two-Phase ReAct via `runToolDialogueLoop`:
   * - Phase 1 (Compact Tool Dispatch): Single parallel round (`maxToolRounds <= 1`), `MINIMAL`
   *   thinking, `maxOutputTokens: 256`, no `responseSchema`, compact directive + trimmed history
   *   enforcing selective spontaneous illustration pacing, cooldowns, and user-photo spotlighting.
   * - Phase 2 (Full-Context Structured Synthesis): Full persona/memory prompt & thought-aware
   *   history, `MEDIUM` thinking, strict JSON `responseSchema` dynamically constraining
   *   `selectedIllustrationKey` with `enum: ['NONE', ...candidateKeys]` only when Phase 1 exposed
   *   candidates (omitted otherwise to prevent key hallucination).
   *
   * @throws LoungeUpstreamUnavailableError When Gemini returns 429 or exhausts 503 retries.
   * @throws Error When Phase 2 output hits `MAX_TOKENS` or returns empty/malformed JSON.
   */
  public async generateReply(input: LoungeChatPipelineInput): Promise<LoungeChatPipelineOutput> {
    const { systemInstruction, initialTurns } = await composeLoungeDialoguePrompt({
      input,
      activePersonaId: this.options.activePersonaId,
      embedQuery: (txt) => this.embedQuery(txt),
    });

    let usedWebSearch = false;
    let promptTokens = 0;
    let candidatesTokens = 0;
    let totalTokens = 0;
    const candidateMap = new Map<string, MatchedBotImageAsset>();
    let illustrationLookupAttempted = false;

    let activeRegistry = new PersonaToolRegistry();
    if (input.allowWebSearch) {
      activeRegistry = activeRegistry.register(
        createSearchWebTool({
          search: async (query: string) => {
            const outcome = await this.executeWebSearchWithMeta(query);
            if (outcome.succeeded) {
              usedWebSearch = true;
            }
            promptTokens += outcome.tokenUsage.promptTokens;
            candidatesTokens += outcome.tokenUsage.candidatesTokens;
            totalTokens += outcome.tokenUsage.totalTokens;
            return outcome.text;
          },
        }),
      );
    }
    const illustrationLookup = input.findIllustrationCandidates;
    if (illustrationLookup) {
      activeRegistry = activeRegistry.register(
        createFindIllustrationTool(
          async (sceneQuery: string): Promise<ReadonlyArray<FindIllustrationCandidate>> => {
            illustrationLookupAttempted = true;
            const matchedAssets = await illustrationLookup(sceneQuery);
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
    const allowHelpLookup = Boolean(
      input.lookupLoungeHelpEnabled ?? input.helpUserSnapshot !== undefined,
    );
    if (allowHelpLookup) {
      activeRegistry = activeRegistry.register(
        createLookupLoungeHelpTool(
          async (helpInput) => {
            const queryVec = await this.embedFaqQuery(helpInput.query);
            const ranked = rankLoungeHelpEntriesByVector(queryVec, helpInput.category, {
              activePersonaId: this.options.activePersonaId,
              expectedModel: this.faqEmbeddingModel,
            });
            return {
              ...ranked,
              ...(input.helpUserSnapshot ? { userSnapshot: input.helpUserSnapshot } : {}),
            };
          },
          { maxCalls: 1 },
        ),
      );
    }
    const maxToolRounds = activeRegistry.getDeclarations().length > 0 ? 1 : 0;

    const hasAttachedImage = Boolean(input.attachedImage);
    let toolDispatchInstruction = '';
    let toolDispatchTurns: DialogueTurn[] = [];
    if (maxToolRounds > 0) {
      const pacing = computeIllustrationPacingState(
        input.privateMemory.recentRawMessages,
        hasAttachedImage,
      );
      toolDispatchInstruction = buildLoungeToolDispatchInstruction({
        allowWebSearch: Boolean(input.allowWebSearch),
        allowIllustrationLookup: Boolean(illustrationLookup),
        allowHelpLookup,
        pacing,
        userTimezone: input.userTimezone,
      });
      toolDispatchTurns = buildToolDispatchTurns(input.privateMemory.recentRawMessages);
    }
    const schemaDescriptions = buildLoungeReplySchemaDescriptions(input.responseLanguage);
    const maxOutputTokens = hasAttachedImage
      ? Math.max(this.options.maxOutputTokens, 1050)
      : this.options.maxOutputTokens;
    const resolvedThinkingLevel = THINKING_LEVEL_MAP[this.options.thinkingLevel ?? 'MEDIUM'];

    const buildStructuredReplySchema = (candidateKeys: readonly string[]): Schema => {
      const additionalProperties: Record<string, StructuredPersonaSchemaField> = {
        emotion: {
          type: 'string',
          enum: [...EMOTION_VALUES],
          description: buildLoungeEmotionSchemaDescription(),
        },
        safetySignal: {
          type: 'string',
          enum: [...SAFETY_SIGNAL_VALUES],
          description: buildLoungeSafetySignalSchemaDescription(),
        },
      };
      const additionalRequired = ['emotion', 'safetySignal'];
      if (candidateKeys.length > 0) {
        additionalProperties['selectedIllustrationKey'] = {
          type: 'string',
          enum: ['NONE', ...candidateKeys],
          description: buildLoungeSelectedIllustrationKeySchemaDescription(),
        };
        additionalRequired.push('selectedIllustrationKey');
      }
      if (hasAttachedImage) {
        additionalProperties['imageSummary'] = {
          type: 'string',
          description: buildLoungeImageSummarySchemaDescription(input.responseLanguage),
        };
        additionalRequired.push('imageSummary');
      }
      return toGeminiObjectSchema(
        createStructuredPersonaSchema({
          ...schemaDescriptions,
          additionalProperties,
          additionalRequired,
        }),
      );
    };

    const result = await runToolDialogueLoop({
      initialTurns,
      userInput: input.userPrompt,
      toolRegistry: activeRegistry,
      maxToolRounds,
      parallelToolExecution: true,
      client: {
        generateStep: async (ctx) => {
          const genAiTools = toGeminiTools(ctx.declarations);
          const isToolDispatchPhase = genAiTools.length > 0;
          const stepConfig: Record<string, unknown> = isToolDispatchPhase
            ? {
                systemInstruction: toolDispatchInstruction,
                maxOutputTokens: TOOL_DISPATCH_MAX_OUTPUT_TOKENS,
                tools: genAiTools,
                safetySettings: [],
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              }
            : (() => {
                let lookupOutcome: LoungeIllustrationLookupOutcome = 'SKIPPED';
                if (candidateMap.size > 0) {
                  lookupOutcome = 'HAS_CANDIDATES';
                } else if (illustrationLookupAttempted) {
                  lookupOutcome = 'NO_MATCHES';
                }
                return {
                  systemInstruction: `${systemInstruction}\n\n${buildLoungeSynthesisReminder(input.responseLanguage, lookupOutcome, input.safetyState ?? 'NONE')}`,
                  maxOutputTokens,
                  responseMimeType: 'application/json',
                  responseSchema: buildStructuredReplySchema(Array.from(candidateMap.keys())),
                  safetySettings: [],
                  thinkingConfig: { thinkingLevel: resolvedThinkingLevel },
                };
              })();

          const stepContents = isToolDispatchPhase
            ? toGeminiContents(
                { ...ctx, initialTurns: toolDispatchTurns },
                input.allowWebSearch ? input.attachedImage : undefined,
              )
            : toGeminiContents(ctx, input.attachedImage);

          const response = await executeWithGeminiRetry({
            operation: 'generateReply',
            run: () =>
              this.ai.models.generateContent({
                model: this.options.chatModel,
                contents: stepContents,
                config: stepConfig,
              }),
            maxRetries: this.options.maxRetries,
            baseDelayMs: this.options.baseDelayMs,
            maxDelayMs: this.options.maxDelayMs,
            random: this.options.random,
            sleep: this.options.sleep,
          });
          if (!isToolDispatchPhase) {
            throwIfMaxTokensTruncated(response, 'generateReply', ctx.rounds.length > 0);
          }
          const usage = extractTokenUsage(response.usageMetadata);
          promptTokens += usage.promptTokens;
          candidatesTokens += usage.candidatesTokens;
          totalTokens += usage.totalTokens;
          return mapGeminiStepResult(response);
        },
      },
      tryAcceptStepOutput: () => undefined,
      parseOutput: (rawText) => {
        const parsed = parseStructuredReplyPayload(rawText, {
          requireIllustrationKey: candidateMap.size > 0,
          requireImageSummary: hasAttachedImage,
        });
        if (!parsed) {
          throw new Error('Gemini Lounge returned empty or malformed structured reply');
        }
        return parsed;
      },
    });

    let matchedIllustration: MatchedBotImageAsset | undefined;
    const rawSelectedKey = result.selectedIllustrationKey ?? '';
    if (rawSelectedKey.length > 0 && rawSelectedKey !== 'NONE') {
      const resolved = candidateMap.get(rawSelectedKey);
      if (resolved) {
        matchedIllustration = resolved;
      } else {
        loungeLogger.warn('Ignoring unrecognized selectedIllustrationKey from model output', {
          selectedIllustrationKey: toSingleLineLog(rawSelectedKey),
        });
      }
    }

    const tokenUsage: LoungeTokenUsage = {
      promptTokens,
      candidatesTokens,
      totalTokens,
    };

    if (result.safetySignalFallback) {
      loungeLogger.warn(
        'Gemini Lounge structured reply omitted or returned unrecognized safetySignal; defaulting to NONE',
        { event: 'safety_signal_fallback' },
      );
    }

    const output: LoungeChatPipelineOutput = {
      thought: result.thought,
      replyText: result.replyText,
      emotion: result.emotion,
      safetySignal: result.safetySignal,
      ...(matchedIllustration !== undefined ? { matchedIllustration } : {}),
      ...(result.imageSummary !== undefined ? { imageSummary: result.imageSummary } : {}),
      tokenUsage,
      usedWebSearch,
    };
    return output;
  }

  /**
   * Synthesizes consolidated long-term `UserCoreProfile` during Nightly Batch Dreaming
   * with delimited inputs and strict schema validation.
   *
   * On Gemini policy/safety blocks with empty output, escalates through up to 3 deduplicated
   * logical synthesis stages (at most 3 logical attempts per invocation; each attempt remains
   * subject to existing `executeWithGeminiRetry` transient 503 backoff):
   * 1. `full`: user + model content + assistant internal thoughts (`thought`).
   * 2. `without_thought`: user + model content with `thought` omitted (only if thoughts existed).
   * 3. `model_content_only`: non-user replies without `thought` plus a grounding footer (only if
   *    both user and non-user entries existed).
   *
   * Non-policy errors (`MAX_TOKENS`, malformed JSON, `429`, exhausted `503` retries) fail fast.
   *
   * @throws LoungeUpstreamUnavailableError When Gemini returns 429 or exhausts 503 retries.
   * @throws Error When Gemini returns empty/malformed JSON or missing required string arrays.
   */
  public async generateDreaming(
    systemPrompt: string,
    episodicBuffer: ConversationLogEntry[],
    coreProfile: UserCoreProfile,
  ): Promise<UserCoreProfile> {
    const normalizedEntries = episodicBuffer.map((entry) => {
      const sanitizedThought = entry.thought
        ? sanitizeUntrustedPromptText(entry.thought, 300)
        : '';
      return {
        role: entry.role,
        content: sanitizeUntrustedPromptText(entry.content, 500),
        ...(sanitizedThought.length > 0 ? { thought: sanitizedThought } : {}),
        ...(entry.timestamp ? { timestamp: entry.timestamp } : {}),
      };
    });
    const hasThoughtEntries = normalizedEntries.some((entry) => entry.thought !== undefined);
    const hasUserEntries = normalizedEntries.some((entry) => entry.role === 'user');
    const hasNonUserEntries = normalizedEntries.some((entry) => entry.role !== 'user');
    const stages: DreamingAttemptStage[] = ['full'];
    if (hasThoughtEntries) {
      stages.push('without_thought');
    }
    if (hasUserEntries && hasNonUserEntries) {
      stages.push('model_content_only');
    }

    const invokeStage = async (stage: DreamingAttemptStage) => {
      const payloadEntries =
        stage === 'full'
          ? normalizedEntries
          : normalizedEntries
              .filter((entry) => stage !== 'model_content_only' || entry.role !== 'user')
              .map((entry) => ({
                role: entry.role,
                content: entry.content,
                ...(entry.timestamp ? { timestamp: entry.timestamp } : {}),
              }));
      const footer =
        stage === 'model_content_only' ? DREAMING_MODEL_ONLY_FOOTER : DREAMING_STANDARD_FOOTER;
      const prompt = [
        `<previous_core_profile>${JSON.stringify(coreProfile)}</previous_core_profile>`,
        `<new_episodes>${JSON.stringify(payloadEntries)}</new_episodes>`,
        footer,
      ].join('\n\n');
      return executeWithGeminiRetry({
        operation: 'generateDreaming',
        run: () =>
          this.ai.models.generateContent({
            model: this.options.dreamingModel,
            contents: prompt,
            config: {
              systemInstruction: systemPrompt,
              maxOutputTokens: DREAMING_MAX_OUTPUT_TOKENS,
              responseMimeType: 'application/json',
              responseSchema: DREAMING_PROFILE_SCHEMA,
              safetySettings: [],
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          }),
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.baseDelayMs,
        maxDelayMs: this.options.maxDelayMs,
        random: this.options.random,
        sleep: this.options.sleep,
      });
    };

    for (let attemptIdx = 0; attemptIdx < stages.length; attemptIdx += 1) {
      const stage = stages[attemptIdx];
      const response = await invokeStage(stage);
      throwIfMaxTokensTruncated(response, 'generateDreaming');
      const finishReason = response.candidates?.[0]?.finishReason;
      const promptBlockReason = response.promptFeedback?.blockReason;
      const rawText = response.text?.trim();

      if (rawText) {
        const parsed = parsePersonaJsonObject(rawText);
        if (!parsed) {
          loungeLogger.warn('Gemini Dreaming synthesis returned malformed JSON', {
            operation: 'generateDreaming',
            model: this.options.dreamingModel,
            stage,
            attemptsUsed: attemptIdx + 1,
            finishReason,
            promptBlockReason,
            textLength: rawText.length,
          });
          throw new Error('Gemini Dreaming synthesis returned empty or malformed JSON');
        }
        const profile = parseAndNormalizeCoreProfile(parsed);
        if (attemptIdx > 0) {
          loungeLogger.info('Gemini Dreaming synthesis recovered on reduced input stage', {
            operation: 'generateDreaming',
            model: this.options.dreamingModel,
            stage,
            attemptsUsed: attemptIdx + 1,
          });
        }
        return profile;
      }

      const nextStage = stages[attemptIdx + 1];
      if (nextStage !== undefined && isDreamingPolicyBlock(promptBlockReason, finishReason)) {
        loungeLogger.warn(
          'Gemini Dreaming synthesis blocked by policy; retrying with reduced input stage',
          {
            operation: 'generateDreaming',
            model: this.options.dreamingModel,
            stage,
            nextStage,
            finishReason,
            promptBlockReason,
          },
        );
        continue;
      }

      loungeLogger.warn('Gemini Dreaming synthesis returned empty output', {
        operation: 'generateDreaming',
        model: this.options.dreamingModel,
        stage,
        attemptsUsed: attemptIdx + 1,
        finishReason,
        promptBlockReason,
      });
      throw new Error('Gemini Dreaming synthesis returned empty or malformed JSON');
    }

    throw new Error('Gemini Dreaming synthesis returned empty or malformed JSON');
  }
}
