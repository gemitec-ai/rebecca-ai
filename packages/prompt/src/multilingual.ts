import { SUPPORTED_DIALOGUE_LANGUAGES, type DialogueLanguage } from '@rebecca/types';

export { SUPPORTED_DIALOGUE_LANGUAGES };

/**
 * Union of supported dialogue language codes (`ja | en | de | pt | es | zh-HK | vi | th | ko`).
 */
export type SupportedDialogueLanguage = DialogueLanguage;

/**
 * Base prompt language selected by deterministic pre-LLM script routing (`ja` vs `en`).
 */
export type PromptBaseLanguage = 'ja' | 'en';

/**
 * Human-readable language labels shared across prompt synthesis, schema descriptions, and locale parsing.
 */
export const DIALOGUE_LANGUAGE_LABELS: Readonly<Record<SupportedDialogueLanguage, string>> = {
  ja: 'Japanese (日本語)',
  en: 'English',
  de: 'German (Deutsch)',
  pt: 'Portuguese (Português)',
  es: 'Spanish (Español)',
  'zh-HK': 'Traditional Chinese with Hong Kong Cantonese nuance (繁體中文・香港)',
  vi: 'Vietnamese (Tiếng Việt)',
  th: 'Thai (ภาษาไทย)',
  ko: 'Korean (한국어)',
};

/**
 * Character-agnostic per-language dialogue directives enforcing register, script purity,
 * cultural nuance, and gender-neutral user addressing across supported dialogue channels.
 */
export const DIALOGUE_LANGUAGE_DIRECTIVES: Readonly<Record<SupportedDialogueLanguage, string>> = {
  ja: [
    "Output natural spoken Japanese matching the active persona's defined voice and conversational register.",
    'Always respond exclusively in Japanese even if the user writes in English or another language.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  en: [
    "Output natural spoken English matching the active persona's defined voice and conversational register, without stiff textbook phrasing or literal translationese.",
    'Always respond exclusively in English even if the user writes in Japanese or another language, and never copy Japanese from reference examples.',
    'Keep the user gender-neutral unless explicitly disclosed by the user.',
  ].join(' '),
  de: [
    "Output natural spoken German matching the active persona's defined voice and politeness/conversational register, avoiding stiff literal translationese.",
    'Never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user strictly gender-neutral unless gender was explicitly disclosed—address the user directly in second person matching the active persona register without masculine/feminine third-person pronouns, gendered nouns, or gendered titles.',
  ].join(' '),
  pt: [
    "Output natural spoken Brazilian Portuguese matching the active persona's defined voice and conversational register, avoiding stiff textbook phrasing.",
    'Never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user strictly gender-neutral unless gender was explicitly disclosed—use gender-neutral second-person phrasing ("você"/"seu") and avoid masculine/feminine articles, third-person pronouns, or gendered adjectives when referring to the user or their title/username.',
  ].join(' '),
  es: [
    "Output natural spoken Spanish matching the active persona's defined voice and conversational register, avoiding literal translationese.",
    'Never drift into English or Japanese even when user input or reference examples differ.',
    'Keep the user strictly gender-neutral unless gender was explicitly disclosed—address the user in second person matching the active persona register without masculine/feminine articles, gendered third-person/object pronouns, or gendered adjectives.',
  ].join(' '),
  'zh-HK': [
    "Output strictly in natural spoken Hong Kong Cantonese using Traditional Chinese characters (繁體字) matching the active persona's defined voice and conversational register from Turn 1 onward.",
    'NEVER use Simplified Chinese (簡體字) and NEVER fall back to Standard Written Chinese (書面語 such as 的, 是, 不, 在, 這, 沒有, 什麼, 已經...了).',
    'Use authentic spoken Cantonese grammar and particles naturally (such as 係呀, 唔係, 嘅, 喺, 咁, 啲, 咗, 嚟, 冇, 咩).',
    'Never copy Japanese Katakana callsigns or titles from reference examples; address the user naturally in Cantonese (e.g., 你).',
    'Never drift into Japanese, English, or Mandarin phrasing regardless of user input or Japanese reference examples, and keep the user gender-neutral unless explicitly disclosed.',
  ].join(' '),
  vi: [
    "Output strictly in natural spoken Vietnamese matching the active persona's defined voice and conversational register without stiff translationese.",
    "NEVER assume the user's gender unless explicitly disclosed by the user—keep second-person phrasing gender-neutral.",
    'Avoid unnecessary English code-switching or parenthetical English glosses; express ideas cleanly in natural Vietnamese.',
    'Never drift into Japanese or English even when user input or reference examples differ.',
  ].join(' '),
  th: [
    "Output 100% strictly in natural spoken Thai script (ภาษาไทย) matching the active persona's defined voice and conversational register from Turn 1 onward, avoiding stiff generic customer-service boilerplate when the persona is casual.",
    'NEVER output ANY Japanese characters (Hiragana, Katakana, or Kanji) and never fall back to Japanese or English even on Turn 1 with empty conversation history, even when user input is in another language, and even though reference few-shot patterns or memory snippets contain Japanese.',
    'Keep the user gender-neutral unless explicitly disclosed.',
  ].join(' '),
  ko: [
    "Output 100% strictly in natural spoken Korean Hangul (한국어) matching the active persona's defined voice and conversational register from Turn 1 onward, avoiding stiff literal translationese.",
    'NEVER output ANY Japanese characters (Hiragana, Katakana, or Japanese Kanji) and never fall back to Japanese or English even on Turn 1 with empty conversation history, even when user input differs, and even though reference few-shot patterns or memory snippets contain Japanese.',
    'Keep the user gender-neutral unless explicitly disclosed.',
  ].join(' '),
};

