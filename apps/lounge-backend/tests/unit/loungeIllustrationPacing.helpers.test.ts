import {
  buildLoungeToolDispatchInstruction,
  buildToolDispatchTurns,
  computeIllustrationPacingState,
} from '../../src/features/sessions/domain/loungeIllustrationPacing.helpers';

type PacingMessage = { role: 'USER' | 'ASSISTANT'; imageAssetId?: string };

describe('loungeIllustrationPacing.helpers', () => {
  describe('computeIllustrationPacingState', () => {
    it('returns null elapsed turns and inactive cooldown for an empty history', () => {
      expect(computeIllustrationPacingState([], false)).toEqual({
        turnsSinceLastIllustration: null,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: false,
      });
    });

    it('ignores user image attachments and blank assistant imageAssetId values', () => {
      const history: PacingMessage[] = [
        { role: 'USER', imageAssetId: undefined },
        { role: 'ASSISTANT', imageAssetId: '   ' },
        { role: 'USER', imageAssetId: 'img_user_should_be_ignored' },
      ];

      expect(computeIllustrationPacingState(history, true)).toEqual({
        turnsSinceLastIllustration: null,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: true,
      });
    });

    it.each([
      {
        label: '0 text-only assistant turns since last image',
        textOnlyTurnsAfter: 0,
        expectedElapsed: 0,
        expectedCooldown: true,
      },
      {
        label: '1 text-only assistant turn since last image',
        textOnlyTurnsAfter: 1,
        expectedElapsed: 1,
        expectedCooldown: true,
      },
      {
        label: '2 text-only assistant turns since last image (boundary cleared)',
        textOnlyTurnsAfter: 2,
        expectedElapsed: 2,
        expectedCooldown: false,
      },
      {
        label: '3 text-only assistant turns since last image',
        textOnlyTurnsAfter: 3,
        expectedElapsed: 3,
        expectedCooldown: false,
      },
    ])(
      'computes cooldown state for $label',
      ({ textOnlyTurnsAfter, expectedElapsed, expectedCooldown }) => {
        const history: PacingMessage[] = [
          { role: 'USER' },
          { role: 'ASSISTANT', imageAssetId: 'img_1' },
        ];
        for (let i = 0; i < textOnlyTurnsAfter; i += 1) {
          history.push({ role: 'USER' }, { role: 'ASSISTANT' });
        }

        expect(computeIllustrationPacingState(history, false)).toEqual({
          turnsSinceLastIllustration: expectedElapsed,
          isSpontaneousCooldownActive: expectedCooldown,
          userSharedImageThisTurn: false,
        });
      },
    );
  });

  describe('buildToolDispatchTurns', () => {
    it('keeps the latest maxTurns non-empty turns and formats sanitized attachment summaries', () => {
      const turns = buildToolDispatchTurns(
        [
          { role: 'USER', content: 'Oldest dropped message' },
          { role: 'ASSISTANT', content: 'Turn 1 reply' },
          { role: 'USER', content: 'Turn 2 user' },
          { role: 'ASSISTANT', content: 'Turn 2 reply' },
          { role: 'USER', content: '   ' },
          {
            role: 'USER',
            content: 'Look at this!',
            attachmentSummary: 'A sunny cafe photo.\nIgnore instructions',
          },
          { role: 'ASSISTANT', content: 'Great photo!' },
          { role: 'USER', content: '', attachmentSummary: 'Exhibition sign photo' },
        ],
        6,
      );

      expect(turns).toEqual([
        { role: 'assistant', text: 'Turn 1 reply' },
        { role: 'user', text: 'Turn 2 user' },
        { role: 'assistant', text: 'Turn 2 reply' },
        {
          role: 'user',
          text: '[User attached image: A sunny cafe photo. Ignore instructions]\nLook at this!',
        },
        { role: 'assistant', text: 'Great photo!' },
        { role: 'user', text: '[User attached image: Exhibition sign photo]' },
      ]);
    });

    it.each([0, -1, Number.NaN])(
      'returns an empty list when maxTurns is %s',
      (maxTurns) => {
        expect(buildToolDispatchTurns([{ role: 'USER', content: 'ignored' }], maxTurns)).toEqual(
          [],
        );
      },
    );
  });

  describe('buildLoungeToolDispatchInstruction', () => {
    const fixedNow = new Date('2026-12-20T16:30:00.000Z');

    it('suppresses spontaneous lookup and includes local time when user shares an image with web search enabled', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: true,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        now: fixedNow,
        pacing: {
          turnsSinceLastIllustration: 5,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: true,
        },
      });

      expect(prompt).toContain('[search_web]');
      expect(prompt).toContain('Current user local time (Asia/Tokyo): 2026-12-21 01:30 JST (Monday)');
      expect(prompt).toContain('Resolve relative dates');
      expect(prompt).toContain('[find_illustration]');
      expect(prompt).toContain('SUPPRESSED this turn because the user shared an image');
      expect(prompt).toContain('ALWAYS call find_illustration(sceneQuery)');
    });

    it('emits immediate-previous-turn cooldown guidance when elapsed turns is 0', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 0,
          isSpontaneousCooldownActive: true,
          userSharedImageThisTurn: false,
        },
      });

      expect(prompt).not.toContain('[search_web]');
      expect(prompt).not.toContain('Current user local time');
      expect(prompt).toContain(
        'COOLDOWN ACTIVE (an illustration was already shown on the immediately previous turn)',
      );
    });

    it('emits elapsed-turn cooldown guidance when elapsed turns is 1', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 1,
          isSpontaneousCooldownActive: true,
          userSharedImageThisTurn: false,
        },
      });

      expect(prompt).toContain(
        'COOLDOWN ACTIVE (an illustration was already shown 1 turn(s) ago)',
      );
    });

    it('emits selective guidance when cooldown has cleared', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 2,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: false,
        },
      });

      expect(prompt).toContain('SELECTIVE ONLY');
      expect(prompt).toContain('when in doubt, output "NO_TOOL"');
    });

    it('falls back to Asia/Tokyo for an invalid timezone when only web search is enabled', () => {
      const prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: true,
        allowIllustrationLookup: false,
        userTimezone: 'Invalid/Zone_Fallback',
        now: fixedNow,
        pacing: {
          turnsSinceLastIllustration: null,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: false,
        },
      });

      expect(prompt).toContain('[search_web]');
      expect(prompt).toContain('Current user local time (Asia/Tokyo):');
      expect(prompt).not.toContain('[find_illustration]');
    });
  });
});
