import type { ToolDeclaration, ToolDefinition } from './webSearch';

/** Canonical function name for the shared character illustration lookup tool. */
export const FIND_ILLUSTRATION_TOOL_NAME = 'find_illustration';

/** Maximum number of candidate illustrations exposed per tool response. */
export const MAX_FIND_ILLUSTRATION_CANDIDATES = 3;

/**
 * Candidate illustration exposed to the LLM using an opaque turn-scoped key
 * (preventing arbitrary asset ID fabrication or injection).
 */
export interface FindIllustrationCandidate {
  /** Opaque turn-scoped identifier (e.g., `cand_1`) mapped server-side to the real asset record. */
  readonly key: string;
  /** Sanitized scene caption describing the illustration contents for grounding the reply. */
  readonly caption: string;
}

/**
 * Infrastructure port executing semantic illustration lookup against an application catalog.
 */
export interface IFindIllustrationProvider {
  findCandidates(sceneQuery: string): Promise<ReadonlyArray<FindIllustrationCandidate>>;
}

/**
 * Optional configuration controlling {@link createFindIllustrationTool} behavior per turn.
 */
export interface FindIllustrationToolOptions {
  /** Maximum number of catalog lookups permitted within a single dialogue turn (defaults to `1`). */
  readonly maxCalls?: number;
}

/**
 * Canonical character-agnostic `find_illustration` tool declaration shared across applications.
 * Guides the model to invoke lookup both proactively (when a matching visual enriches dialogue)
 * and mandatorily before answering explicit requests about illustrations, while keeping
 * `sceneQuery` focused on scene/costume/prop/location details without static persona boilerplate.
 */
export const FIND_ILLUSTRATION_TOOL_DECLARATION: ToolDeclaration = {
  name: FIND_ILLUSTRATION_TOOL_NAME,
  description:
    'Searches the character illustration catalog BEFORE replying and returns up to 3 candidate captions with opaque keys (cand_1..cand_3). Call this tool in two situations: (1) proactively when the conversation naturally enters a vivid scene, outfit, season, hobby, or mood where sharing a matching illustration enhances immersion, and (2) mandatorily whenever the user asks whether an illustration exists or asks to see one (never answer from memory or fabricate an image). Do NOT call this tool for plain greetings, brief acknowledgments, factual Q&A, or sensitive distress venting where text empathy fits better.',
  parameters: {
    type: 'object',
    properties: {
      sceneQuery: {
        type: 'string',
        description:
          'Concise Japanese visual scene query describing setting, activity, pose, mood, and specific outfit/costume/cosplay/franchise/prop/location proper nouns (e.g., a game/series costume or named landmark) resolved from recent dialogue context. Omit the character\'s default/static hair color, eye color, and persona name so vector search ranks by scene rather than appearance boilerplate.',
      },
    },
    required: ['sceneQuery'],
  },
};

/**
 * Creates a turn-scoped `ToolDefinition` for `find_illustration` backed by an injected
 * {@link IFindIllustrationProvider} (or async lookup callback).
 *
 * Enforces a bounded per-turn call budget (`maxCalls`, default `1`) so a single user turn cannot
 * loop over repeated vector lookups; subsequent calls return `ALREADY_SEARCHED` with the cached
 * candidates from the initial lookup.
 *
 * @param provider - Illustration catalog adapter or async lookup callback.
 * @param options - Optional per-turn call-budget configuration.
 * @returns Configured `ToolDefinition` ready for registration in `PersonaToolRegistry`.
 * @throws Error When `options.maxCalls` is not a positive safe integer.
 */
export const createFindIllustrationTool = (
  provider:
    | IFindIllustrationProvider
    | ((sceneQuery: string) => Promise<ReadonlyArray<FindIllustrationCandidate>>),
  options?: FindIllustrationToolOptions,
): ToolDefinition => {
  const maxCalls = options?.maxCalls ?? 1;
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1) {
    throw new Error(`maxCalls must be a positive integer, received ${String(maxCalls)}`);
  }

  const executeLookup =
    typeof provider === 'function'
      ? provider
      : (sceneQuery: string) => provider.findCandidates(sceneQuery);

  let callCount = 0;
  let lastResolvedCandidates: ReadonlyArray<FindIllustrationCandidate> = [];
  let inFlightLookupPromise: Promise<ReadonlyArray<FindIllustrationCandidate>> | null = null;

  return {
    declaration: FIND_ILLUSTRATION_TOOL_DECLARATION,
    execute: async (args) => {
      const rawQuery = args?.sceneQuery;
      const sceneQuery = typeof rawQuery === 'string' ? rawQuery.trim() : '';
      if (!sceneQuery) {
        return { status: 'INVALID_QUERY', candidates: [] };
      }

      if (callCount >= maxCalls) {
        const cached = inFlightLookupPromise
          ? await inFlightLookupPromise
          : lastResolvedCandidates;
        return { status: 'ALREADY_SEARCHED', candidates: [...cached] };
      }

      callCount += 1;
      const pendingLookup = executeLookup(sceneQuery).then((candidates) =>
        candidates.slice(0, MAX_FIND_ILLUSTRATION_CANDIDATES),
      );
      inFlightLookupPromise = pendingLookup;
      try {
        const resolvedCandidates = await pendingLookup;
        lastResolvedCandidates = resolvedCandidates;
        if (resolvedCandidates.length === 0) {
          return { status: 'NONE', candidates: [] };
        }
        return { status: 'FOUND', candidates: [...resolvedCandidates] };
      } finally {
        if (inFlightLookupPromise === pendingLookup) {
          inFlightLookupPromise = null;
        }
      }
    },
  };
};
