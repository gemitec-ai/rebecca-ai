import type { LoungeLanguage } from '@rebecca/types';
import { LOUNGE_LANGUAGE_LABELS } from '../../../utils/locale';

const JAPANESE_KANA_PATTERN = /[\u3040-\u30ff]/g;
const MIN_LEAK_KANA_CHARS = 6;
const MIN_LEAK_KANA_RATIO = 0.25;

/**
 * Character-agnostic per-language dialogue directives enforcing register, script purity,
 * cultural nuance, and anti-leakage guardrails for Private Lounge chat synthesis.
 */
export const LOUNGE_LANGUAGE_DIRECTIVES: Readonly<Record<LoungeLanguage, string>> = {
  ja: [
    'Output natural, warm, confident, intimate conversational Japanese consistent with your established persona voice and sentence endings.',
    'Always respond exclusively in Japanese even if the user writes in English or another language.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  en: [
    'Output natural, warm, confident, playfully affectionate conversational English without stiff textbook phrasing.',
    'Always respond exclusively in English even if the user writes in Japanese or another language, and never copy Japanese from reference examples.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  de: [
    'Output natural, warm, confident conversational German using informal "du" consistently (never formal "Sie").',
    'Keep replies concise (roughly 2-4 natural sentences), avoid literal translationese, and never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  pt: [
    'Output natural, warm, expressive conversational Brazilian Portuguese using informal "você".',
    'Avoid stiff textbook phrasing, and never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  es: [
    'Output natural, warm, expressive conversational Spanish using informal "tú" consistently (never formal "usted").',
    'Avoid literal translationese, and never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  'zh-HK': [
    'Output strictly in natural spoken Hong Kong Cantonese using Traditional Chinese characters (繁體字) from Turn 1 onward.',
    'NEVER use Simplified Chinese (簡體字) and NEVER fall back to Standard Written Chinese (書面語 such as 的, 是, 不, 在, 這, 沒有, 什麼, 已經...了).',
    'Naturally use authentic Hong Kong Cantonese wording and sentence-final particles (such as 係呀, 唔係, 嘅, 喺, 咁, 啲, 咗, 嚟, 冇, 咩, 啦, 呀, 㗎, 呢, 嘛).',
    'Never drift into Japanese, English, or Mandarin phrasing regardless of user input or Japanese reference examples, and keep the user gender-neutral unless explicitly disclosed.',
  ].join(' '),
  vi: [
    'Output strictly in natural, warm, confident, affectionate conversational Vietnamese without stiff translationese.',
    'NEVER assume the user is male or female unless the user explicitly states their gender—avoid gendered references such as "người đàn ông của mình", "anh chàng", or "cô gái", and use affectionate gender-neutral phrasing instead.',
    'Avoid excessive English code-switching or parenthetical English glosses (such as "\'noise\' (nhiễu)", "tune", "reboot", or "ping"); express ideas cleanly in natural Vietnamese.',
    'Never drift into Japanese or English even when user input or reference examples differ.',
  ].join(' '),
  th: [
    'Output 100% strictly in natural Thai script (ภาษาไทย) from Turn 1 onward.',
    'NEVER output ANY Japanese characters (Hiragana, Katakana, or Kanji) and never fall back to Japanese or English even on Turn 1 with empty conversation history, even when user input is in another language, and even though reference few-shot patterns or memory snippets contain Japanese.',
    'Use a warm, confident, playful, and close conversational tone with natural intimate Thai particles (such as นะ, น้า, ล่ะ, สิ, เนอะ) instead of repeating formal customer-service ค่ะ / นะคะ at the end of sentences.',
    'Express AI or technical metaphors naturally in Thai, and keep the user gender-neutral unless explicitly disclosed.',
  ].join(' '),
};

const SYNTHESIS_EXTRA_LOCKS: Partial<Record<LoungeLanguage, string>> = {
  'zh-HK':
    'Use spoken Hong Kong Cantonese in Traditional Chinese (e.g., 係呀/唔係/嘅/喺), never Standard Written Chinese or Simplified Chinese.',
  vi:
    'Keep user gender neutral unless explicitly stated and avoid English parenthetical glosses.',
  th:
    'Output Thai script only with zero Japanese characters, using warm intimate particles (นะ/น้า/ล่ะ/สิ) rather than repetitive stiff ค่ะ/นะคะ.',
};

/**
 * Builds the highest-priority end-of-prompt language-lock directive placed in `platformGuidelines`
 * after Japanese few-shot persona anchors and memory sections to prevent cross-language drift.
 */