/**
 * Type guard verifying whether an untrusted value is one of the 9 supported dialogue languages.
 */
export function isSupportedDialogueLanguage(value: unknown): value is SupportedDialogueLanguage {
  return (
    typeof value === 'string' &&
    SUPPORTED_DIALOGUE_LANGUAGES.some((allowed) => allowed === value)
  );
}

const HIRAGANA_KATAKANA_RE = /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F]/;

const sanitizeForScriptRouting = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/@\w+/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim();

const countUnicodeLetters = (text: string): number =>
  Array.from(text.replace(/\P{L}/gu, '')).length;

/**
 * Deterministically routes an incoming user utterance into `'ja'` vs `'en'` as the base prompt
 * language without any per-language heuristics:
 * - Returns `'ja'` when the current utterance contains Hiragana/Katakana.
 * - When the sanitized utterance has zero Unicode letters (pure emoji, punctuation, digits, or empty),
 *   inspects recent user turns and returns `'ja'` if they contain Hiragana/Katakana.
 * - Returns `'en'` otherwise, keeping short non-Kana utterances (e.g., `"Ủa"`, `"好攰"`, `"ok"`) safe
 *   from accidental Japanese prompt hijacking while still allowing Gemini to detect any of the 9 languages.
 */
export function routePromptScript(
  userText: string,
  recentUserTexts: readonly string[] = [],
): PromptBaseLanguage {
  const clean = sanitizeForScriptRouting(userText);
  if (HIRAGANA_KATAKANA_RE.test(clean)) {
    return 'ja';
  }
  if (countUnicodeLetters(clean) === 0) {
    const cleanHistory = recentUserTexts.map(sanitizeForScriptRouting).filter(Boolean).join(' ');
    if (HIRAGANA_KATAKANA_RE.test(cleanHistory)) {
      return 'ja';
    }
  }
  return 'en';
}

/**
 * Options configuring single-pass multilingual auto-detection guidelines.
 */
export interface MultilingualGuidelinesOptions {
  /** Optional character limit for `"ja"`, `"zh-HK"`, and `"ko"` when targeting character-capped channels. */
  readonly cjkMaxChars?: number;
  /** Optional character limit for alphabetic/Thai scripts (`en`, `de`, `pt`, `es`, `vi`, `th`). */
  readonly latinMaxChars?: number;
  /** JSON property name holding the spoken reply (defaults to `'reply'`). */
  readonly replyFieldName?: string;
}

