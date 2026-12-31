import type { ToolDeclaration, ToolDefinition } from './webSearch';

/** Canonical function name for the shared Private Lounge help and guidelines lookup tool. */
export const LOOKUP_LOUNGE_HELP_TOOL_NAME = 'lookup_lounge_help';

/** Maximum number of help/guideline entries returned per tool invocation. */
export const MAX_LOOKUP_LOUNGE_HELP_ENTRIES = 3;

/** Supported filter categories for Private Lounge help, policy, and guideline lookup. */
export const LOUNGE_HELP_CATEGORIES = [
  'guidelines',
  'legal',
  'quota',
  'billing',
  'access',
  'privacy',
  'gallery',
  'features',
  'portal',
  'all',
] as const;

/** Allowed category selector accepted by {@link LOOKUP_LOUNGE_HELP_TOOL_DECLARATION}. */
export type LoungeHelpCategory = (typeof LOUNGE_HELP_CATEGORIES)[number];

/** Single non-all category assigned to a catalog entry. */
export type LoungeHelpEntryCategory = Exclude<LoungeHelpCategory, 'all'>;

/** Single retrieved FAQ or creative-guideline entry returned to the dialogue model. */
export interface LoungeHelpEntryResult {
  /** Stable catalog entry identifier (e.g., `guidelines-ok-fanworks`). */
  readonly id: string;
  /** Semantic category owning this entry. */
  readonly category: LoungeHelpEntryCategory;
  /** Localized or bilingual entry heading with persona placeholders resolved. */
  readonly title: string;
  /** Concise authoritative policy or FAQ text with persona placeholders resolved. */
  readonly summary: string;
  /** Canonical web URL pointing to the authoritative source document/section. */
  readonly authoritativeUrl: string;
  /** Cosine similarity score against the query embedding (`-1.0` to `1.0`). */
  readonly score: number;
}

/** Projected dynamic quota and timezone snapshot attached for accurate personalized answers. */
export interface LoungeHelpUserSnapshot {
  /** User's normalized IANA timezone identifier (e.g., `Asia/Tokyo`). */
  readonly userTimezone: string;
  /** Formatted local timestamp of the user's next daily quota reset. */
  readonly nextDailyResetAtLocal: string;
  /** Effective projected subscription tier (e.g., `FREE`, `STANDARD`). */
  readonly tier: string;
  /** Effective projected subscription status (e.g., `ACTIVE`, `CANCELING`, `CANCELED`). */
  readonly status: string;
  /** Effective persisted daily turn allowance honoring legacy/custom values. */
  readonly dailyTurnQuota: number;
  /** Remaining turns from today's non-rollover daily allowance after current reservation. */
  readonly dailyRemainingTurns: number;
  /** Sum of remaining turns across non-expired active credit lots. */
  readonly purchasedRemainingTurns: number;
}

/** Normalized lookup input dispatched to an {@link ILookupLoungeHelpProvider}. */
export interface LookupLoungeHelpInput {
  /** Non-empty user help/guideline query text. */
  readonly query: string;
  /** Target category filter (defaults to `'all'`). */
  readonly category: LoungeHelpCategory;
}

/** Structured payload returned by an {@link ILookupLoungeHelpProvider}. */
export interface LookupLoungeHelpResponse {
  /** Up to {@link MAX_LOOKUP_LOUNGE_HELP_ENTRIES} matching entries ranked by semantic similarity. */
  readonly entries: ReadonlyArray<LoungeHelpEntryResult>;
  /** Authoritative URL for the highest-ranked entry, when available. */
  readonly authoritativeUrl?: string;
  /** Optional dynamic snapshot of the calling user's projected quota and reset clock. */
  readonly userSnapshot?: LoungeHelpUserSnapshot;
}

/**
 * Infrastructure port executing semantic lookup over Private Lounge FAQ and creative guidelines.
 * Implementations must propagate upstream embedding failures rather than silently degrading.
 */
export interface ILookupLoungeHelpProvider {
  lookup(input: LookupLoungeHelpInput): Promise<LookupLoungeHelpResponse>;
}

/** Optional configuration controlling {@link createLookupLoungeHelpTool} behavior per turn. */
export interface LookupLoungeHelpToolOptions {
  /** Maximum number of help lookups permitted within a single dialogue turn (defaults to `1`). */
  readonly maxCalls?: number;
}

/**
 * Canonical character-agnostic `lookup_lounge_help` tool declaration shared across applications.
 * Retrieves authoritative Private Lounge FAQ entries, creative/derivative guidelines, and
 * optional dynamic user quota snapshots strictly via server-side semantic search.
 */
