import type { LoungeHelpUserSnapshot } from '@rebecca/tools';
import type {
  LoungeEmotionState,
  LoungeLanguage,
  LoungePrivateMemorySnapshot,
  LoungePublicXMemorySnapshot,
  LoungeSafetySignal,
  LoungeSession,
  LoungeTokenUsage,
} from '@rebecca/types';

/** Allowed Gemini thinking budget levels for Private Lounge dialogue synthesis. */
export type LoungeThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

/**
 * Hexagonal port for computing dense text embedding vectors used to retrieve both
 * isolated `lounge_rag_memories` and read-only Public X `rag_memories`.
 */
export interface ILoungeEmbeddingPort {
  /**
   * Computes a 768-dimension semantic embedding vector for `text` (returns `[]` when blank).
   *
   * @throws Error When the embedding provider request fails.
   */
  embedQuery(text: string): Promise<number[]>;
}

/**
 * Strictly read-only Hexagonal port for reading Public X Bot memory context.
 * Surfaces the user's Public X profile, recent raw conversation turns, vector memories,
 * and the active persona's Layer 1/2/3 self-post context without any write-back capability.
 */
export interface IPublicXMemoryReadPort {
  /**
   * Reads read-only Public X profile, recent dialogue turns, vector memories formatted in `userTimezone`,
   * and Layer 1/2/3 persona timeline context for `xUserId`, or returns `null` when unavailable.
   */
  readPublicXMemorySnapshot(
    xUserId: string,
    queryEmbedding: readonly number[],
    userTimezone?: string,
  ): Promise<LoungePublicXMemorySnapshot | null>;
}

/**
 * Matched Bot illustration candidate (`images` collection) returned during vector lookup.
 */
export interface MatchedBotImageAsset {
  readonly assetId: string;
  readonly imageUrl: string;
  readonly caption: string;
}

/**
 * Hexagonal port querying `collections.images` via semantic vectors while excluding
 * assets already displayed in the caller's recent turns.
 */
export interface IBotImageAssetSearchPort {
  /** Returns up to `limit` verified `SUCCESS` illustration candidates matching `searchQuery` (defaults to top-3). */
  findCandidateImages(
    searchQuery: string,
    excludeAssetIds: ReadonlySet<string>,
    limit?: number,
  ): Promise<MatchedBotImageAsset[]>;
}

/**
 * Input context supplied to the Private Lounge Gemini dialogue generation pipeline.
 */
export interface LoungeChatPipelineInput {
  readonly uid: string;
  readonly session: LoungeSession;
  readonly userPrompt: string;
  /** Optional current-turn WebP user attachment encoded as base64 (never replayed across future turns). */
  readonly attachedImage?: {
    readonly base64: string;
    readonly mimeType: 'image/webp';
  };
  /** User display name supplied to `@rebecca/prompt` Interlocutor Account Info. */
  readonly userDisplayName?: string;
  /** User X handle supplied to `@rebecca/prompt` Interlocutor Account Info. */
  readonly userXHandle?: string;
  /** Pre-computed query vector reused to anchor 120-pattern situational few-shot selection without extra API calls. */
  readonly queryEmbedding?: readonly number[];
  /** Independent `lounge_*` memory snapshot; `recentRawMessages` preserves internal `thought` strings. */
  readonly privateMemory: LoungePrivateMemorySnapshot;
  /** Read-only Public X memory snapshot (null when user has no linked Public X history). */
  readonly publicXMemory: LoungePublicXMemorySnapshot | null;
  readonly responseLanguage: LoungeLanguage;
  readonly userTimezone: string;
  /** Persisted safety state prior to this turn (drives dynamic prompt directive injection). */
  readonly safetyState?: LoungeSafetySignal;
  readonly allowWebSearch?: boolean;
  /** Enables the turn-scoped `lookup_lounge_help` ReAct tool backed by `gemini-embedding-001`. */
  readonly lookupLoungeHelpEnabled?: boolean;
  /** Projected quota & reset snapshot surfaced alongside retrieved FAQ/guideline entries. */
  readonly helpUserSnapshot?: LoungeHelpUserSnapshot;
  /** Optional turn-scoped vector lookup callback backing the ReAct `find_illustration` tool. */
  readonly findIllustrationCandidates?: (
    sceneQuery: string,
  ) => Promise<ReadonlyArray<MatchedBotImageAsset>>;
}

/**
 * Result returned from generating an assistant reply in the Private Lounge.
 */
export interface LoungeChatPipelineOutput {
  readonly thought: string;
  readonly replyText: string;
  /** Assistant avatar expression state selected simultaneously during structured reply synthesis. */
  readonly emotion: LoungeEmotionState;
  /** Single-pass psychological safety classification returned alongside reply synthesis. */
  readonly safetySignal: LoungeSafetySignal;
  /**
   * Verified illustration asset selected by the model strictly from server-provided opaque keys
   * returned by `find_illustration` during this turn (omitted when none selected).
   */
  readonly matchedIllustration?: MatchedBotImageAsset;
  /** Optional structured visual summary (180–240 chars target) extracted only on image turns. */
  readonly imageSummary?: string;
  readonly tokenUsage: LoungeTokenUsage;
  readonly usedWebSearch: boolean;
}

/**
 * Hexagonal port abstracting LLM prompt assembly and reply generation for Private Lounge turns.
 */
export interface ILoungeChatPipelinePort {
  /**
   * Composes persona/memory prompts and generates structured `{ thought, replyText, emotion, safetySignal, matchedIllustration }`
   * output plus token metering.
   *
   * @throws LoungeUpstreamUnavailableError When the upstream AI provider is transiently unavailable or rate-limited.
   * @throws Error When the dialogue model hits `MAX_TOKENS` or returns empty/malformed structured output.
   */
  generateReply(input: LoungeChatPipelineInput): Promise<LoungeChatPipelineOutput>;
}
