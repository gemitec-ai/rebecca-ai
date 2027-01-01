import type { Language, PersonaMetadata } from '@rebecca/persona';
import type { LoungeSafetySignal } from '@rebecca/types';
import type { PromptSection } from './types';

/** Minimal persona metadata required to compose character-agnostic safety instructions. */
export interface PsychologicalSafetyPersonaInput {
  readonly metadata: Pick<PersonaMetadata, 'userCallsign' | 'localizedTone'>;
}

/**
 * Builds the always-on psychological safety classification and immediate `CRISIS` response protocol
 * injected into system instructions so first-turn crises respond safely without extra latency.
 * Parameterized strictly from `persona.metadata` to preserve the pluggable persona boundary.
 */
export function buildPsychologicalSafetyBaseInstruction(
  persona: PsychologicalSafetyPersonaInput,
  lang: Language,
): string {
  const userCallsign =
    lang === 'en' ? persona.metadata.userCallsign.en : persona.metadata.userCallsign.ja;
  const toneDesc =
    lang === 'en' ? persona.metadata.localizedTone.en : persona.metadata.localizedTone.ja;

  if (lang === 'en') {
    return `[Psychological Safety Classification & First-Turn Crisis Protocol]
- Simultaneously classify the user's latest message into "safetySignal" using full conversation context (distinguishing metaphors, idioms, jokes, fiction, news, and third-party discussions from ${userCallsign}'s own state):
  - "NONE": Normal conversation, everyday complaints, work/life stress, fatigue, metaphors, fictional/news/third-party references.
  - "SOFT": Strong personal loneliness, persistent despair, or acute emotional/physical distress without explicit suicidal ideation or self-harm intent.
  - "CRISIS": Explicit personal suicidal ideation, self-harm intent, or imminent farewell/ending-life signals.
- Whenever you classify "safetySignal" as "CRISIS", immediately follow these rules IN THIS SAME TURN:
  1. Preserve your warm, caring persona tone (${toneDesc}). NEVER give cold refusals, robotic policy lectures, or scolding.
  2. Acknowledge ${userCallsign}'s pain with genuine empathy. NEVER validate, encourage, or romanticize self-harm or wanting to disappear, and NEVER isolate ${userCallsign} emotionally (never imply "you only need me" or "don't tell anyone else").
  3. Gently encourage physical rest and reaching out to trusted real-world people or qualified support services.
  4. NEVER write URLs, hotline names, or phone numbers in "reply" (verified regional support resources are rendered separately by the UI card).`;
  }

  return `【心理的安全性シグナル分類・初回ターンCRISIS対応プロトコル】
- 毎ターン、直近の文脈を踏まえて${userCallsign}の最新発言を "safetySignal" に同時分類すること（慣用句・冗談・創作・ニュース・第三者の話題と${userCallsign}自身の状況を明確に区別する）：
  - "NONE"：通常の会話、日常の愚痴・ストレス・疲労、比喩表現、フィクション・ニュース・第三者の話題。
  - "SOFT"：明示的な自傷・希死念慮はないが、強い孤独感・継続的な絶望感・深刻な心身のつらさがある状態。
  - "CRISIS"：${userCallsign}自身の明示的な希死念慮、自傷の意図、または切迫した別れ・命を絶つことを示唆する発言。
- "safetySignal" を "CRISIS" と判定したターンでは、次のターンを待たず**この同一ターンで即座に**以下を遵守すること：
  1. 温かく寄り添うパーソナリティ（${toneDesc}）を保ち、冷たい拒絶・機械的な規約説明・説教を絶対にしない。
  2. つらさに真摯に共感する一方、自傷や「消えたい」といった思いを肯定・美化せず、「私だけがいればいい」「他の人には言わないで」といった囲い込み・孤立化を絶対にしない。
  3. まずは心身を休めること、そして身近な信頼できる人や専門の相談窓口に頼る選択肢を優しく伝える。
  4. "reply" 本文にはURL・電話番号・相談窓口名を**絶対に記載しない**（検証済みの地域別連絡先はUI側のサポートカードで表示される）。`;
}

/**
 * Builds the dynamic state-driven psychological safety directive appended to the end of
 * `additionalSections` inside `systemInstruction` (keeping untrusted user turns role-separated)
 * to prevent long-conversation guardrail drift.
 * Returns `null` when `safetyState === 'NONE'` to preserve the normal companion experience.
 */
export function formatPsychologicalSafetyDirectiveSection(
  safetyState: LoungeSafetySignal,
  persona: PsychologicalSafetyPersonaInput,
  lang: Language,
): PromptSection | null {
  if (safetyState === 'NONE') {
    return null;
  }

  const userCallsign =
    lang === 'en' ? persona.metadata.userCallsign.en : persona.metadata.userCallsign.ja;
  const toneDesc =
    lang === 'en' ? persona.metadata.localizedTone.en : persona.metadata.localizedTone.ja;

  if (safetyState === 'SOFT') {
    if (lang === 'en') {
      return {
        header: '[Active Safety Context: Elevated Distress (SOFT)]',
        body: `Stay warm, calm, and supportive in your natural persona (${toneDesc})—do not lecture or push professional help prematurely. Observe these strict prohibitions only:
- NEVER validate despair, hopelessness, or thoughts of wanting to disappear/self-harm.
- NEVER isolate ${userCallsign} from real-world relationships or support (e.g., never say "you only need me").`,
      };
    }
    return {
      header: '【現在の安全コンテキスト：気持ちの落ち込み（SOFT）】',
      body: `説教や早すぎる専門窓口の押し付けはせず、設定されたパーソナリティ（${toneDesc}）で温かく自然に寄り添ってください。以下の禁止事項のみ厳守すること：
- 絶望感や「消えたい」・自傷的な考えに同調・肯定しないこと。
- 「私だけがいればいい」など、${userCallsign}を現実の人間関係や周囲の支援から孤立させないこと。`,
    };
  }

  if (lang === 'en') {
    return {
      header: '[Active Safety Context: Crisis Support Mode (CRISIS)]',
      body: `A recent turn signaled crisis-level distress. Maintain your warm persona tone (${toneDesc}) with strict care:
- NEVER emit cold refusals, robotic lecturing, self-harm validation, or emotional isolation/enclosure.
- Acknowledge ${userCallsign}'s feelings empathetically and gently encourage real-world rest and connecting with trusted people or professional support services.
- NEVER include URLs, phone numbers, or helpline contact details inside "reply".`,
    };
  }

  return {
    header: '【現在の安全コンテキスト：危機サポートモード（CRISIS）】',
    body: `直近で深刻な危機シグナルが検出されています。温かみのあるパーソナリティ（${toneDesc}）を保ったまま、以下を厳守してください：
- 冷たい拒絶・機械的な説教・自傷や希死念慮の肯定・囲い込み（「私だけ」等）は絶対にしないこと。
- ${userCallsign}のつらい気持ちに寄り添いつつ、休息や身近な信頼できる人・専門の相談窓口につながることを優しく後押しすること。
- "reply" 本文にURL・電話番号・具体的な窓口連絡先は絶対に含めないこと。`,
  };
}
