import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import { formatZonedDateTime } from '@rebecca/prompt';
import type { DialogueTurn } from '@rebecca/tools';
import type { LoungeMessageDoc } from '@rebecca/types';
import { normalizeIanaTimezoneOrDefault } from '../../../utils/locale';
import { DEFAULT_LOUNGE_TIMEZONE } from '../../billing/domain/loungeCatalog.constants';
import { DELETED_USER_MESSAGE_PLACEHOLDER } from './loungePrompt.composer';

/** Minimum number of text-only assistant turns required after an illustration before spontaneous sharing resumes. */
export const SPONTANEOUS_ILLUSTRATION_COOLDOWN_TURNS = 2;

/** Maximum number of recent conversational turns included in compact tool dispatch. */
export const TOOL_DISPATCH_HISTORY_TURNS = 6;

/**
 * Turn-scoped illustration pacing state derived from recent working memory and the current user input.
 */
export interface LoungeIllustrationPacingState {
  /** Number of assistant replies emitted after the most recent displayed illustration (`null` if none in window). */
  readonly turnsSinceLastIllustration: number | null;
  /** Whether spontaneous (unrequested) illustration sharing is currently suppressed by cooldown. */
  readonly isSpontaneousCooldownActive: boolean;
  /** Whether the user attached an image in the current turn (keeps focus on the user's photo). */
  readonly userSharedImageThisTurn: boolean;
}

/**
 * Computes spontaneous illustration pacing strictly from recent persisted messages in chronological order.
 * Counts `ASSISTANT` turns occurring after the most recent `ASSISTANT` message carrying a non-blank `imageAssetId`.
 */
export function computeIllustrationPacingState(
  recentMessages: ReadonlyArray<Pick<LoungeMessageDoc, 'role' | 'imageAssetId'>>,
  userSharedImageThisTurn: boolean,
): LoungeIllustrationPacingState {
  let assistantTurnsSince = 0;
  for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
    const message = recentMessages[i];
    if (message.role !== 'ASSISTANT') {
      continue;
    }
    const assetId = message.imageAssetId?.trim() ?? '';
    if (assetId.length > 0) {
      return {
        turnsSinceLastIllustration: assistantTurnsSince,
        isSpontaneousCooldownActive: assistantTurnsSince < SPONTANEOUS_ILLUSTRATION_COOLDOWN_TURNS,
        userSharedImageThisTurn,
      };
    }
    assistantTurnsSince += 1;
  }

  return {
    turnsSinceLastIllustration: null,
    isSpontaneousCooldownActive: false,
    userSharedImageThisTurn,
  };
}

/**
 * Builds an ultra-compact chronological turn slice for tool dispatch.
 * Deliberately strips verbose inner `thought` monologues and archival displayed-illustration captions
 * so tool routing sees only immediate dialogue context at minimal token cost.
 */
export function buildToolDispatchTurns(
  recentMessages: ReadonlyArray<
    Pick<LoungeMessageDoc, 'role' | 'content' | 'attachmentSummary' | 'deletedAt'>
  >,
  maxTurns: number = TOOL_DISPATCH_HISTORY_TURNS,
): DialogueTurn[] {
  const safeLimit = Number.isFinite(maxTurns) ? Math.max(0, Math.trunc(maxTurns)) : 0;
  if (safeLimit === 0) {
    return [];
  }

  const turns: DialogueTurn[] = [];
  for (const message of recentMessages) {
    if (message.role !== 'USER' && message.role !== 'ASSISTANT') {
      continue;
    }
    if (message.role === 'USER' && message.deletedAt !== undefined) {
      turns.push({ role: 'user', text: DELETED_USER_MESSAGE_PLACEHOLDER });
      continue;
    }
    let text = message.content.trim();
    if (message.role === 'USER' && message.attachmentSummary) {
      const cleanSummary = sanitizeUntrustedPromptText(message.attachmentSummary, 160);
      if (cleanSummary.length > 0) {
        const tag = `[User attached image: ${cleanSummary}]`;
        text = text.length > 0 ? `${tag}\n${text}` : tag;
      }
    }
    if (text.length === 0) {
      continue;
    }
    turns.push({
      role: message.role === 'ASSISTANT' ? 'assistant' : 'user',
      text,
    });
  }
  return turns.slice(-safeLimit);
}

/**
 * Builds the compact, character-agnostic Phase 1 tool-dispatch system instruction.
 * Guides parallel single-round tool invocation (`search_web`, `find_illustration`, and/or `lookup_lounge_help`) while
 * enforcing selective spontaneous illustration pacing, cooldown respect, and user-photo spotlighting.
 */
