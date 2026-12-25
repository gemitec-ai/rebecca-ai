import {
  BOT_ILLUSTRATION_CANDIDATE_LIMIT,
  buildIllustrationToolGuidance,
  createBotIllustrationLookup,
} from '../../../src/core/illustrationLookup.helpers';
import { logger } from '../../../src/utils/logger';
import { createMockDeps } from './testUtils';

describe('createBotIllustrationLookup', () => {
  beforeEach(() => {
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('embeds trimmed sceneQuery and returns up to 3 candidates from Firestore vector search', async () => {
    const deps = createMockDeps();
    const candidates = [
      { id: 'img_1', url: 'gs://bucket/1.png', caption: '屋外カフェ', lastUsedAt: null, useCount: 0 },
      { id: 'img_2', url: 'gs://bucket/2.png', caption: 'テラス席', lastUsedAt: null, useCount: 1 },
    ];
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockResolvedValueOnce([0.1, 0.2, 0.3]);
    (deps.assetRepo.findImagesByVector as jest.Mock).mockResolvedValueOnce(candidates);

    const lookup = createBotIllustrationLookup(deps);
    const result = await lookup('  屋外カフェでリラックス  ');

    expect(deps.geminiEmbedding.generateEmbedding).toHaveBeenCalledWith('屋外カフェでリラックス');
    expect(deps.assetRepo.findImagesByVector).toHaveBeenCalledWith(
      [0.1, 0.2, 0.3],
      undefined,
      BOT_ILLUSTRATION_CANDIDATE_LIMIT,
    );
    expect(result).toEqual(candidates);
  });

  it('returns empty array without calling embedding or Firestore on blank sceneQuery', async () => {
    const deps = createMockDeps();
    const lookup = createBotIllustrationLookup(deps);

    expect(await lookup('   ')).toEqual([]);
    expect(deps.geminiEmbedding.generateEmbedding).not.toHaveBeenCalled();
    expect(deps.assetRepo.findImagesByVector).not.toHaveBeenCalled();
  });

  it('returns empty array and warns when embedding generation returns empty vector', async () => {
    const deps = createMockDeps();
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockResolvedValueOnce([]);

    const lookup = createBotIllustrationLookup(deps);
    expect(await lookup('星空の屋上')).toEqual([]);
    expect(deps.assetRepo.findImagesByVector).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Empty embedding for sceneQuery'),
    );
  });

  it('returns empty array when Firestore vector search finds no matching candidates', async () => {
    const deps = createMockDeps();
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockResolvedValueOnce([0.2, 0.3]);
    (deps.assetRepo.findImagesByVector as jest.Mock).mockResolvedValueOnce([]);

    const lookup = createBotIllustrationLookup(deps);
    expect(await lookup('雪景色')).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('isolates upstream 429 warning cleanly with structured WARNING context and returns empty array', async () => {
    const deps = createMockDeps();
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockRejectedValueOnce({
      status: 429,
      message: 'Quota exceeded\nretry later',
    });

    const lookup = createBotIllustrationLookup(deps);
    expect(await lookup('花火と浴衣')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[IllustrationLookup] Optional illustration lookup skipped due to upstream warning',
      { statusCode: 429, error: 'Quota exceeded retry later' },
    );
  });

  it('isolates upstream 5xx error cleanly as WARNING and returns empty array', async () => {
    const deps = createMockDeps();
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockResolvedValueOnce([0.4, 0.5]);
    (deps.assetRepo.findImagesByVector as jest.Mock).mockRejectedValueOnce({
      status: 503,
      message: 'Service unavailable',
    });

    const lookup = createBotIllustrationLookup(deps);
    expect(await lookup('ギター演奏')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[IllustrationLookup] Optional illustration lookup failed; returning no candidates',
      { statusCode: 503, error: 'Service unavailable' },
    );
  });

  it('isolates unexpected Firestore error cleanly as WARNING and returns empty array', async () => {
    const deps = createMockDeps();
    (deps.geminiEmbedding.generateEmbedding as jest.Mock).mockResolvedValueOnce([0.4, 0.5]);
    (deps.assetRepo.findImagesByVector as jest.Mock).mockRejectedValueOnce(
      new Error('Firestore temporarily unavailable'),
    );

    const lookup = createBotIllustrationLookup(deps);
    expect(await lookup('ギター演奏')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[IllustrationLookup] Optional illustration lookup failed; returning no candidates',
      { error: 'Firestore temporarily unavailable' },
    );
  });

  it('provides localized character-agnostic guidance referencing find_illustration and selectedIllustrationKey', () => {
    const ja = buildIllustrationToolGuidance('ja');
    const en = buildIllustrationToolGuidance('en');
    expect(ja).toContain('find_illustration(sceneQuery)');
    expect(ja).toContain('selectedIllustrationKey');
    expect(en).toContain('find_illustration(sceneQuery)');
    expect(en).toContain('selectedIllustrationKey');
  });
});
