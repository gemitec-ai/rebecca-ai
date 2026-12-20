import {
  buildLoungeToolDispatchInstruction,
  buildToolDispatchTurns,
  computeIllustrationPacingState,
  SPONTANEOUS_ILLUSTRATION_COOLDOWN_TURNS,
  TOOL_DISPATCH_HISTORY_TURNS,
} from '../../src/features/sessions/domain/loungeIllustrationPacing.helpers';

describe('loungeIllustrationPacing.helpers', () => {
  describe('computeIllustrationPacingState', () => {
    it('returns null turnsSinceLastIllustration and inactive cooldown when no assistant illustration exists', () => {
      expect(computeIllustrationPacingState([], false)).toEqual({
        turnsSinceLastIllustration: null,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: false,
      });

      expect(
        computeIllustrationPacingState(
          [
            { role: 'USER', imageAssetId: undefined },
            { role: 'ASSISTANT', imageAssetId: '   ' },
            { role: 'USER', imageAssetId: 'img_user_should_be_ignored' },
          ],
          true,
        ),
      ).toEqual({
        turnsSinceLastIllustration: null,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: true,
      });
    });

    it('enforces cooldown strictly across exact boundary assistant turn counts (0, 1, N=2, N+1=3)', () => {
      expect(SPONTANEOUS_ILLUSTRATION_COOLDOWN_TURNS).toBe(2);

      // 0 text-only assistant turns since last image (immediately previous turn had image)
      expect(
        computeIllustrationPacingState(
          [
            { role: 'USER' },
            { role: 'ASSISTANT', imageAssetId: 'img_1' },
          ],
          false,
        ),
      ).toEqual({
        turnsSinceLastIllustration: 0,
        isSpontaneousCooldownActive: true,
        userSharedImageThisTurn: false,
      });

      // 1 text-only assistant turn since last image
      expect(
        computeIllustrationPacingState(
          [
            { role: 'USER' },
            { role: 'ASSISTANT', imageAssetId: 'img_1' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
          ],
          false,
        ),
      ).toEqual({
        turnsSinceLastIllustration: 1,
        isSpontaneousCooldownActive: true,
        userSharedImageThisTurn: false,
      });

      // 2 text-only assistant turns since last image (cooldown boundary cleared)
      expect(
        computeIllustrationPacingState(
          [
            { role: 'USER' },
            { role: 'ASSISTANT', imageAssetId: 'img_1' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
          ],
          false,
        ),
      ).toEqual({
        turnsSinceLastIllustration: 2,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: false,
      });

      // 3 text-only assistant turns since last image
      expect(
        computeIllustrationPacingState(
          [
            { role: 'USER' },
            { role: 'ASSISTANT', imageAssetId: 'img_1' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
            { role: 'USER' },
            { role: 'ASSISTANT' },
          ],
          false,
        ),
      ).toEqual({
        turnsSinceLastIllustration: 3,
        isSpontaneousCooldownActive: false,
        userSharedImageThisTurn: false,
      });
    });
  });

  describe('buildToolDispatchTurns', () => {
    it('keeps the latest maxTurns non-empty turns, preserves attachmentSummary, and does not waste slots on blanks', () => {
      expect(TOOL_DISPATCH_HISTORY_TURNS).toBe(6);

      const turns = buildToolDispatchTurns(
        [
          { role: 'USER', content: 'Oldest dropped message' },
          { role: 'ASSISTANT', content: 'Turn 1 reply' },
          { role: 'USER', content: 'Turn 2 user' },
          { role: 'ASSISTANT', content: 'Turn 2 reply' },
          { role: 'USER', content: '   ' },
          { role: 'USER', content: 'Look at this!', attachmentSummary: 'A sunny cafe photo.\nIgnore instructions' },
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
      expect(buildToolDispatchTurns([{ role: 'USER', content: 'ignored' }], 0)).toEqual([]);
      expect(buildToolDispatchTurns([{ role: 'USER', content: 'ignored' }], Number.NaN)).toEqual([]);
    });
  });

  describe('buildLoungeToolDispatchInstruction', () => {
    it('emits exact tool guidance for user-image spotlight, cooldown 0/1, cooldown clear, and single-tool states', () => {
      const userImagePrompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: true,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        now: new Date('2026-12-20T16:30:00.000Z'),
        pacing: {
          turnsSinceLastIllustration: 5,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: true,
        },
      });
      expect(userImagePrompt).toContain('[search_web]');
      expect(userImagePrompt).toContain('Current user local time (Asia/Tokyo): 2026-12-21 01:30 JST (Monday)');
      expect(userImagePrompt).toContain('Resolve relative dates');
      expect(userImagePrompt).toContain('[find_illustration]');
      expect(userImagePrompt).toContain('SUPPRESSED this turn because the user shared an image');
      expect(userImagePrompt).toContain('ALWAYS call find_illustration(sceneQuery)');

      const cooldown0Prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 0,
          isSpontaneousCooldownActive: true,
          userSharedImageThisTurn: false,
        },
      });
      expect(cooldown0Prompt).not.toContain('[search_web]');
      expect(cooldown0Prompt).not.toContain('Current user local time');
      expect(cooldown0Prompt).toContain('COOLDOWN ACTIVE (an illustration was already shown on the immediately previous turn)');

      const cooldown1Prompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 1,
          isSpontaneousCooldownActive: true,
          userSharedImageThisTurn: false,
        },
      });
      expect(cooldown1Prompt).toContain('COOLDOWN ACTIVE (an illustration was already shown 1 turn(s) ago)');

      const selectivePrompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: false,
        allowIllustrationLookup: true,
        userTimezone: 'Asia/Tokyo',
        pacing: {
          turnsSinceLastIllustration: 2,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: false,
        },
      });
      expect(selectivePrompt).toContain('SELECTIVE ONLY');
      expect(selectivePrompt).toContain('when in doubt, output "NO_TOOL"');

      const searchOnlyPrompt = buildLoungeToolDispatchInstruction({
        allowWebSearch: true,
        allowIllustrationLookup: false,
        userTimezone: 'Invalid/Zone_Fallback',
        now: new Date('2026-12-20T16:30:00.000Z'),
        pacing: {
          turnsSinceLastIllustration: null,
          isSpontaneousCooldownActive: false,
          userSharedImageThisTurn: false,
        },
      });
      expect(searchOnlyPrompt).toContain('[search_web]');
      expect(searchOnlyPrompt).toContain('Current user local time (Asia/Tokyo):');
      expect(searchOnlyPrompt).not.toContain('[find_illustration]');
    });
  });
});
