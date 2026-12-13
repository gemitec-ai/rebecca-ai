import { ProactiveNewsUseCase } from '../../src/features/news/usecase';
import { INewsProvider, NewsUseCaseConfig } from '../../src/features/news/types';
import { createMockDeps } from './core/testUtils';

const testNewsConfig: NewsUseCaseConfig = {
    dedupLookbackDays: 30,
    dedupSimilarityThreshold: 0.82,
    timezone: 'Asia/Tokyo',
};

describe('ProactiveNewsUseCase Unit Tests', () => {
    let deps: any;
    let mockNewsProvider: jest.Mocked<INewsProvider>;

    beforeEach(() => {
        jest.clearAllMocks();
        deps = createMockDeps();
        mockNewsProvider = {
            getNews: jest.fn(),
        };
        deps.firestore.getRecentNewsEmbeddings.mockResolvedValue([]);
        deps.firestore.getTimelineSummary.mockResolvedValue('Recent timeline events');
        deps.firestore.getExtendedPrompt.mockResolvedValue('User loves coffee');
        deps.gemini.generateEmbedding.mockResolvedValue(new Array(768).fill(0.1));
        deps.xApi.tweet.mockResolvedValue({ data: { id: 'tweet_news_123' } });
    });

    it('should return skipped status if no headlines are fetched', async () => {
        mockNewsProvider.getNews.mockResolvedValue([]);

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();
        expect(result.status).toBe('skipped');
        expect(result.reason).toBe('no_headlines');
        expect(deps.gemini.generateStructuredNewsPost).not.toHaveBeenCalled();
    });

    it('should return skipped status if all headlines are duplicates of recent news', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'ITパスポート シラバス案公開', summary: '新シラバス公開', category: '最新テクノロジー・IT' },
        ]);
        // Past news has same embedding [1, 0], cosine similarity is 1.0 >= 0.82
        deps.firestore.getRecentNewsEmbeddings.mockResolvedValue([
            { title: 'ITパスポート 新シラバス', embedding: [1, 0] },
        ]);
        deps.gemini.generateEmbedding.mockResolvedValue([1, 0]);

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(result.status).toBe('skipped');
        expect(result.reason).toBe('all_duplicates');
        expect(deps.gemini.generateStructuredNewsPost).not.toHaveBeenCalled();
    });

    it('should filter out duplicate headlines and post fresh headline', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'ITパスポート 重複ニュース', summary: '既出内容', category: '最新テクノロジー・IT' },
            { title: '完全新作ゲーム発表！', summary: '新作ゲームが発表されました。', category: 'エンタメ・カルチャー' },
        ]);
        deps.firestore.getRecentNewsEmbeddings.mockResolvedValue([
            { title: 'ITパスポート 既出', embedding: [1, 0] },
        ]);
        // First headline returns [1, 0] (duplicate), second returns [0, 1] (cosine similarity 0)
        deps.gemini.generateEmbedding
            .mockResolvedValueOnce([1, 0])
            .mockResolvedValueOnce([0, 1]);

        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: '完全新作ゲーム発表！',
            thought: '新作ゲーム、マスターが好きそうだから教えてあげたい',
            reply: '完全新作ゲーム発表！楽しみね！',
            imageQuery: '',
        });

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(deps.firestore.getRecentNewsEmbeddings).toHaveBeenCalledWith(30);
        expect(result.status).toBe('success');
        expect(result.post).toBe('完全新作ゲーム発表！楽しみね！\n#全肯定AIレベッカ');
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('完全新作ゲーム発表！'),
            expect.arrayContaining(['完全新作ゲーム発表！']),
        );
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('【直近のタイムライン要約】'),
            expect.any(Array),
        );
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('【拡張ペルソナ・近況】'),
            expect.any(Array),
        );
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('選定したニュースの【具体的な対象・固有名詞】'),
            expect.any(Array),
        );
        expect(deps.firestore.saveTimelinePost).toHaveBeenCalledWith(
            expect.objectContaining({
                text: expect.stringContaining('完全新作ゲーム発表！楽しみね！'),
                postType: 'news',
                thought: '新作ゲーム、マスターが好きそうだから教えてあげたい',
                newsTitle: '完全新作ゲーム発表！',
            }),
        );
    });

    it('should format structured news items with category and summary into prompt', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            {
                title: 'ブルボン新商品',
                summary: '秋の味覚を楽しめる新商品4品が登場。',
                category: '新商品・トレンド',
            },
        ]);

        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'ブルボン新商品',
            thought: '秋スイーツ美味しそう！',
            reply: 'ブルボン新商品楽しみね！',
            imageQuery: '',
        });

        const result = await new ProactiveNewsUseCase(
            deps,
            mockNewsProvider,
            testNewsConfig,
            () => '新商品・トレンド',
        ).execute();

        expect(result.status).toBe('success');
        expect(mockNewsProvider.getNews).toHaveBeenCalledWith('新商品・トレンド');
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('【新商品・トレンド】ブルボン新商品\n  概要: 秋の味覚を楽しめる新商品4品が登場。'),
            expect.arrayContaining(['ブルボン新商品']),
        );
        expect(deps.gemini.generateStructuredNewsPost).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('【今日のニュース候補（新商品・トレンド）】'),
            expect.any(Array),
        );
    });

    it('should use default random category selector when not explicitly injected', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: '最新テクノロジー・IT' },
        ]);
        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'News 1',
            thought: 'thought',
            reply: 'reply',
            imageQuery: '',
        });

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(result.status).toBe('success');
        expect(mockNewsProvider.getNews).toHaveBeenCalledWith(
            expect.stringMatching(/最新テクノロジー・IT|エンタメ・カルチャー|新商品・トレンド|ライフスタイル・お出かけ・気象|グルメ・スイーツ/),
        );
    });

    it('should throw an error if selectedTitle does not match any candidate news item', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: '最新テクノロジー・IT' },
        ]);
        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'Unknown Title',
            thought: 'thought',
            reply: 'reply',
            imageQuery: '',
        });

        await expect(new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute()).rejects.toThrow(
            '[ProactiveNewsUseCase] Selected headline "Unknown Title" not found in candidate list.',
        );
    });

    it('should propagate error if generation fails', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: 'エンタメ・カルチャー' },
        ]);
        deps.gemini.generateStructuredNewsPost.mockRejectedValue(new Error('Gemini API error'));

        await expect(new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute()).rejects.toThrow('Gemini API error');
    });

    it('should append hashtag if total length <= 140', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: '最新テクノロジー・IT' },
        ]);
        const shortPost = 'A short news post.';
        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'News 1',
            thought: 'short thought',
            reply: shortPost,
            imageQuery: '',
        });

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(result.status).toBe('success');
        expect(result.post).toBe(shortPost + '\n#全肯定AIレベッカ');
        expect(deps.xApi.tweet).toHaveBeenCalledWith(shortPost + '\n#全肯定AIレベッカ', { mediaIds: [] });
    });

    it('should omit hashtag if total length > 140', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: '最新テクノロジー・IT' },
        ]);
        const longPost = 'A'.repeat(135);
        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'News 1',
            thought: 'long thought',
            reply: longPost,
            imageQuery: '',
        });

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(result.status).toBe('success');
        expect(result.post).toBe(longPost);
        expect(deps.xApi.tweet).toHaveBeenCalledWith(longPost, { mediaIds: [] });
    });

    it('should attach media when image inference succeeds', async () => {
        mockNewsProvider.getNews.mockResolvedValue([
            { title: 'News 1', summary: 'Summary 1', category: '最新テクノロジー・IT' },
        ]);
        const text = 'A post about coffee';
        deps.gemini.generateStructuredNewsPost.mockResolvedValue({
            selectedTitle: 'News 1',
            thought: 'coffee thought',
            reply: text,
            imageQuery: 'coffee',
        });
        deps.firestore.getTimelineSummary.mockResolvedValue('summary');
        deps.gemini.generateEmbedding.mockResolvedValue([0.1, 0.2]);
        deps.firestore.findImagesByVector.mockResolvedValue([
            {
                id: 'hash123',
                url: 'gs://bucket/images/hash123.jpg',
                caption: 'café coffee illustration',
            },
        ]);
        deps.gemini.selectRelevantImageCandidate.mockResolvedValue(0);
        deps.storage.downloadImage.mockResolvedValue(Buffer.from('image'));
        deps.xApi.uploadMedia.mockResolvedValue('media_123');

        const result = await new ProactiveNewsUseCase(deps, mockNewsProvider, testNewsConfig).execute();

        expect(result.status).toBe('success');
        expect(result.attachedMedia).toBe(true);
        expect(deps.storage.downloadImage).toHaveBeenCalledWith('gs://bucket/images/hash123.jpg');
        expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/jpeg');
        expect(deps.firestore.updateImageLastUsed).toHaveBeenCalledWith('hash123');
        expect(deps.xApi.tweet).toHaveBeenCalledWith(text + '\n#全肯定AIレベッカ', { mediaIds: ['media_123'] });
    });
});