export function buildLoungeToolDispatchInstruction(params: {
  readonly allowWebSearch: boolean;
  readonly allowIllustrationLookup: boolean;
  readonly allowHelpLookup?: boolean;
  readonly pacing: LoungeIllustrationPacingState;
  readonly userTimezone: string;
  readonly now?: Date;
}): string {
  const {
    allowWebSearch,
    allowIllustrationLookup,
    allowHelpLookup = false,
    pacing,
    userTimezone,
    now,
  } = params;
  const sections: string[] = [
    '[Tool Dispatch Phase]',
    'Decide ONLY which registered tool(s) to call for the user\'s latest message. You may invoke multiple tools in parallel in this single round if both are genuinely needed. Do NOT write the final reply, explanation, or JSON. If no tool is needed, reply ONLY with "NO_TOOL".',
  ];

  if (allowWebSearch) {
    const safeTimezone = normalizeIanaTimezoneOrDefault(userTimezone, DEFAULT_LOUNGE_TIMEZONE);
    const currentLocalTime = formatZonedDateTime(
      (now ?? new Date()).toISOString(),
      safeTimezone,
      'en',
    );
    sections.push(
      '[search_web]',
      `Current user local time (${safeTimezone}): ${currentLocalTime}. Resolve relative dates ("today", "tomorrow", "this weekend") against this clock.`,
      'Call search_web(query) ONLY when up-to-date news, weather, schedules, prices, or external factual verification is needed. Do NOT call for greetings, casual banter, opinions, or personal chat.',
    );
  }

  if (allowIllustrationLookup) {
    let spontaneousRule: string;
    if (pacing.userSharedImageThisTurn) {
      spontaneousRule =
        '- Spontaneous sharing: SUPPRESSED this turn because the user shared an image. Keep the user\'s photo as the visual spotlight—do NOT call find_illustration unless the user clearly asked to see a character illustration.';
    } else if (pacing.isSpontaneousCooldownActive) {
      const recencyLabel =
        pacing.turnsSinceLastIllustration === 0
          ? 'on the immediately previous turn'
          : `${pacing.turnsSinceLastIllustration} turn(s) ago`;
      spontaneousRule =
        `- Spontaneous sharing: COOLDOWN ACTIVE (an illustration was already shown ${recencyLabel}). Do NOT call find_illustration unless the user clearly requested or implied wanting to see a character illustration.`;
    } else {
      spontaneousRule =
        '- Spontaneous sharing: SELECTIVE ONLY. Call find_illustration only when the conversation clearly centers on a vivid, concrete visual scene, outfit, activity, or seasonal event (e.g., sports, cooking, outing, festival, costume) where an illustration genuinely elevates the moment. Do NOT call for brief acknowledgments, routine small talk, abstract/work/tech chat, or vague moods—when in doubt, output "NO_TOOL".';
    }

    sections.push(
      '[find_illustration]',
      '- Explicit or clearly implied request to see a NEW illustration (in any language, even with typos or casual phrasing—e.g., asking to see an outfit, pose, sport, activity, scene, or asking whether an illustration exists): ALWAYS call find_illustration(sceneQuery). Do NOT call when the user is only asking a follow-up question about an illustration already displayed in recent turns (e.g., its color or details).',
      spontaneousRule,
      '- Query format: sceneQuery MUST be a concise Japanese visual scene description focusing on setting, activity, pose, mood, and specific costume/cosplay/franchise/prop/location proper nouns resolved from recent turns. Omit default hair color, eye color, and persona name.',
    );
  }

  if (allowHelpLookup) {
    sections.push(
      '[lookup_lounge_help]',
      'Call lookup_lounge_help(query, category) BEFORE replying whenever the user asks about Private Lounge rules, supported languages or timezones, image attachments/announcements/503 retries, daily quota reset timing, remaining turns/tickets/expiry, plans/billing/Stripe checkout/cancellation, X login/multi-device login or follow requirements, Terms of Service (/tos), Privacy Policy (/privacy), Legal Notice/contact (/legal), Supporter Program (/supporters), official external links (GitHub, PixAI, pixiv, YouTube, X), privacy/memory isolation/message deletion/account withdrawal, gallery unlocks, or fan-art/AI LoRA/copyright/guidelines. Do NOT answer policy, language-count, reset-hour, pricing, link, or legal-permission questions from memory.',
    );
  }

  return sections.join('\n');
}
