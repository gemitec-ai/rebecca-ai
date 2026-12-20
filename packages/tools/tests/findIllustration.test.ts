import {
  createFindIllustrationTool,
  FIND_ILLUSTRATION_TOOL_DECLARATION,
  FIND_ILLUSTRATION_TOOL_NAME,
  type FindIllustrationCandidate,
  type IFindIllustrationProvider,
} from '../src/findIllustration';

describe('createFindIllustrationTool', () => {
  it('exposes the character-agnostic tool declaration and returns FOUND candidates', async () => {
    const mockCandidates: FindIllustrationCandidate[] = [
      { key: 'cand_1', caption: '屋外バスケットボールコートでシュートを打つシーン' },
      { key: 'cand_2', caption: '体育館でボールをドリブルするシーン' },
    ];
    const lookup = jest.fn(async () => mockCandidates);
    const tool = createFindIllustrationTool(lookup);

    expect(tool.declaration).toBe(FIND_ILLUSTRATION_TOOL_DECLARATION);
    expect(tool.declaration.name).toBe(FIND_ILLUSTRATION_TOOL_NAME);
    expect(tool.declaration.parameters.required).toEqual(['sceneQuery']);

    const result = await tool.execute({ sceneQuery: '  屋外バスケコートでシュート  ' });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('屋外バスケコートでシュート');
    expect(result).toEqual({
      status: 'FOUND',
      candidates: mockCandidates,
    });
  });

  it('caps exposed candidates strictly to 3 items', async () => {
    const tool = createFindIllustrationTool(async () => [
      { key: 'cand_1', caption: 'c1' },
      { key: 'cand_2', caption: 'c2' },
      { key: 'cand_3', caption: 'c3' },
      { key: 'cand_4', caption: 'c4' },
    ]);
    expect(await tool.execute({ sceneQuery: 'cafe' })).toEqual({
      status: 'FOUND',
      candidates: [
        { key: 'cand_1', caption: 'c1' },
        { key: 'cand_2', caption: 'c2' },
        { key: 'cand_3', caption: 'c3' },
      ],
    });
  });

  it('supports provider objects and returns NONE when no candidates match', async () => {
    const provider: IFindIllustrationProvider = {
      findCandidates: jest.fn(async () => []),
    };
    const tool = createFindIllustrationTool(provider);

    const result = await tool.execute({ sceneQuery: '夕暮れのバス車内' });
    expect(provider.findCandidates).toHaveBeenCalledWith('夕暮れのバス車内');
    expect(result).toEqual({ status: 'NONE', candidates: [] });
    expect(await tool.execute({ sceneQuery: '別クエリ' })).toEqual({
      status: 'ALREADY_SEARCHED',
      candidates: [],
    });
    expect(provider.findCandidates).toHaveBeenCalledTimes(1);
  });

  it('returns INVALID_QUERY without invoking provider on missing or whitespace-only sceneQuery', async () => {
    const lookup = jest.fn(async () => [{ key: 'cand_1', caption: 'unused' }]);
    const tool = createFindIllustrationTool(lookup);

    expect(await tool.execute(undefined)).toEqual({ status: 'INVALID_QUERY', candidates: [] });
    expect(await tool.execute({ sceneQuery: '   ' })).toEqual({
      status: 'INVALID_QUERY',
      candidates: [],
    });
    expect(await tool.execute({ sceneQuery: 42 })).toEqual({
      status: 'INVALID_QUERY',
      candidates: [],
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('enforces maxCalls=1 by default and returns cached candidates as ALREADY_SEARCHED', async () => {
    const cached: FindIllustrationCandidate[] = [
      { key: 'cand_1', caption: 'クリスマスの夜のサンタ衣装' },
    ];
    const lookup = jest.fn(async () => cached);
    const tool = createFindIllustrationTool(lookup);

    const first = await tool.execute({ sceneQuery: 'サンタ衣装' });
    const second = await tool.execute({ sceneQuery: 'クリスマスツリー' });

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ status: 'FOUND', candidates: cached });
    expect(second).toEqual({ status: 'ALREADY_SEARCHED', candidates: cached });
  });

  it('permits multiple calls when maxCalls is explicitly configured above 1', async () => {
    const lookup = jest
      .fn<Promise<FindIllustrationCandidate[]>, [string]>()
      .mockResolvedValueOnce([{ key: 'cand_1', caption: 'first' }])
      .mockResolvedValueOnce([{ key: 'cand_2', caption: 'second' }]);
    const tool = createFindIllustrationTool(lookup, { maxCalls: 2 });

    expect(await tool.execute({ sceneQuery: 'q1' })).toEqual({
      status: 'FOUND',
      candidates: [{ key: 'cand_1', caption: 'first' }],
    });
    expect(await tool.execute({ sceneQuery: 'q2' })).toEqual({
      status: 'FOUND',
      candidates: [{ key: 'cand_2', caption: 'second' }],
    });
    expect(await tool.execute({ sceneQuery: 'q3' })).toEqual({
      status: 'ALREADY_SEARCHED',
      candidates: [{ key: 'cand_2', caption: 'second' }],
    });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('throws fail-fast when maxCalls is not a positive safe integer', () => {
    expect(() => createFindIllustrationTool(async () => [], { maxCalls: 0 })).toThrow(
      'maxCalls must be a positive integer',
    );
    expect(() => createFindIllustrationTool(async () => [], { maxCalls: -2 })).toThrow(
      'maxCalls must be a positive integer',
    );
    expect(() => createFindIllustrationTool(async () => [], { maxCalls: 1.5 })).toThrow(
      'maxCalls must be a positive integer',
    );
    expect(() => createFindIllustrationTool(async () => [], { maxCalls: Number.NaN })).toThrow(
      'maxCalls must be a positive integer',
    );
    expect(() =>
      createFindIllustrationTool(async () => [], { maxCalls: Number.POSITIVE_INFINITY }),
    ).toThrow('maxCalls must be a positive integer');
    expect(() =>
      createFindIllustrationTool(async () => [], { maxCalls: Number.MAX_SAFE_INTEGER + 1 }),
    ).toThrow('maxCalls must be a positive integer');
  });

  it('awaits the in-flight lookup for concurrent duplicate calls and avoids caching rejections', async () => {
    const resolvedCandidates: FindIllustrationCandidate[] = [
      { key: 'cand_1', caption: '夕暮れのカフェテラス' },
    ];
    let resolveLookup!: (items: ReadonlyArray<FindIllustrationCandidate>) => void;
    const lookup = jest.fn(
      () =>
        new Promise<ReadonlyArray<FindIllustrationCandidate>>((resolve) => {
          resolveLookup = resolve;
        }),
    );
    const tool = createFindIllustrationTool(lookup);

    const call1 = tool.execute({ sceneQuery: 'カフェテラス' });
    const call2 = tool.execute({ sceneQuery: '夕暮れの喫茶店' });
    resolveLookup(resolvedCandidates);

    const [first, second] = await Promise.all([call1, call2]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ status: 'FOUND', candidates: resolvedCandidates });
    expect(second).toEqual({ status: 'ALREADY_SEARCHED', candidates: resolvedCandidates });

    const failingLookup = jest.fn(async () => {
      throw new Error('Vector store unavailable');
    });
    const failingTool = createFindIllustrationTool(failingLookup);
    const [fail1, fail2] = await Promise.allSettled([
      failingTool.execute({ sceneQuery: 'fail1' }),
      failingTool.execute({ sceneQuery: 'fail2' }),
    ]);
    expect(failingLookup).toHaveBeenCalledTimes(1);
    expect(fail1.status).toBe('rejected');
    expect(fail2.status).toBe('rejected');
    if (fail1.status === 'rejected') {
      expect(fail1.reason).toBeInstanceOf(Error);
      expect((fail1.reason as Error).message).toBe('Vector store unavailable');
    }
    if (fail2.status === 'rejected') {
      expect(fail2.reason).toBeInstanceOf(Error);
      expect((fail2.reason as Error).message).toBe('Vector store unavailable');
    }
    // Subsequent call after rejection returns empty ALREADY_SEARCHED without crashing.
    expect(await failingTool.execute({ sceneQuery: 'after-fail' })).toEqual({
      status: 'ALREADY_SEARCHED',
      candidates: [],
    });

    // Under maxCalls=2, a failing 2nd lookup must NOT clobber Call 1's cached candidates.
    const partialLookup = jest
      .fn<Promise<FindIllustrationCandidate[]>, [string]>()
      .mockResolvedValueOnce([{ key: 'cand_1', caption: 'valid cached scene' }])
      .mockRejectedValueOnce(new Error('Transient failure'));
    const partialTool = createFindIllustrationTool(partialLookup, { maxCalls: 2 });
    expect(await partialTool.execute({ sceneQuery: 'first' })).toEqual({
      status: 'FOUND',
      candidates: [{ key: 'cand_1', caption: 'valid cached scene' }],
    });
    await expect(partialTool.execute({ sceneQuery: 'second' })).rejects.toThrow(
      'Transient failure',
    );
    expect(await partialTool.execute({ sceneQuery: 'third' })).toEqual({
      status: 'ALREADY_SEARCHED',
      candidates: [{ key: 'cand_1', caption: 'valid cached scene' }],
    });
    expect(partialLookup).toHaveBeenCalledTimes(2);
  });
});