describe('ProactiveNewsController Unit Tests', () => {
    let mockUseCase: { execute: jest.Mock };
    let mockSoliloquyUseCase: { execute: jest.Mock };
    let req: any;
    let res: any;

    beforeEach(() => {
        mockUseCase = { execute: jest.fn() };
        mockSoliloquyUseCase = { execute: jest.fn() };
        req = {};
        res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };
    });

    it('should return 200 with result when useCase succeeds', async () => {
        const { ProactiveNewsController } = await import('../../src/features/news/controller');
        mockUseCase.execute.mockResolvedValue({
            status: 'success',
            post: 'News post #全肯定AIレベッカ',
        });

        const controller = new ProactiveNewsController(
            mockUseCase as any,
            mockSoliloquyUseCase as any,
        );
        await controller.handle(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'success' }),
        );
        expect(mockSoliloquyUseCase.execute).not.toHaveBeenCalled();
    });

    it('should execute soliloquy and return 200 when news useCase returns skipped', async () => {
        const { ProactiveNewsController } = await import('../../src/features/news/controller');
        mockUseCase.execute.mockResolvedValue({
            status: 'skipped',
            reason: 'no_headlines',
        });
        mockSoliloquyUseCase.execute.mockResolvedValue({
            status: 'success',
            post: 'Soliloquy fallback #全肯定AIレベッカ',
        });

        const controller = new ProactiveNewsController(
            mockUseCase as any,
            mockSoliloquyUseCase as any,
        );
        await controller.handle(req, res);

        expect(mockSoliloquyUseCase.execute).toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ post: 'Soliloquy fallback #全肯定AIレベッカ' }),
        );
    });

    it('should return 500 Internal Server Error when useCase throws an error', async () => {
        const { ProactiveNewsController } = await import('../../src/features/news/controller');
        mockUseCase.execute.mockRejectedValue(new Error('Transient downstream failure'));

        const controller = new ProactiveNewsController(
            mockUseCase as any,
            mockSoliloquyUseCase as any,
        );
        await controller.handle(req, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
        expect(mockSoliloquyUseCase.execute).not.toHaveBeenCalled();
    });
});