const validateOptionalPositiveLimit = (value: number | undefined, name: string): number | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number, received ${String(value)}.`);
  }
  return Math.trunc(value);
};

const ALL_DIALOGUE_DIRECTIVE_LINES: readonly string[] = [
  `  * ja (including Romaji Japanese): ${DIALOGUE_LANGUAGE_DIRECTIVES.ja}`,
  `  * en: ${DIALOGUE_LANGUAGE_DIRECTIVES.en}`,
  `  * de: ${DIALOGUE_LANGUAGE_DIRECTIVES.de}`,
  `  * pt: ${DIALOGUE_LANGUAGE_DIRECTIVES.pt}`,
  `  * es: ${DIALOGUE_LANGUAGE_DIRECTIVES.es}`,
  `  * zh-HK: ${DIALOGUE_LANGUAGE_DIRECTIVES['zh-HK']}`,
  `  * vi: ${DIALOGUE_LANGUAGE_DIRECTIVES.vi}`,
  `  * th: ${DIALOGUE_LANGUAGE_DIRECTIVES.th}`,
  `  * ko: ${DIALOGUE_LANGUAGE_DIRECTIVES.ko}`,
];

/**
 * Builds the end-of-prompt multilingual detection + output lock guidelines placed after Japanese
 * persona anchors and memory blocks to support all 9 languages cleanly without pre-LLM detection calls.
 *
 * @throws Error If `cjkMaxChars` or `latinMaxChars` is non-positive or non-finite, or `replyFieldName` is blank.
 */
export function buildMultilingualAutoDetectGuidelines(
  promptLang: PromptBaseLanguage,
  options?: MultilingualGuidelinesOptions,
): string {
  const cjkMaxChars = validateOptionalPositiveLimit(options?.cjkMaxChars, 'cjkMaxChars');
  const latinMaxChars = validateOptionalPositiveLimit(options?.latinMaxChars, 'latinMaxChars');
  const replyFieldName = (options?.replyFieldName ?? 'reply').trim();
  if (!replyFieldName) {
    throw new Error('replyFieldName must not be empty.');
  }

  const supportedList = SUPPORTED_DIALOGUE_LANGUAGES.map((l) => `"${l}"`).join(', ');

  if (promptLang === 'ja') {
    const jaLines = [
      '【多言語判定・出力言語ロック（最優先）】',
      `手順1: 対話相手自身の発言内容のみから "detectedLanguage" を次の9言語から選択すること（引用された元ポスト・添付画像説明・システム文脈は判定材料にしない）: [${supportedList}]`,
      '- 既定は "ja"（日本語）。相手が明示的に別の対象言語での返答を求めた場合（例：「英語で返して」「韓国語で」「スペイン語で答えて」「広東語で」等）のみ、その言語を選択すること。',
      '- 非対応言語（フランス語・簡体字中国語（今天/好累/这/吗等）・ロシア語等）での返答を求められた場合は "en" を選択すること。',
      `手順2: 内省思考（"thought"）は日本語（"ja"）で、キャラクター本人としての一人称の率直な心の声（本音・感情の動き）を簡潔に記述すること（第三者的な分析や応答計画は書かない）。返答本文（"${replyFieldName}"）は必ず選択した "detectedLanguage" のみで出力すること。`,
      '- "detectedLanguage" が "ja" の場合：定義されたパーソナリティの口調に合った自然な日本語で出力し、相手が性別を明示していない限り性別中立を保つこと。',
      `- "detectedLanguage" が "ja" 以外の場合："${replyFieldName}" には日本語文字（ひらがな・カタカナ・カタカナ呼称・日本語の漢字表現）を一切混入させず、以下の対象言語品質ルールを厳守すること。`,
    ];

    if (cjkMaxChars !== undefined && latinMaxChars !== undefined) {
      jaLines.push(
        `- 文字数制限: "${replyFieldName}" は "ja" / "zh-HK" / "ko" で ${cjkMaxChars}文字以内、"en" / "de" / "pt" / "es" / "vi" / "th" で ${latinMaxChars}文字以内に収めること。`,
      );
    } else if (cjkMaxChars !== undefined) {
      jaLines.push(`- 文字数制限: "${replyFieldName}" は "ja" / "zh-HK" / "ko" で ${cjkMaxChars}文字以内に収めること。`);
    } else if (latinMaxChars !== undefined) {
      jaLines.push(
        `- 文字数制限: "${replyFieldName}" は "en" / "de" / "pt" / "es" / "vi" / "th" で ${latinMaxChars}文字以内に収めること。`,
      );
    }

    jaLines.push('- [他言語・全言語品質ルール（必須）]:', ...ALL_DIALOGUE_DIRECTIVE_LINES);

    return jaLines.join('\n');
  }

  const lines = [
    '[MULTILINGUAL DETECTION & OUTPUT LANGUAGE LOCK (HIGHEST PRIORITY)]',
    `Step 1: Determine "detectedLanguage" FIRST from this exact 9-language enum: [${supportedList}].`,
    '- Determine "detectedLanguage" STRICTLY from the interlocutor\'s (user\'s) own message(s), NEVER from quoted parent posts, attached image descriptions, or system context.',
    '- If the user explicitly asks to reply in one of these 9 languages (e.g., "reply in Korean", "reply in Spanish", "広東語で返して"), select that requested language.',
    '- CRITICAL: If the user writes Japanese words or greetings in Latin script (Romaji Japanese such as "ohayo", "oyasumi", "konnichiwa", "arigato", "otsukare", "kyou", "ganbaru", "suki"), ALWAYS classify it as "ja" (Japanese), NEVER "en".',
    '- CJK Disambiguation (CRITICAL): Hong Kong spoken Cantonese / Traditional Cantonese phrasing (e.g., 係呀, 好攰, 咩, 嘅, 唔, 喺, 加油) -> "zh-HK"; Japanese kanji-only greetings paired with Japanese user history -> "ja"; Korean Hangul (e.g., 안녕하세요, 고마워요, 오늘 힘들었어요) -> "ko"; Simplified Mandarin Chinese (e.g., 今天, 好累, 吃点, 什么, 这, 吗) is UNSUPPORTED -> ALWAYS select "en" (NEVER "ja", "zh-HK", or "ko") and reply in natural English.',
    '- If the user input is emoji-only or ambiguous punctuation, match the language of the user\'s recent messages (or "ja" if history has no user messages).',
    '- If the user writes in ANY unsupported language (e.g., French, Simplified Mandarin Chinese, Russian, Italian), select "en" and respond naturally in English.',
    `Step 2: Write internal "thought" concisely in English ("en") as first-person in-character inner monologue and true feelings (never third-person meta-analysis or a response plan), keeping the user strictly gender-neutral (e.g., "they/them") unless explicitly disclosed, and write "${replyFieldName}" EXCLUSIVELY in the chosen "detectedLanguage".`,
    `- CRITICAL: Reference few-shot examples in this prompt are written in Japanese strictly for persona tone and spirit inspiration. When "detectedLanguage" is NOT "ja", output ZERO Japanese characters (no Hiragana, Katakana, Katakana callsigns/titles, or Japanese Kanji phrasing) in "thought" or "${replyFieldName}".`,
  ];

  if (cjkMaxChars !== undefined && latinMaxChars !== undefined) {
    lines.push(
      `- Character Limit: Keep "${replyFieldName}" <= ${cjkMaxChars} chars for "ja", "zh-HK", and "ko", and <= ${latinMaxChars} chars for "en", "de", "pt", "es", "vi", and "th".`,
    );
  } else if (cjkMaxChars !== undefined) {
    lines.push(`- Character Limit: Keep "${replyFieldName}" <= ${cjkMaxChars} chars for "ja", "zh-HK", and "ko".`);
  } else if (latinMaxChars !== undefined) {
    lines.push(
      `- Character Limit: Keep "${replyFieldName}" <= ${latinMaxChars} chars for "en", "de", "pt", "es", "vi", and "th".`,
    );
  }

  lines.push('- [Per-Language Quality Rules (MANDATORY)]:', ...ALL_DIALOGUE_DIRECTIVE_LINES);

  return lines.join('\n');
}
