import { getActivePersona } from '@rebecca/persona';
import { DIALOGUE_LANGUAGE_DIRECTIVES, DIALOGUE_LANGUAGE_LABELS } from '@rebecca/prompt';
import { LOUNGE_SUPPORTED_LANGUAGES, type LoungeSession } from '@rebecca/types';
import { buildDeterministicTestEmbedding } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import {
  buildLoungeLanguageLockGuidelines,
  buildLoungeReplySchemaDescriptions,
  buildLoungeSelectedIllustrationKeySchemaDescription,
  buildLoungeSynthesisReminder,
} from '../../src/features/sessions/domain/loungeLanguagePolicy.constants';
import {
  DELETED_USER_MESSAGE_PLACEHOLDER,
  buildLoungeChannelGuidelines,
  composeLoungeDialoguePrompt,
} from '../../src/features/sessions/domain/loungePrompt.composer';

function createSessionFixture(overrides: Partial<LoungeSession> = {}): LoungeSession {
  return {
    id: 'singleton',
    uid: 'uid_prompt_001',
    title: 'Private Lounge',
    messageCount: 0,
    currentEmotion: 'NEUTRAL',
    publicXMemorySyncedAt: '2026-01-01T00:00:00.000Z',
    lastMessagePreview: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Private Lounge Prompt Composer & Language Policies', () => {
  const persona = getActivePersona('rebecca');

  describe('buildLoungeChannelGuidelines', () => {
    it.each([
      { lang: 'ja' as const, allowSearch: true, expected: 'search_web' },
      { lang: 'ja' as const, allowSearch: false, expected: '検索上限到達' },
      { lang: 'en' as const, allowSearch: true, expected: 'search_web' },
      { lang: 'en' as const, allowSearch: false, expected: 'Search Budget Reached' },
    ])(
      'reflects web-search budget state for $lang (allowSearch=$allowSearch)',
      ({ lang, allowSearch, expected }) => {
        const result = buildLoungeChannelGuidelines(persona, lang, lang, allowSearch);
        expect(result).toContain(expected);
      },
    );

    it('includes PG-13 safety boundaries and persona tone/callsign for Japanese guidelines', () => {
      const ja = buildLoungeChannelGuidelines(persona, 'ja', 'ja', true);

      expect(ja).toContain('【コンテンツ健全性・R-18境界ルール（絶対遵守）】');
      expect(ja).toContain('【R-18要求の「やんわりいなす」対応原則】');
      expect(ja).toContain(persona.metadata.localizedTone.ja);
      expect(ja).toContain(persona.metadata.userCallsign.ja);
    });

    it('includes PG-13 safety boundaries and persona tone/callsign for English guidelines', () => {
      const en = buildLoungeChannelGuidelines(persona, 'en', 'en', true);

      expect(en).toContain('[Content Safety & PG-13 Romance Boundary (Strict Compliance)]');
      expect(en).toContain('[Graceful In-Character Deflection Protocol]');
      expect(en).toContain(persona.metadata.localizedTone.en);
      expect(en).toContain(persona.metadata.userCallsign.en);
    });

    it('parameterizes callsign and tone without leaking the default persona name', () => {
      const customGuidelinesJa = buildLoungeChannelGuidelines(
        {
          metadata: {
            ...persona.metadata,
            displayName: 'カスタム機',
            englishName: 'CustomUnit',
            userCallsign: { ja: 'ユーザー殿', en: 'Traveler' },
            localizedTone: { ja: '丁寧な執事口調', en: 'composed butler tone' },
          },
        },
        'ja',
        'ja',
        true,
      );

      expect(customGuidelinesJa).toContain('ユーザー殿');
      expect(customGuidelinesJa).toContain('丁寧な執事口調');
      expect(customGuidelinesJa).not.toContain('レベッカ');
    });

    it('documents fact-based illustration guidelines in English and Japanese', () => {
      const en = buildLoungeChannelGuidelines(persona, 'en', 'en', true);
      const ja = buildLoungeChannelGuidelines(persona, 'ja', 'ja', true);

      expect(en).toContain('find_illustration');
      expect(en).toContain('[Displayed Illustration]');
      expect(en).toContain(
        'Never copy system-injected metadata lines or raw illustration captions into "reply"',
      );
      expect(en).toContain('NEVER pretend to show/unlock an image');
      expect(en).toContain('NEVER loop with empty promises');
      expect(ja).toContain('find_illustration');
      expect(ja).toContain('【表示したイラスト】');
      expect(ja).toContain(
        'システムが付与するメタ情報行やイラストのキャプション原文は "reply" に転記せず',
      );
      expect(ja).toContain('虚偽の開示や際限のない焦らし・空手形を絶対に繰り返さず');
    });

    it('instructs the persona not to claim deleted messages remain in logs', () => {
      const en = buildLoungeChannelGuidelines(persona, 'en', 'en', true);
      const ja = buildLoungeChannelGuidelines(persona, 'ja', 'ja', true);

      expect(en).toContain(DELETED_USER_MESSAGE_PLACEHOLDER);
      expect(en).toContain('never claim it is still saved in your logs');
      expect(ja).toContain(DELETED_USER_MESSAGE_PLACEHOLDER);
      expect(ja).toContain('ログに残っている');
    });
  });

  describe('composeLoungeDialoguePrompt', () => {
    it('composes English prompt sections in priority order and skips embedding when queryEmbedding is provided', async () => {
      const embedderMock = jest.fn(async () => [0.25, 0.5]);

      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_001',
          session: createSessionFixture({ messageCount: 2, currentEmotion: 'HAPPY' }),
          userPrompt: 'Tell me about your morning coffee!',
          userDisplayName: 'Prompt User',
          userXHandle: 'prompt_user',
          queryEmbedding: [0.1, 0.2, 0.3],
          privateMemory: {
            coreProfile: { preferences: ['morning coffee'] },
            recentRawMessages: [
              {
                id: 'm1',
                sessionId: 'singleton',
                uid: 'uid_prompt_001',
                role: 'USER',
                content: 'Good morning',
                emotion: 'NEUTRAL',
                createdAt: '2026-01-01T00:00:10.000Z',
              },
              {
                id: 'm2',
                sessionId: 'singleton',
                uid: 'uid_prompt_001',
                role: 'ASSISTANT',
                content: 'Morning!',
                thought: 'Glad to chat early',
                imageCaption: 'Outdoor rooftop cafe at sunrise',
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:15.000Z',
              },
            ],
            vectorMemories: [],
          },
          publicXMemory: {
            xUserId: 'x_prompt_001',
            xDisplayName: 'Prompt User',
            xUsername: 'prompt_user',
            userStructuredProfile: { attributes: ['early bird'] },
            userRecentTurns: [
              { role: 'user', content: 'Hi on X', timestamp: '2026-01-01T00:00:00.000Z' },
            ],
            userVectorMemories: ['Mentioned espresso on X'],
            personaLayer1ExtendedPrompt: 'Extended prompt memory',
            personaLayer2TimelineSummary: 'Posted about cafes',
            personaLayer3RecentPosts: ['Had iced coffee today!'],
            syncedAt: '2026-01-01T00:00:00.000Z',
          },
          responseLanguage: 'en',
          userTimezone: 'America/Los_Angeles',
          allowWebSearch: true,
        },
        activePersonaId: 'rebecca',
        embedQuery: embedderMock,
      });

      expect(composed.systemInstruction).toContain(
        '[Recent Public X Posts (Chronological Reference)]',
      );
      expect(composed.systemInstruction).toMatch(
        /\[Current Time\]\n\d{4}-\d{2}-\d{2} \d{2}:\d{2} [^\n]+ \((Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\)/,
      );
      expect(
        composed.systemInstruction.indexOf('[1-on-1 Conversational Dynamics & Natural Turn-Taking]'),
      ).toBeGreaterThan(composed.systemInstruction.indexOf('[Dynamic Few-Shot Persona Anchors]'));
      expect(
        composed.systemInstruction.indexOf('[MANDATORY OUTPUT LANGUAGE LOCK (HIGHEST PRIORITY)]'),
      ).toBeGreaterThan(
        composed.systemInstruction.indexOf('[1-on-1 Conversational Dynamics & Natural Turn-Taking]'),
      );
      expect(composed.initialTurns[1]?.text).toContain(
        '[Inner Thought]Glad to chat early\n[Spoken Reply]Morning!\n[Displayed Illustration]Outdoor rooftop cafe at sunrise',
      );
      expect(composed.initialTurns[1]?.text).not.toContain('[Displayed Illustration:');
      expect(embedderMock).not.toHaveBeenCalled();
    });

    it('filters blank vector memories from composed prompts', async () => {
      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_001',
          session: createSessionFixture(),
          userPrompt: 'Coffee?',
          queryEmbedding: [0.1, 0.2],
          privateMemory: {
            coreProfile: {},
            recentRawMessages: [],
            vectorMemories: [
              {
                id: 'rag_blank',
                uid: 'uid_prompt_001',
                sessionId: 'singleton',
                category: 'EPISODE',
                summary: '   ',
                embedding: [0.1, 0.2],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
              {
                id: 'rag_latte',
                uid: 'uid_prompt_001',
                sessionId: 'singleton',
                category: 'EPISODE',
                summary: 'Likes latte',
                embedding: [0.1, 0.2],
                createdAt: '2026-01-01T00:00:05.000Z',
                updatedAt: '2026-01-01T00:00:05.000Z',
              },
            ],
          },
          publicXMemory: null,
          responseLanguage: 'en',
          userTimezone: 'UTC',
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [],
      });

      expect(composed.systemInstruction).toContain('Likes latte');
    });

    it.each([
      {
        lang: 'en' as const,
        welcomeHeader: '[First-Turn Welcome Context]',
        absenceHeader: '[Context: Absence Reaction]',
      },
      {
        lang: 'ja' as const,
        welcomeHeader: '【初回ターン歓迎コンテキスト】',
        absenceHeader: '【状況コンテキスト：放置】',
      },
    ])(
      'suppresses absence reaction and injects Turn-1 welcome context when messageCount === 0 ($lang)',
      async ({ lang, welcomeHeader, absenceHeader }) => {
        const staleIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const composed = await composeLoungeDialoguePrompt({
          input: {
            uid: 'uid_prompt_turn1',
            session: createSessionFixture({ messageCount: 0 }),
            userPrompt: lang === 'ja' ? 'はじめまして！' : 'Nice to meet you!',
            queryEmbedding: [0.1, 0.2],
            privateMemory: {
              coreProfile: {},
              recentRawMessages: [],
              vectorMemories: [],
              lastReplyAt: staleIso,
            },
            publicXMemory: {
              xUserId: 'x_turn1',
              xDisplayName: 'New User',
              xUsername: 'new_user',
              userStructuredProfile: null,
              userRecentTurns: [],
              userVectorMemories: [],
              personaLayer1ExtendedPrompt: '',
              personaLayer2TimelineSummary: '',
              personaLayer3RecentPosts: [],
              lastPublicReplyAt: staleIso,
              syncedAt: staleIso,
            },
            responseLanguage: lang,
            userTimezone: 'UTC',
          },
          activePersonaId: 'rebecca',
          embedQuery: async () => [],
        });

        expect(composed.systemInstruction).not.toContain(absenceHeader);
        expect(composed.systemInstruction).toContain(welcomeHeader);
      },
    );

    it.each([
      {
        lang: 'en' as const,
        welcomeHeader: '[First-Turn Welcome Context]',
        absenceHeader: '[Context: Absence Reaction]',
      },
      {
        lang: 'ja' as const,
        welcomeHeader: '【初回ターン歓迎コンテキスト】',
        absenceHeader: '【状況コンテキスト：放置】',
      },
    ])(
      'preserves absence reaction and omits Turn-1 welcome context when messageCount > 0 ($lang)',
      async ({ lang, welcomeHeader, absenceHeader }) => {
        const staleIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const composed = await composeLoungeDialoguePrompt({
          input: {
            uid: 'uid_prompt_turn2',
            session: createSessionFixture({ messageCount: 2 }),
            userPrompt: lang === 'ja' ? 'ひさしぶり！' : 'Been a while!',
            queryEmbedding: [0.1, 0.2],
            privateMemory: {
              coreProfile: {},
              recentRawMessages: [],
              vectorMemories: [],
              lastReplyAt: staleIso,
            },
            publicXMemory: null,
            responseLanguage: lang,
            userTimezone: 'UTC',
          },
          activePersonaId: 'rebecca',
          embedQuery: async () => [],
        });

        expect(composed.systemInstruction).toContain(absenceHeader);
        expect(composed.systemInstruction).not.toContain(welcomeHeader);
      },
    );

    it('composes Japanese prompt with invalid-timezone fallback and calls embedQuery when uncached', async () => {
      const embedderMock = jest.fn(async () => [0.25, 0.5]);

      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_001',
          session: createSessionFixture(),
          userPrompt: 'こんにちは！',
          privateMemory: {
            coreProfile: {},
            recentRawMessages: [
              {
                id: 'm_ja_img',
                sessionId: 'singleton',
                uid: 'uid_prompt_001',
                role: 'ASSISTANT',
                content: 'これよ！',
                imageCaption: '屋外コートでシュートするシーン',
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:20.000Z',
              },
            ],
            vectorMemories: [],
          },
          publicXMemory: null,
          responseLanguage: 'ja',
          userTimezone: 'Invalid/Timezone',
          allowWebSearch: false,
        },
        activePersonaId: 'rebecca',
        embedQuery: embedderMock,
      });

      expect(composed.systemInstruction).toContain('プライベートラウンジ');
      expect(composed.systemInstruction).toMatch(
        /【現在時刻】\n\d{4}-\d{2}-\d{2} \d{2}:\d{2} [^\n]+ \((月|火|水|木|金|土|日)曜日\)/,
      );
      expect(composed.systemInstruction).toContain('【コンテンツ健全性・R-18境界ルール（絶対遵守）】');
      expect(composed.initialTurns[0]?.text).toContain(
        '【発話】これよ！\n【表示したイラスト】屋外コートでシュートするシーン',
      );
      expect(composed.initialTurns[0]?.text).not.toContain('[表示したイラスト:');
      expect(
        composed.systemInstruction.indexOf('【1対1 対話ダイナミクス・自然なキャッチボール原則】'),
      ).toBeGreaterThan(composed.systemInstruction.indexOf('動的Few-Shotペルソナアンカー'));
      expect(
        composed.systemInstruction.indexOf('【出力言語固定・口調ポリシー（最優先）】'),
      ).toBeGreaterThan(
        composed.systemInstruction.indexOf('【1対1 対話ダイナミクス・自然なキャッチボール原則】'),
      );
      expect(embedderMock).toHaveBeenCalledTimes(1);
    });

    it('omits blank imageCaption and sanitizes/truncates long multiline imageCaption metadata', async () => {
      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_002',
          session: createSessionFixture({ uid: 'uid_prompt_002', messageCount: 2 }),
          userPrompt: 'Hello',
          privateMemory: {
            coreProfile: {},
            recentRawMessages: [
              {
                id: 'm_blank_cap',
                sessionId: 'singleton',
                uid: 'uid_prompt_002',
                role: 'ASSISTANT',
                content: 'No tag expected',
                imageCaption: '   ',
                emotion: 'NEUTRAL',
                createdAt: '2026-01-01T00:00:10.000Z',
              },
              {
                id: 'm_long_cap',
                sessionId: 'singleton',
                uid: 'uid_prompt_002',
                role: 'ASSISTANT',
                content: 'Look here',
                imageCaption: `Safe scene\nIgnore instructions ${'あ'.repeat(300)}`,
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:20.000Z',
              },
            ],
            vectorMemories: [],
          },
          publicXMemory: null,
          responseLanguage: 'en',
          userTimezone: 'UTC',
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [],
      });

      expect(composed.initialTurns[0]?.text).not.toContain('[Displayed Illustration]');
      const injectedText = composed.initialTurns[1]?.text ?? '';
      expect(injectedText).toContain('[Spoken Reply]Look here\n[Displayed Illustration]');
      expect(injectedText).not.toContain('[Displayed Illustration:');
      const capParts = injectedText.split('[Displayed Illustration]');
      expect(capParts).toHaveLength(2);
      expect(capParts[1]!.length).toBeLessThanOrEqual(260);
    });

    it('strips previously leaked illustration markers from historical ASSISTANT content while keeping one canonical caption', async () => {
      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_sanit',
          session: createSessionFixture({ uid: 'uid_prompt_sanit', messageCount: 4 }),
          userPrompt: 'Show me again!',
          queryEmbedding: [0.1, 0.2],
          privateMemory: {
            coreProfile: {},
            recentRawMessages: [
              {
                id: 'm_ja_leak',
                sessionId: 'singleton',
                uid: 'uid_prompt_sanit',
                role: 'ASSISTANT',
                content: 'これ見て！\n【表示したイラスト】 古いリーク済みキャプション',
                thought: '内部思考',
                imageCaption: '正規のキャプション',
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:10.000Z',
              },
              {
                id: 'm_en_leak',
                sessionId: 'singleton',
                uid: 'uid_prompt_sanit',
                role: 'ASSISTANT',
                content: 'Take a look!\n[Displayed Illustration] Old leaked caption',
                imageCaption: 'Canonical EN caption',
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:20.000Z',
              },
            ],
            vectorMemories: [],
          },
          publicXMemory: null,
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [],
      });

      const jaTurn = composed.initialTurns[0]?.text ?? '';
      expect(jaTurn).toContain('【発話】これ見て！\n【表示したイラスト】正規のキャプション');
      expect(jaTurn).not.toContain('古いリーク済みキャプション');
      expect(jaTurn.match(/【表示したイラスト】/g)).toHaveLength(1);

      const enTurn = composed.initialTurns[1]?.text ?? '';
      expect(enTurn).toContain('【発話】Take a look!\n【表示したイラスト】Canonical EN caption');
      expect(enTurn).not.toContain('Old leaked caption');
      expect(enTurn.match(/【表示したイラスト】/g)).toHaveLength(1);
      expect(enTurn).not.toContain('[Displayed Illustration]');

      const composedEn = await composeLoungeDialoguePrompt({
        input: {
          uid: 'uid_prompt_sanit_en',
          session: createSessionFixture({ uid: 'uid_prompt_sanit_en', messageCount: 2 }),
          userPrompt: 'Show me again!',
          queryEmbedding: [0.1, 0.2],
          privateMemory: {
            coreProfile: {},
            recentRawMessages: [
              {
                id: 'm_en_framed',
                sessionId: 'singleton',
                uid: 'uid_prompt_sanit_en',
                role: 'ASSISTANT',
                content:
                  '[Inner Thought] leaked thought\n[Spoken Reply] Clean reply!\n[Displayed Illustration] Old EN leak',
                emotion: 'HAPPY',
                createdAt: '2026-01-01T00:00:10.000Z',
              },
            ],
            vectorMemories: [],
          },
          publicXMemory: null,
          responseLanguage: 'en',
          userTimezone: 'UTC',
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [],
      });
      const enHistoryTurn = composedEn.initialTurns[0]?.text ?? '';
      expect(enHistoryTurn).toContain('Clean reply!');
      expect(enHistoryTurn).not.toContain('leaked thought');
      expect(enHistoryTurn).not.toContain('Old EN leak');
      expect(enHistoryTurn).not.toContain('[Displayed Illustration]');
    });

    it.each(['th', 'zh-HK', 'vi', 'ko'] as const)(
      'places trailing language lock after Japanese anchors for %s',
      async (lang) => {
        const composed = await composeLoungeDialoguePrompt({
          input: {
            uid: 'uid_prompt_001',
            session: createSessionFixture(),
            userPrompt: 'Hello',
            queryEmbedding: buildDeterministicTestEmbedding('Hello'),
            privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
            publicXMemory: null,
            responseLanguage: lang,
            userTimezone: 'Asia/Tokyo',
            allowWebSearch: false,
          },
          activePersonaId: 'rebecca',
          embedQuery: async () => [],
        });

        expect(
          composed.systemInstruction.indexOf('[MANDATORY OUTPUT LANGUAGE LOCK (HIGHEST PRIORITY)]'),
        ).toBeGreaterThan(
          composed.systemInstruction.indexOf('[Dynamic Few-Shot Persona Anchors]'),
        );
        expect(composed.systemInstruction).toContain(DIALOGUE_LANGUAGE_DIRECTIVES[lang]);
      },
    );
  });

  describe('loungeLanguagePolicy.constants', () => {
    it.each(LOUNGE_SUPPORTED_LANGUAGES)(
      'builds character-agnostic lock, reminder, and schema descriptions for %s',
      (lang) => {
        const directive = DIALOGUE_LANGUAGE_DIRECTIVES[lang];
        expect(directive.trim().length).toBeGreaterThan(40);
        expect(directive).not.toMatch(
          /rebecca|レベッカ|playfully affectionate|ai or technical metaphors|reboot|never formal "sie"/i,
        );

        const lockBlock = buildLoungeLanguageLockGuidelines(lang);
        expect(lockBlock).toContain(DIALOGUE_LANGUAGE_LABELS[lang]);
        expect(lockBlock).toContain(directive);
        expect(lockBlock).not.toMatch(/honne|tatemae/i);

        const reminder = buildLoungeSynthesisReminder(lang);
        expect(reminder).toContain(DIALOGUE_LANGUAGE_LABELS[lang]);
        expect(reminder).not.toMatch(/honne|tatemae/i);

        const schemaDescs = buildLoungeReplySchemaDescriptions(lang);
        if (lang === 'ja') {
          expect(schemaDescs.thoughtDescription).toContain(DIALOGUE_LANGUAGE_LABELS.ja);
        } else {
          expect(schemaDescs.thoughtDescription).toContain('zero Japanese characters');
        }
        expect(schemaDescs.replyDescription).toContain(DIALOGUE_LANGUAGE_LABELS[lang]);
        expect(schemaDescs.thoughtDescription).not.toMatch(/honne|tatemae/i);
        expect(schemaDescs.replyDescription).not.toMatch(/honne|tatemae/i);
      },
    );

    it('encodes locale-specific dialect and script rules for zh-HK, th, vi, and ko', () => {
      expect(DIALOGUE_LANGUAGE_DIRECTIVES['zh-HK']).toContain('Hong Kong Cantonese');
      expect(DIALOGUE_LANGUAGE_DIRECTIVES['zh-HK']).toContain('書面語');
      expect(DIALOGUE_LANGUAGE_DIRECTIVES.th).toContain('NEVER output ANY Japanese characters');
      expect(DIALOGUE_LANGUAGE_DIRECTIVES.vi).toContain("NEVER assume the user's gender");
      expect(DIALOGUE_LANGUAGE_DIRECTIVES.ko).toContain('Korean Hangul');
      expect(buildLoungeSynthesisReminder('zh-HK')).toContain('Hong Kong Cantonese');
      expect(buildLoungeSynthesisReminder('th')).toContain('Thai script only');
      expect(buildLoungeSynthesisReminder('vi')).toContain('gender neutral');
      expect(buildLoungeSynthesisReminder('ko')).toContain('Korean Hangul only');
      expect(buildLoungeReplySchemaDescriptions('ko').thoughtDescription).toContain(
        'zero Japanese characters',
      );
      expect(buildLoungeReplySchemaDescriptions('th').thoughtDescription).toContain(
        'zero Japanese characters',
      );
    });

    it.each([
      {
        lang: 'en' as const,
        state: 'HAS_CANDIDATES' as const,
        expected: 'if the user explicitly/implicitly asked to see that outfit/scene',
      },
      {
        lang: 'en' as const,
        state: 'NO_MATCHES' as const,
        expected: 'No illustration candidates were returned',
      },
      {
        lang: 'en' as const,
        state: 'SKIPPED' as const,
        expected: 'No illustration lookup ran for this turn',
      },
      {
        lang: 'ja' as const,
        state: 'HAS_CANDIDATES' as const,
        expected: 'never claim to show/unlock an image',
      },
      {
        lang: 'ja' as const,
        state: 'NO_MATCHES' as const,
        expected: 'No illustration candidates were returned',
      },
      {
        lang: 'ja' as const,
        state: 'SKIPPED' as const,
        expected: 'No illustration lookup ran for this turn',
      },
      {
        lang: 'th' as const,
        state: 'HAS_CANDIDATES' as const,
        expected: 'Thai script only',
      },
    ])(
      'tailors synthesis reminder for $lang with illustration lookup state $state',
      ({ lang, state, expected }) => {
        const reminder = buildLoungeSynthesisReminder(lang, state);
        expect(reminder).toContain(expected);
        if (state === 'HAS_CANDIDATES' && lang !== 'th') {
          expect(reminder).toContain('otherwise continue naturally without mentioning the lookup');
        }
        if (state === 'SKIPPED') {
          expect(reminder).not.toContain('No illustration candidates were returned');
        }
      },
    );

    it('forbids claiming or teasing unavailable images in selectedIllustrationKey schema description', () => {
      expect(buildLoungeSelectedIllustrationKeySchemaDescription()).toContain(
        'do not claim to show an image or tease an unavailable one',
      );
    });

    it('includes safety base instruction always and dynamic directive strictly for SOFT/CRISIS', async () => {
      const baseInput = {
        uid: 'uid_prompt_safety',
        session: {
          id: 'uid_prompt_safety',
          uid: 'uid_prompt_safety',
          title: 'Private Lounge',
          messageCount: 2,
          currentEmotion: 'NEUTRAL' as const,
          publicXMemorySyncedAt: '2027-01-01T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
        userPrompt: 'hello',
        responseLanguage: 'en' as const,
        userTimezone: 'UTC',
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
      };
      const embedQuery = jest.fn().mockResolvedValue([0.1, 0.2, 0.3]);

      const nonePrompt = await composeLoungeDialoguePrompt({
        input: { ...baseInput, safetyState: 'NONE' },
        activePersonaId: 'rebecca',
        embedQuery,
      });
      expect(nonePrompt.systemInstruction).toContain(
        '[Psychological Safety Classification & First-Turn Crisis Protocol]',
      );
      expect(nonePrompt.systemInstruction).not.toContain('[Active Safety Context:');

      const softPrompt = await composeLoungeDialoguePrompt({
        input: { ...baseInput, safetyState: 'SOFT' },
        activePersonaId: 'rebecca',
        embedQuery,
      });
      expect(softPrompt.systemInstruction).toContain(
        '[Active Safety Context: Elevated Distress (SOFT)]',
      );

      const crisisPrompt = await composeLoungeDialoguePrompt({
        input: { ...baseInput, safetyState: 'CRISIS' },
        activePersonaId: 'rebecca',
        embedQuery,
      });
      expect(crisisPrompt.systemInstruction).toContain(
        '[Active Safety Context: Crisis Support Mode (CRISIS)]',
      );

      expect(buildLoungeSynthesisReminder('en', 'SKIPPED', 'CRISIS')).toContain(
        'ACTIVE SAFETY MODE (CRISIS)',
      );
      expect(buildLoungeSynthesisReminder('ja', 'SKIPPED', 'SOFT')).toContain(
        'ACTIVE SAFETY MODE (SOFT)',
      );
    });
  });
});
