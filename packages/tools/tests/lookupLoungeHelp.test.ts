import {
  createLookupLoungeHelpTool,
  LOOKUP_LOUNGE_HELP_TOOL_DECLARATION,
  LOOKUP_LOUNGE_HELP_TOOL_NAME,
  LOUNGE_HELP_CATEGORIES,
  type ILookupLoungeHelpProvider,
  type LoungeHelpEntryResult,
  type LoungeHelpUserSnapshot,
  type LookupLoungeHelpResponse,
} from '../src/lookupLoungeHelp';

const SAMPLE_SNAPSHOT: LoungeHelpUserSnapshot = {
  userTimezone: 'Asia/Tokyo',
  nextDailyResetAtLocal: '2026-12-31 00:00 JST',
  tier: 'FREE',
  status: 'ACTIVE',
  dailyTurnQuota: 3,
  dailyRemainingTurns: 2,
  purchasedRemainingTurns: 10,
};

function makeEntry(id: string, score = 0.9): LoungeHelpEntryResult {
  return {
    id,
    category: 'guidelines',
    title: `Title ${id}`,
    summary: `Summary ${id}`,
    authoritativeUrl: `https://example.com/guidelines#${id}`,
    score,
  };
}

describe('createLookupLoungeHelpTool', () => {
  it('exposes the character-agnostic tool declaration and returns FOUND entries with snapshot', async () => {
    const mockResponse: LookupLoungeHelpResponse = {
      entries: [makeEntry('e1', 0.92), makeEntry('e2', 0.85)],
      authoritativeUrl: 'https://example.com/guidelines#e1',
      userSnapshot: SAMPLE_SNAPSHOT,
    };
    const lookup = jest.fn(async () => mockResponse);
    const tool = createLookupLoungeHelpTool(lookup);

    expect(tool.declaration).toBe(LOOKUP_LOUNGE_HELP_TOOL_DECLARATION);
    expect(tool.declaration.name).toBe(LOOKUP_LOUNGE_HELP_TOOL_NAME);
    expect(tool.declaration.parameters.required).toEqual(['query']);
    expect(tool.declaration.parameters.properties.category.enum).toEqual([
      ...LOUNGE_HELP_CATEGORIES,
    ]);
    expect(LOUNGE_HELP_CATEGORIES).toEqual([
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
    ]);

    const result = await tool.execute({
      query: '  When does my quota reset?  ',
      category: ' QUOTA ',
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith({
      query: 'When does my quota reset?',
      category: 'quota',
    });
    expect(result).toEqual({
      status: 'FOUND',
      entries: mockResponse.entries,
      authoritativeUrl: 'https://example.com/guidelines#e1',
      userSnapshot: SAMPLE_SNAPSHOT,
    });
  });

  it('caps exposed entries strictly to 3 and falls back to top-1 authoritativeUrl', async () => {
    const tool = createLookupLoungeHelpTool(async () => ({
      entries: [makeEntry('e1'), makeEntry('e2'), makeEntry('e3'), makeEntry('e4')],
    }));
    const result = await tool.execute({ query: 'fan art', category: 'unknown-category' });
    expect(result).toEqual({
      status: 'FOUND',
      entries: [makeEntry('e1'), makeEntry('e2'), makeEntry('e3')],
      authoritativeUrl: 'https://example.com/guidelines#e1',
    });
  });

  it('supports provider objects, defaults missing category to all, and returns NONE on empty hits', async () => {
    const provider: ILookupLoungeHelpProvider = {
      lookup: jest.fn(async () => ({ entries: [] })),
    };
    const tool = createLookupLoungeHelpTool(provider);

    const first = await tool.execute({ query: 'unknown topic' });
    expect(provider.lookup).toHaveBeenCalledWith({ query: 'unknown topic', category: 'all' });
    expect(first).toEqual({ status: 'NONE', entries: [] });

    const second = await tool.execute({ query: 'retry' });
    expect(second).toEqual({ status: 'ALREADY_LOOKUP', entries: [] });
    expect(provider.lookup).toHaveBeenCalledTimes(1);
  });

  it('returns INVALID_QUERY without invoking provider on missing or blank query', async () => {
    const lookup = jest.fn(async () => ({ entries: [makeEntry('unused')] }));
    const tool = createLookupLoungeHelpTool(lookup);

    expect(await tool.execute(undefined)).toEqual({ status: 'INVALID_QUERY', entries: [] });
    expect(await tool.execute({ query: '   ' })).toEqual({ status: 'INVALID_QUERY', entries: [] });
    expect(await tool.execute({ query: 123 })).toEqual({ status: 'INVALID_QUERY', entries: [] });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('enforces maxCalls=1 by default, coalesces concurrent calls, and propagates upstream errors', async () => {
    const cached: LookupLoungeHelpResponse = {
      entries: [makeEntry('c1')],
      authoritativeUrl: 'https://example.com/guidelines#c1',
    };
    let resolveLookup!: (res: LookupLoungeHelpResponse) => void;
    const lookup = jest.fn(
      () =>
        new Promise<LookupLoungeHelpResponse>((resolve) => {
          resolveLookup = resolve;
        }),
    );
    const tool = createLookupLoungeHelpTool(lookup);

    const call1 = tool.execute({ query: 'first' });
    const call2 = tool.execute({ query: 'second' });
    resolveLookup(cached);

    const [first, second] = await Promise.all([call1, call2]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      status: 'FOUND',
      entries: cached.entries,
      authoritativeUrl: cached.authoritativeUrl,
    });
    expect(second).toEqual({
      status: 'ALREADY_LOOKUP',
      entries: cached.entries,
      authoritativeUrl: cached.authoritativeUrl,
    });

    const failingTool = createLookupLoungeHelpTool(async () => {
      throw new Error('Embedding upstream 503');
    });
    await expect(failingTool.execute({ query: 'rules' })).rejects.toThrow(
      'Embedding upstream 503',
    );
    expect(await failingTool.execute({ query: 'after-fail' })).toEqual({
      status: 'ALREADY_LOOKUP',
      entries: [],
    });
  });

  it('permits multiple calls when maxCalls > 1 and throws fail-fast on invalid maxCalls', async () => {
    expect(() =>
      createLookupLoungeHelpTool(async () => ({ entries: [] }), { maxCalls: 0 }),
    ).toThrow('maxCalls must be a positive integer');
    expect(() =>
      createLookupLoungeHelpTool(async () => ({ entries: [] }), { maxCalls: 1.5 }),
    ).toThrow('maxCalls must be a positive integer');
    expect(() =>
      createLookupLoungeHelpTool(async () => ({ entries: [] }), { maxCalls: Number.NaN }),
    ).toThrow('maxCalls must be a positive integer');

    const lookup = jest
      .fn<Promise<LookupLoungeHelpResponse>, [{ query: string; category: string }]>()
      .mockResolvedValueOnce({ entries: [makeEntry('m1')] })
      .mockResolvedValueOnce({ entries: [makeEntry('m2')] });
    const tool = createLookupLoungeHelpTool(lookup, { maxCalls: 2 });

    expect(await tool.execute({ query: 'q1' })).toEqual({
      status: 'FOUND',
      entries: [makeEntry('m1')],
      authoritativeUrl: 'https://example.com/guidelines#m1',
    });
    expect(await tool.execute({ query: 'q2' })).toEqual({
      status: 'FOUND',
      entries: [makeEntry('m2')],
      authoritativeUrl: 'https://example.com/guidelines#m2',
    });
    expect(await tool.execute({ query: 'q3' })).toEqual({
      status: 'ALREADY_LOOKUP',
      entries: [makeEntry('m2')],
      authoritativeUrl: 'https://example.com/guidelines#m2',
    });
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
