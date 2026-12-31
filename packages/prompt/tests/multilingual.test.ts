import {
  buildMultilingualAutoDetectGuidelines,
  DIALOGUE_LANGUAGE_DIRECTIVES,
  DIALOGUE_LANGUAGE_LABELS,
  isSupportedDialogueLanguage,
  routePromptScript,
  SUPPORTED_DIALOGUE_LANGUAGES,
} from '../src/multilingual';

describe('multilingual prompt routing and shared 9-language policies', () => {
  test('exposes all 9 canonical supported languages with character-agnostic directives', () => {
    expect(SUPPORTED_DIALOGUE_LANGUAGES).toEqual([
      'ja',
      'en',
      'de',
      'pt',
      'es',
      'zh-HK',
      'vi',
      'th',
      'ko',
    ]);
    for (const lang of SUPPORTED_DIALOGUE_LANGUAGES) {
      expect(DIALOGUE_LANGUAGE_LABELS[lang].length).toBeGreaterThan(0);
      expect(DIALOGUE_LANGUAGE_DIRECTIVES[lang].length).toBeGreaterThan(20);
      // Guard against character, register-forcing, or channel leakage inside shared @rebecca/prompt directives
      expect(DIALOGUE_LANGUAGE_DIRECTIVES[lang]).not.toMatch(
        /rebecca|レベッカ|master|gemitec|2-4 natural sentences|"du"|"tú"/i,
      );
      expect(isSupportedDialogueLanguage(lang)).toBe(true);
    }
    expect(isSupportedDialogueLanguage('fr')).toBe(false);
    expect(isSupportedDialogueLanguage('')).toBe(false);
    expect(isSupportedDialogueLanguage(null)).toBe(false);
    expect(isSupportedDialogueLanguage(undefined)).toBe(false);
    expect(isSupportedDialogueLanguage(123)).toBe(false);
    expect(isSupportedDialogueLanguage({})).toBe(false);
  });

  test('routePromptScript performs deterministic 2-way ja vs en routing across scripts', () => {
    expect(routePromptScript('今日も残業で疲れたよ')).toBe('ja');
    expect(routePromptScript('ｵﾊﾖｳ! ｱﾘｶﾞﾄｳ')).toBe('ja');
    expect(routePromptScript('วันนี้ทำงานเหนื่อยมากเลย')).toBe('en');
    expect(routePromptScript('Hôm nay làm việc mệt quá ơi!')).toBe('en');
    expect(routePromptScript('TẠM BIỆT MỌI NGƯỜI')).toBe('en');
    expect(routePromptScript('Hôm nay làm việc mệt quá'.normalize('NFD'))).toBe('en');
    expect(routePromptScript('Tô pensando em aprender guitarra, o que você acha?')).toBe('en');
    expect(routePromptScript('好攰呀今日返工返到傻')).toBe('en');
    expect(routePromptScript('오늘 회사에서 너무 힘들었어요')).toBe('en');
    expect(routePromptScript('Ohayo Rebecca! Kyou mo ganbaru yo!')).toBe('en');
  });

  test('routePromptScript checks history only when sanitized current input has zero Unicode letters', () => {
    // 2+ supplementary emojis have 0 letters -> inspects recent history
    expect(routePromptScript('🎉🎉', ['今日も頑張ったね'])).toBe('ja');
    // Punctuation/digits with 0 letters -> inspects recent history
    expect(routePromptScript('!?!?!?', ['วันนี้สนุกมากเลย'])).toBe('en');
    expect(routePromptScript('1234', ['お疲れさま'])).toBe('ja');
    // Any utterance containing Unicode letters (even short ones like "ok", "Ủa", "ดีค่ะ", "好攰") must NOT be hijacked into ja
    expect(routePromptScript('ok', ['お疲れさま'])).toBe('en');
    expect(routePromptScript('thx', ['お疲れさま'])).toBe('en');
    expect(routePromptScript('ดีค่ะ', ['お疲れさま', '今日は暑いね'])).toBe('en');
    expect(routePromptScript('好攰', ['今日もお疲れ'])).toBe('en');
    expect(routePromptScript('Ủa', ['おはよう'])).toBe('en');
    // @mentions and URLs in history are stripped cleanly so URL paths with Japanese chars do not force ja
    expect(
      routePromptScript('🎉', ['@sample_user https://example.com/こんにちは 🔥', 'Hôm nay mệt quá ơi!']),
    ).toBe('en');
    // Empty history fallback safely lands in 'en'
    expect(routePromptScript('👍', [])).toBe('en');
  });

  test('buildMultilingualAutoDetectGuidelines emits all 9 directives cleanly and validates options', () => {
    const enGuide = buildMultilingualAutoDetectGuidelines('en');
    expect(enGuide).toContain('[MULTILINGUAL DETECTION & OUTPUT LANGUAGE LOCK');
    expect(enGuide).toContain("STRICTLY from the interlocutor's (user's) own message(s)");
    expect(enGuide).toContain('first-person in-character inner monologue');
    expect(enGuide).toContain('Simplified Mandarin Chinese');
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.ja);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.en);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.de);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.pt);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.es);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES['zh-HK']);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.vi);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.th);
    expect(enGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.ko);
    expect(enGuide).not.toMatch(/unsupported language \(e\.g\.,[^)]*Korean/i);
    expect(enGuide).toContain('Korean Hangul');
    expect(enGuide).not.toContain('Character Limit');

    const cappedGuide = buildMultilingualAutoDetectGuidelines('en', {
      cjkMaxChars: 130,
      latinMaxChars: 240,
      replyFieldName: 'replyBody',
    });
    expect(cappedGuide).toContain('Keep "replyBody" <= 130 chars for "ja", "zh-HK", and "ko", and <= 240 chars');

    const cjkOnlyLimit = buildMultilingualAutoDetectGuidelines('en', { cjkMaxChars: 120 });
    expect(cjkOnlyLimit).toContain('<= 120 chars for "ja", "zh-HK", and "ko"');
    expect(cjkOnlyLimit).not.toContain('<= undefined');

    const latinOnlyLimit = buildMultilingualAutoDetectGuidelines('en', { latinMaxChars: 220 });
    expect(latinOnlyLimit).toContain('<= 220 chars for "en", "de", "pt", "es", "vi", and "th"');

    const jaGuide = buildMultilingualAutoDetectGuidelines('ja');
    expect(jaGuide).toContain('【多言語判定・出力言語ロック（最優先）】');
    expect(jaGuide).toContain('既定は "ja"（日本語）');
    expect(jaGuide).toContain('内省思考（"thought"）は日本語（"ja"）');
    expect(jaGuide).toContain('一人称の率直な心の声');
    expect(jaGuide).toContain('カタカナ呼称');
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.ja);
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.es);
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES['zh-HK']);
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.vi);
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.th);
    expect(jaGuide).toContain(DIALOGUE_LANGUAGE_DIRECTIVES.ko);
    expect(jaGuide).not.toContain('[MULTILINGUAL DETECTION');
    expect(jaGuide).not.toContain('文字数制限');

    const jaCappedBoth = buildMultilingualAutoDetectGuidelines('ja', {
      cjkMaxChars: 130,
      latinMaxChars: 240,
    });
    expect(jaCappedBoth).toContain('130文字以内');
    expect(jaCappedBoth).toContain('240文字以内');

    const jaCappedCjk = buildMultilingualAutoDetectGuidelines('ja', { cjkMaxChars: 120 });
    expect(jaCappedCjk).toContain('120文字以内');
    expect(jaCappedCjk).not.toContain('undefined');

    const jaCappedLatin = buildMultilingualAutoDetectGuidelines('ja', { latinMaxChars: 200 });
    expect(jaCappedLatin).toContain('200文字以内');

    expect(() =>
      buildMultilingualAutoDetectGuidelines('en', { cjkMaxChars: NaN }),
    ).toThrow(/positive finite number/);
    expect(() =>
      buildMultilingualAutoDetectGuidelines('en', { latinMaxChars: Infinity }),
    ).toThrow(/positive finite number/);
    const fractionalGuide = buildMultilingualAutoDetectGuidelines('en', { cjkMaxChars: 120.9 });
    expect(fractionalGuide).toContain('<= 120 chars');

    expect(() =>
      buildMultilingualAutoDetectGuidelines('en', { cjkMaxChars: 0 }),
    ).toThrow(/positive finite number/);
    expect(() =>
      buildMultilingualAutoDetectGuidelines('en', { latinMaxChars: -5 }),
    ).toThrow(/positive finite number/);
    expect(() =>
      buildMultilingualAutoDetectGuidelines('en', { replyFieldName: '   ' }),
    ).toThrow(/replyFieldName must not be empty/);
  });
});