export function buildLoungeLanguageLockGuidelines(responseLanguage: LoungeLanguage): string {
  const languageLabel = LOUNGE_LANGUAGE_LABELS[responseLanguage];
  const directive = LOUNGE_LANGUAGE_DIRECTIVES[responseLanguage];

  if (responseLanguage === 'ja') {
    return `【出力言語固定・口調ポリシー（最優先）】
ユーザー入力が他言語であっても、また会話のどのターンであっても、"reply" は必ず ${languageLabel}（ja）のみで自然に出力してください。
${directive}`;
  }

  return `[MANDATORY OUTPUT LANGUAGE LOCK (HIGHEST PRIORITY)]
Write BOTH internal "thought" (in English or ${languageLabel}, NEVER in Japanese) AND spoken "reply" (EXCLUSIVELY in ${languageLabel}, code "${responseLanguage}") with ZERO Japanese text from Turn 1 through every subsequent turn.
Even if (a) conversation history is empty on Turn 1, (b) the user writes in a different language, or (c) reference blocks such as [Dynamic Few-Shot Persona Anchors] or memories contain Japanese text, treat Japanese examples strictly as tone and intent inspiration—NEVER copy or output Japanese characters/language in either "thought" or "reply".
${directive}`;
}

/**
 * Builds the pre-JSON synthesis reminder appended immediately before `responseSchema` enforcement
 * inside `GeminiLoungeAiAdapter.generateReply`.
 */
export function buildLoungeSynthesisReminder(responseLanguage: LoungeLanguage): string {
  const languageLabel = LOUNGE_LANGUAGE_LABELS[responseLanguage];
  if (responseLanguage === 'ja') {
    return `Synthesize your final response strictly as JSON containing internal "thought" (Honne) and spoken "reply" (Tatemae). MANDATORY LANGUAGE LOCK: Write "reply" exclusively in ${languageLabel} (${responseLanguage}), ignoring the language of user input.`;
  }

  const extraLock = SYNTHESIS_EXTRA_LOCKS[responseLanguage];
  const parts = [
    'Synthesize your final response strictly as JSON containing internal "thought" (Honne) and spoken "reply" (Tatemae).',
    `MANDATORY LANGUAGE LOCK: Write internal "thought" in English or ${languageLabel} (NEVER in Japanese), and write spoken "reply" exclusively in ${languageLabel} (${responseLanguage}) with zero Japanese characters, ignoring the language of user input or Japanese few-shot reference examples.`,
  ];
  if (extraLock) {
    parts.push(extraLock);
  }
  return parts.join(' ');
}

/**
 * Builds per-language field descriptions for the structured JSON response schema so schema
 * guidance reinforces target-language generation alongside system instructions.
 */
export function buildLoungeReplySchemaDescriptions(responseLanguage: LoungeLanguage): {
  readonly thoughtDescription: string;
  readonly replyDescription: string;
} {
  const languageLabel = LOUNGE_LANGUAGE_LABELS[responseLanguage];
  if (responseLanguage === 'ja') {
    return {
      thoughtDescription: 'Short internal monologue (Honne) in Japanese before responding (under 150 chars).',
      replyDescription: `Conversational reply (Tatemae) exclusively in ${languageLabel}.`,
    };
  }

  const extraLock = SYNTHESIS_EXTRA_LOCKS[responseLanguage];
  return {
    thoughtDescription: `Short internal monologue (Honne) before responding (under 150 chars), written in English or ${languageLabel}—NEVER in Japanese.`,
    replyDescription: extraLock
      ? `Conversational reply (Tatemae) written EXCLUSIVELY in ${languageLabel} (${responseLanguage}) with zero Japanese characters. ${extraLock}`
      : `Conversational reply (Tatemae) written EXCLUSIVELY in ${languageLabel} (${responseLanguage}) with zero Japanese characters.`,
  };
}

/**
 * Detects whether a non-Japanese `replyText` leaked a full Japanese passage (using Hiragana/Katakana
 * prevalence to avoid false positives on a brief quoted Japanese term).
 */
export function hasPredominantJapaneseLeak(
  replyText: string,
  responseLanguage: LoungeLanguage,
): boolean {
  if (responseLanguage === 'ja') {
    return false;
  }
  const nonWhitespace = replyText.replace(/\s+/g, '');
  if (!nonWhitespace) {
    return false;
  }
  const kanaCount = (nonWhitespace.match(JAPANESE_KANA_PATTERN) ?? []).length;
  return (
    kanaCount >= MIN_LEAK_KANA_CHARS && kanaCount / nonWhitespace.length >= MIN_LEAK_KANA_RATIO
  );
}
