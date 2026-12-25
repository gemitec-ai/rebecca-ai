import { UpstreamApiError } from '@rebecca/types';
import { SelfReflectionUseCase } from '../../src/features/self-reflection/usecase';
import { SelfReflectionController } from '../../src/features/self-reflection/controller';
import { createSelfReflectionModule } from '../../src/features/self-reflection';
import { createMockDeps } from './core/testUtils';

describe('SelfReflection Feature Tests', () => {
  let deps: any;

  beforeEach(() => {
    jest.clearAllMocks();
    deps = createMockDeps();
    deps.persona = {
      metadata: {
        displayName: 'レベッカ',
      },
    };
  });

  describe('SelfReflectionUseCase', () => {
    it('should skip summarization when no recent timeline posts are found', async () => {
      deps.timelineRepo.getRecentTimelinePosts.mockResolvedValue([]);

      const useCase = new SelfReflectionUseCase(deps, { postLimit: 20 });
      const result = await useCase.execute();

      expect(result.status).toBe('skipped');
      expect(result.reason).toBe('no_recent_activities');
      expect(result.postsCount).toBe(0);
      expect(deps.geminiMemory.generateTimelineSummary).not.toHaveBeenCalled();
      expect(deps.timelineRepo.saveTimelineSummary).not.toHaveBeenCalled();
    });

    it('should generate timeline summary, format prompt with previous summary and posts, and persist to firestore', async () => {
      deps.timelineRepo.getRecentTimelinePosts.mockResolvedValue([
        { text: '最新の秋スイーツをチェックしたよ！', thought: '美味しそうだったな' },
        { text: '今日もお疲れ様〜！' },
      ]);
      deps.timelineRepo.getTimelineSummary.mockResolvedValue('以前のタイムライン要約');
      deps.geminiMemory.generateTimelineSummary.mockResolvedValue('新しく生成された客観的要約テキスト');

      const useCase = new SelfReflectionUseCase(deps);
      const result = await useCase.execute();

      expect(result.status).toBe('success');
      expect(result.summary).toBe('新しく生成された客観的要約テキスト');
      expect(result.previousSummary).toBe('以前のタイムライン要約');
      expect(result.postsCount).toBe(2);

      expect(deps.geminiMemory.generateTimelineSummary).toHaveBeenCalledWith(
        expect.stringContaining('【過去の要約】\n以前のタイムライン要約'),
        expect.any(String),
      );
      expect(deps.geminiMemory.generateTimelineSummary).toHaveBeenCalledWith(
        expect.stringContaining('[1] 最新の秋スイーツをチェックしたよ！ (内心: 美味しそうだったな)'),
        expect.any(String),
      );
      expect(deps.geminiMemory.generateTimelineSummary).toHaveBeenCalledWith(
        expect.stringContaining('[2] 今日もお疲れ様〜！'),
        expect.any(String),
      );
      expect(deps.timelineRepo.saveTimelineSummary).toHaveBeenCalledWith('新しく生成された客観的要約テキスト');
    });

    it('should handle missing previous summary with default indicator', async () => {
      deps.timelineRepo.getRecentTimelinePosts.mockResolvedValue([{ text: '初ツイート' }]);
      deps.timelineRepo.getTimelineSummary.mockResolvedValue('');
      deps.geminiMemory.generateTimelineSummary.mockResolvedValue('初回の要約');

      const useCase = new SelfReflectionUseCase(deps);
      const result = await useCase.execute();

      expect(result.status).toBe('success');
      expect(deps.geminiMemory.generateTimelineSummary).toHaveBeenCalledWith(
        expect.stringContaining('（まだ要約なし）'),
        expect.any(String),
      );
      expect(deps.timelineRepo.saveTimelineSummary).toHaveBeenCalledWith('初回の要約');
    });

    it('should throw error and NOT call saveTimelineSummary if Gemini returns empty string', async () => {
      deps.timelineRepo.getRecentTimelinePosts.mockResolvedValue([{ text: 'ツイート' }]);
      deps.timelineRepo.getTimelineSummary.mockResolvedValue('既存の要約');
      deps.geminiMemory.generateTimelineSummary.mockResolvedValue('   ');

      const useCase = new SelfReflectionUseCase(deps);
      await expect(useCase.execute()).rejects.toThrow(
        '[SelfReflectionUseCase] Generated summary was empty.',
      );

      expect(deps.timelineRepo.saveTimelineSummary).not.toHaveBeenCalled();
    });

    it('should throw error and NOT call saveTimelineSummary if Gemini throws an error (e.g. 429 quota)', async () => {
      deps.timelineRepo.getRecentTimelinePosts.mockResolvedValue([{ text: 'ツイート' }]);
      deps.timelineRepo.getTimelineSummary.mockResolvedValue('既存の要約');
      deps.geminiMemory.generateTimelineSummary.mockRejectedValue(new Error('429 Quota Exceeded'));

      const useCase = new SelfReflectionUseCase(deps);
      await expect(useCase.execute()).rejects.toThrow('429 Quota Exceeded');

      expect(deps.timelineRepo.saveTimelineSummary).not.toHaveBeenCalled();
    });
  });

  describe('SelfReflectionController', () => {
    let useCase: jest.Mocked<SelfReflectionUseCase>;
    let controller: SelfReflectionController;
    let req: any;
    let res: any;

    beforeEach(() => {
      useCase = {
        execute: jest.fn(),
      } as unknown as jest.Mocked<SelfReflectionUseCase>;
      controller = new SelfReflectionController(useCase);
      req = {};
      res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
    });

    it('should return 200 with result on success', async () => {
      const mockResult = { status: 'success' as const, summary: 'Summary' };
      useCase.execute.mockResolvedValue(mockResult);

      await controller.handle(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockResult);
    });

    it('should return 500 when useCase throws and preserve upstream 429 status', async () => {
      useCase.execute.mockRejectedValueOnce(new Error('Database error'));

      await controller.handle(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Internal Server Error',
      });

      useCase.execute.mockRejectedValueOnce(new UpstreamApiError('Quota exceeded', 429));
      await controller.handle(req, res);

      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Quota exceeded',
      });
    });
  });

  describe('createSelfReflectionModule', () => {
    it('should instantiate an express Router with self-reflection routes', () => {
      const router = createSelfReflectionModule(deps);
      expect(router).toBeDefined();
    });
  });
});