export const LOOKUP_LOUNGE_HELP_TOOL_DECLARATION: ToolDeclaration = {
  name: LOOKUP_LOUNGE_HELP_TOOL_NAME,
  description:
    'Looks up authoritative Private Lounge help, features, legal policies, official portal/external links, and Creative/Derivative Works Guidelines (plus the user\'s dynamic quota/reset snapshot when available). Call this tool BEFORE answering whenever the user asks about supported languages/timezones, image attachments/announcements/503 retries, daily quota reset timing, remaining turns/tickets/expiry, plans/billing/Stripe checkout/cancellation, X login/multi-device login or follow requirements, Terms of Service (/tos), Privacy Policy (/privacy), Legal Notice/contact (/legal), Supporter Program (/supporters), GitHub/PixAI/pixiv/YouTube/X links, privacy/memory isolation/message deletion/account withdrawal, gallery unlocks, or fan-art/AI LoRA/copyright/merch/monetization/clone-bot/commercial-inquiry guidelines. Do NOT invent prices, supported language counts, reset hours, links, or legal terms from memory.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Concise natural-language question describing the Lounge rule, feature, legal document, portal/external link, billing/quota question, or creative guideline clause to retrieve.',
      },
      category: {
        type: 'string',
        enum: [...LOUNGE_HELP_CATEGORIES],
        description:
          'Optional topic filter narrowing retrieval to guidelines, legal, quota, billing, access, privacy, gallery, features, portal, or all (default: all).',
      },
    },
    required: ['query'],
  },
};

function parseHelpCategory(raw: unknown): LoungeHelpCategory {
  if (typeof raw !== 'string') {
    return 'all';
  }
  const normalized = raw.trim().toLowerCase();
  const matched = LOUNGE_HELP_CATEGORIES.find((category) => category === normalized);
  return matched ?? 'all';
}

function buildToolPayload(
  status: 'FOUND' | 'NONE' | 'ALREADY_LOOKUP',
  response: LookupLoungeHelpResponse,
): Record<string, unknown> {
  return {
    status,
    entries: [...response.entries],
    ...(response.authoritativeUrl ? { authoritativeUrl: response.authoritativeUrl } : {}),
    ...(response.userSnapshot ? { userSnapshot: response.userSnapshot } : {}),
  };
}

/**
 * Creates a turn-scoped `ToolDefinition` for `lookup_lounge_help` backed by an injected
 * {@link ILookupLoungeHelpProvider} (or async lookup callback).
 *
 * Enforces a bounded per-turn call budget (`maxCalls`, default `1`) so a single user turn cannot
 * trigger repeated embedding calls; duplicate calls await any in-flight lookup and return
 * `ALREADY_LOOKUP` with the cached response. Rejections from the provider propagate unchanged so
 * callers can fail fast with proper upstream error handling.
 *
 * @param provider - Help catalog adapter or async lookup callback.
 * @param options - Optional per-turn call-budget configuration.
 * @returns Configured `ToolDefinition` ready for registration in `PersonaToolRegistry`.
 * @throws Error When `options.maxCalls` is not a positive safe integer.
 */
export const createLookupLoungeHelpTool = (
  provider:
    | ILookupLoungeHelpProvider
    | ((input: LookupLoungeHelpInput) => Promise<LookupLoungeHelpResponse>),
  options?: LookupLoungeHelpToolOptions,
): ToolDefinition => {
  const maxCalls = options?.maxCalls ?? 1;
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1) {
    throw new Error(`maxCalls must be a positive integer, received ${String(maxCalls)}`);
  }

  const executeLookup =
    typeof provider === 'function'
      ? provider
      : (input: LookupLoungeHelpInput) => provider.lookup(input);

  let callCount = 0;
  let lastResolved: LookupLoungeHelpResponse | null = null;
  let inFlightPromise: Promise<LookupLoungeHelpResponse> | null = null;

  return {
    declaration: LOOKUP_LOUNGE_HELP_TOOL_DECLARATION,
    execute: async (args) => {
      const rawQuery = args?.query;
      const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
      if (!query) {
        return { status: 'INVALID_QUERY', entries: [] };
      }
      const category = parseHelpCategory(args?.category);

      if (callCount >= maxCalls) {
        const cached = inFlightPromise ? await inFlightPromise : lastResolved;
        if (!cached) {
          return { status: 'ALREADY_LOOKUP', entries: [] };
        }
        return buildToolPayload('ALREADY_LOOKUP', cached);
      }

      callCount += 1;
      const pending = executeLookup({ query, category }).then(
        (response): LookupLoungeHelpResponse => {
          const cappedEntries = response.entries.slice(0, MAX_LOOKUP_LOUNGE_HELP_ENTRIES);
          const fallbackUrl =
            response.authoritativeUrl ??
            (cappedEntries.length > 0 ? cappedEntries[0].authoritativeUrl : undefined);
          return {
            entries: cappedEntries,
            ...(fallbackUrl ? { authoritativeUrl: fallbackUrl } : {}),
            ...(response.userSnapshot ? { userSnapshot: response.userSnapshot } : {}),
          };
        },
      );
      inFlightPromise = pending;
      try {
        const resolved = await pending;
        lastResolved = resolved;
        return buildToolPayload(resolved.entries.length > 0 ? 'FOUND' : 'NONE', resolved);
      } finally {
        if (inFlightPromise === pending) {
          inFlightPromise = null;
        }
      }
    },
  };
};
