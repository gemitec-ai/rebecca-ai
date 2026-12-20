import type { ConversationLogEntry } from '@rebecca/types';
import {
  createTurnPair,
  formatHistoryWithInnerThought,
  formatTurnWithInnerThought,
  formatZonedDateTime,
  getWorkingMemory,
  IMemoryEpisodicStore,
  saveInteraction,
} from '../src';

describe('workingMemory and Tatemae/Honne reconstruction', () => {
  describe('getWorkingMemory', () => {
    it('returns empty array for undefined, empty buffer, or non-positive/non-finite limits', () => {
      const sample: ConversationLogEntry[] = [
        { role: 'user', content: 'hi' },
        { role: 'model', content: 'hello' },
      ];
      expect(getWorkingMemory(undefined)).toEqual([]);
      expect(getWorkingMemory([])).toEqual([]);
      expect(getWorkingMemory(sample, 0)).toEqual([]);
      expect(getWorkingMemory(sample, -2)).toEqual([]);
      expect(getWorkingMemory(sample, Number.NaN)).toEqual([]);
      expect(getWorkingMemory(sample, Number.POSITIVE_INFINITY)).toEqual([]);
      expect(getWorkingMemory(sample, 0.5)).toEqual([]);
    });

    it('slices exact trailing 2 * limit entries across boundary sizes', () => {
      const entries: ConversationLogEntry[] = Array.from({ length: 24 }, (_, idx) => ({
        role: idx % 2 === 0 ? 'user' : 'model',
        content: `turn-${idx}`,
      }));

      expect(getWorkingMemory(entries, 10)).toHaveLength(20);
      expect(getWorkingMemory(entries, 10)[0]?.content).toBe('turn-4');
      expect(getWorkingMemory(entries, 10)[19]?.content).toBe('turn-23');
      expect(getWorkingMemory(entries, 1)).toEqual(entries.slice(-2));
      expect(getWorkingMemory(entries, 20)).toEqual(entries);
    });
  });

  describe('createTurnPair and saveInteraction', () => {
    it('omits thought field when absent or whitespace-only', () => {
      const [userEntry, modelWithoutThought] = createTurnPair('hi', 'hello', '   ', '2026-01-01T00:00:00.000Z');
      expect(userEntry).toEqual({
        role: 'user',
        content: 'hi',
        timestamp: '2026-01-01T00:00:00.000Z',
      });
      expect(modelWithoutThought).toEqual({
        role: 'model',
        content: 'hello',
        timestamp: '2026-01-01T00:00:00.000Z',
      });
      expect('thought' in modelWithoutThought).toBe(false);
    });

    it('preserves thought on model entry and persists sequentially via store', async () => {
      const appended: Array<{ userId: string; log: ConversationLogEntry }> = [];
      const store: IMemoryEpisodicStore = {
        appendEpisodicBuffer: async (userId, log) => {
          appended.push({ userId, log });
        },
      };

      const fixedNow = new Date('2026-05-01T12:00:00.000Z');
      await saveInteraction(store, 'user_001', 'Good morning', 'Hey there!', 'So glad they said hi', fixedNow);

      expect(appended).toEqual([
        {
          userId: 'user_001',
          log: { role: 'user', content: 'Good morning', timestamp: '2026-05-01T12:00:00.000Z' },
        },
        {
          userId: 'user_001',
          log: {
            role: 'model',
            content: 'Hey there!',
            thought: 'So glad they said hi',
            timestamp: '2026-05-01T12:00:00.000Z',
          },
        },
      ]);
    });

    it('fails fast when userId is blank', async () => {
      const store: IMemoryEpisodicStore = {
        appendEpisodicBuffer: jest.fn(),
      };
      await expect(saveInteraction(store, '   ', 'hi', 'hey')).rejects.toThrow(
        'Cannot save interaction: userId must be a non-empty string',
      );
      expect(store.appendEpisodicBuffer).not.toHaveBeenCalled();
    });

    it('propagates persistence failures without swallowing errors', async () => {
      const store: IMemoryEpisodicStore = {
        appendEpisodicBuffer: jest.fn().mockRejectedValue(new Error('firestore unavailable')),
      };
      await expect(saveInteraction(store, 'user_001', 'hi', 'hey')).rejects.toThrow('firestore unavailable');
    });
  });

  describe('formatTurnWithInnerThought and formatHistoryWithInnerThought', () => {
    it('formats model turns with Tatemae/Honne structure and timestamp prefix', () => {
      const turns: ConversationLogEntry[] = [
        { role: 'user', content: 'How are you?', timestamp: '2026-05-01T00:00:00.000Z' },
        {
          role: 'model',
          content: 'Doing great!',
          thought: 'Actually thrilled they asked.',
          timestamp: '2026-05-01T00:01:00.000Z',
        },
        { role: 'model', content: 'Still here.' },
      ];

      const formatted = formatHistoryWithInnerThought(turns, 'UTC');
      expect(formatted).toHaveLength(3);
      expect(formatted[0]?.role).toBe('user');
      expect(formatted[0]?.text).toBe('[2026-05-01 00:00 UTC (金曜日)] How are you?');
      expect(formatted[1]?.role).toBe('model');
      expect(formatted[1]?.text).toContain('【思考・本音】Actually thrilled they asked.\n【発話】Doing great!');
      expect(formatted[2]).toEqual({ role: 'model', text: 'Still here.' });

      const formattedEn = formatHistoryWithInnerThought(turns, 'UTC', 'en');
      expect(formattedEn[0]?.text).toBe('[2026-05-01 00:00 UTC (Friday)] How are you?');
      expect(formattedEn[1]?.text).toContain('[Inner Thought]Actually thrilled they asked.\n[Spoken Reply]Doing great!');
    });

    it('omits timestamp prefix cleanly when timestamp is invalid and ignores whitespace-only thoughts', () => {
      const turned = formatTurnWithInnerThought({ role: 'user', content: 'ping', timestamp: 'bad-ts' }, 'UTC');
      expect(turned).toEqual({ role: 'user', text: 'ping' });

      const blankThoughtModel = formatTurnWithInnerThought({ role: 'model', content: 'pong', thought: '   \n\t ' }, 'UTC');
      expect(blankThoughtModel).toEqual({ role: 'model', text: 'pong' });
    });

    it('renders displayedIllustrationCaption as a sibling metadata line outside spoken reply', () => {
      const withThought = formatTurnWithInnerThought(
        {
          role: 'model',
          content: 'こちらよ！',
          thought: 'お気に入りの一枚を見せよう',
          displayedIllustrationCaption: '青空の下のテニスコート',
          timestamp: '2026-05-01T00:01:00.000Z',
        },
        'UTC',
        'ja',
      );
      expect(withThought).toEqual({
        role: 'model',
        text: '[2026-05-01 00:01 UTC (金曜日)] 【思考・本音】お気に入りの一枚を見せよう\n【発話】こちらよ！\n【表示したイラスト】青空の下のテニスコート',
      });

      const withThoughtEn = formatTurnWithInnerThought(
        {
          role: 'model',
          content: 'Here it is!',
          thought: 'Sharing this one',
          displayedIllustrationCaption: 'Sunny tennis court',
        },
        'UTC',
        'en',
      );
      expect(withThoughtEn).toEqual({
        role: 'model',
        text: '[Inner Thought]Sharing this one\n[Spoken Reply]Here it is!\n[Displayed Illustration]Sunny tennis court',
      });

      const captionOnly = formatTurnWithInnerThought(
        {
          role: 'model',
          content: 'Look!',
          displayedIllustrationCaption: 'Rooftop cafe',
        },
        'UTC',
        'en',
      );
      expect(captionOnly).toEqual({
        role: 'model',
        text: '[Spoken Reply]Look!\n[Displayed Illustration]Rooftop cafe',
      });

      const captionNoContent = formatTurnWithInnerThought(
        {
          role: 'model',
          content: '',
          displayedIllustrationCaption: '屋外コートでシュート',
        },
        'UTC',
        'ja',
      );
      expect(captionNoContent).toEqual({
        role: 'model',
        text: '【表示したイラスト】屋外コートでシュート',
      });

      const blankCaption = formatTurnWithInnerThought(
        {
          role: 'model',
          content: 'Still here.',
          displayedIllustrationCaption: '   \n\t  ',
        },
        'UTC',
        'ja',
      );
      expect(blankCaption).toEqual({
        role: 'model',
        text: 'Still here.',
      });
    });

    it('throws RangeError when given an invalid IANA timezone for a valid timestamp', () => {
      const turn: ConversationLogEntry = { role: 'user', content: 'ping', timestamp: '2026-05-01T00:00:00.000Z' };
      expect(() => formatTurnWithInnerThought(turn, 'Invalid/Timezone_XYZ')).toThrow(RangeError);
      expect(() => formatHistoryWithInnerThought([turn], 'Invalid/Timezone_XYZ')).toThrow(RangeError);
    });

    it('formats zoned date-time with localized weekday cleanly via formatZonedDateTime', () => {
      expect(formatZonedDateTime(undefined)).toBe('');
      expect(formatZonedDateTime(null)).toBe('');
      expect(formatZonedDateTime('')).toBe('');
      expect(formatZonedDateTime('bad-date')).toBe('');
      expect(formatZonedDateTime('2026-12-07T23:30:00.000Z')).toBe('2026-12-08 08:30 JST (火曜日)');
      expect(formatZonedDateTime(new Date('2026-12-07T23:30:00.000Z'), 'UTC', 'en')).toBe(
        '2026-12-07 23:30 UTC (Monday)',
      );
      expect(() => formatZonedDateTime('2026-12-07T23:30:00.000Z', 'Invalid/Timezone_XYZ')).toThrow(RangeError);
    });
  });
});
