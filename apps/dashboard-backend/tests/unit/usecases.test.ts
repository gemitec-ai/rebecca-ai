import { GoogleGenAI } from '@google/genai';
import type { Storage } from '@google-cloud/storage';
import { UsersUseCase } from '../../src/features/users/usecase';
import { UsersRepository } from '../../src/features/users/repository';
import { AssetsUseCase, UploadedFile } from '../../src/features/assets/usecase';
import { AssetsRepository } from '../../src/features/assets/repository';
import { TimelineUseCase, UpstreamServiceError } from '../../src/features/timeline/usecase';
import { TimelineRepository } from '../../src/features/timeline/repository';
import { SystemMemoryUseCase } from '../../src/features/system-memory/usecase';
import { SystemMemoryRepository } from '../../src/features/system-memory/repository';
import { CopilotUseCase } from '../../src/features/copilot/usecase';
import { UserStatus, AssetStatus, PostLeaderboard, PostDetail, SystemAlert, KpiMetrics, Asset, MemoryLayer, MemoryContent, UserDetail } from '@rebecca/types';
import { config } from '../../src/config';
import { deleteTweetViaBotService } from '../../src/core/botServiceClient';

// Mock Bot Service Client
const mockSyncPostsViaBotService = jest.fn();
const mockTriggerReplyViaBotService = jest.fn();
jest.mock('../../src/core/botServiceClient', () => ({
  deleteTweetViaBotService: jest.fn().mockImplementation(async (id: string) => {
    if (id === 'error_post') throw new Error('Bot service HTTP connection timeout');
    return { success: true, message: 'Deleted' };
  }),
  syncPostsViaBotService: (...args: any[]) => mockSyncPostsViaBotService(...args),
  triggerReplyViaBotService: (...args: any[]) => mockTriggerReplyViaBotService(...args),
}));

// Mock Google Cloud Storage
const mockSave = jest.fn().mockResolvedValue(undefined);
const mockDelete = jest.fn().mockResolvedValue(undefined);
const mockFile = jest.fn().mockReturnValue({
  save: mockSave,
  delete: mockDelete,
  exists: jest.fn().mockResolvedValue([true]),
  download: jest.fn().mockResolvedValue([Buffer.from('fake')]),
  getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/jpeg' }]),
});
const mockBucket = jest.fn().mockReturnValue({ file: mockFile });
const mockStorage = { bucket: mockBucket } as any;
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => mockStorage)
}));

// Mock Gemini AI
const mockGenerateContent = jest.fn();
const mockEmbedContent = jest.fn();
jest.mock('@google/genai', () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: {
      generateContent: mockGenerateContent,
      embedContent: mockEmbedContent
    }
  })),
  Type: {
    OBJECT: 'OBJECT',
    STRING: 'STRING',
    BOOLEAN: 'BOOLEAN',
    ARRAY: 'ARRAY'
  }
}));

describe('Dashboard Backend UseCases Unit Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (config.gemini as any).apiKey = 'test-gemini-key';
  });

  describe('UsersUseCase', () => {
    let repo: jest.Mocked<UsersRepository>;
    let useCase: UsersUseCase;

    beforeEach(() => {
      repo = {
        getAll: jest.fn(),
        getById: jest.fn(),
        getConversations: jest.fn(),
        updateMemory: jest.fn(),
        updateStatusBulk: jest.fn()
      } as unknown as jest.Mocked<UsersRepository>;
      useCase = new UsersUseCase(repo);
    });

    it('getAllUsers should delegate to repository', async () => {
      const mockUser: UserDetail = {
        id: 'u1',
        username: 'alice',
        name: 'Alice',
        interactions: 5,
        firstSeen: '2026-08-01',
        lastSeen: '2026-08-18',
        coreProfile: '{}',
        status: UserStatus.ACTIVE
      };
      const mockResult = {
        data: [mockUser],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 10 }
      };
      repo.getAll.mockResolvedValueOnce(mockResult);

      const res = await useCase.getAllUsers({ page: 1, limit: 10 });
      expect(repo.getAll).toHaveBeenCalledWith({ page: 1, limit: 10 });
      expect(res).toEqual(mockResult);
    });

    it('getUserById should delegate to repository', async () => {
      const mockUser: UserDetail = {
        id: 'u1',
        username: 'alice',
        name: 'Alice',
        interactions: 5,
        firstSeen: '2026-08-01',
        lastSeen: '2026-08-18',
        coreProfile: '{}',
        status: UserStatus.ACTIVE
      };
      repo.getById.mockResolvedValueOnce(mockUser);

      const res = await useCase.getUserById('u1');
      expect(repo.getById).toHaveBeenCalledWith('u1');
      expect(res).toEqual(mockUser);
    });

    it('getUserConversations should delegate pagination and sortOrder to repository', async () => {
      const mockConvs = {
        data: [{ role: 'user' as const, text: 'Hi', time: '2026-11-20T00:00:00Z' }],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 20 }
      };
      repo.getConversations.mockResolvedValueOnce(mockConvs);

      const res = await useCase.getUserConversations('u1', { page: 1, limit: 20, sortOrder: 'desc' });
      expect(repo.getConversations).toHaveBeenCalledWith('u1', { page: 1, limit: 20, sortOrder: 'desc' });
      expect(res).toEqual(mockConvs);
    });

    it('updateUserMemory should delegate to repository', async () => {
      repo.updateMemory.mockResolvedValueOnce(undefined);

      await useCase.updateUserMemory('u1', '{"bio":"test"}');
      expect(repo.updateMemory).toHaveBeenCalledWith('u1', '{"bio":"test"}');
    });

    it('bulkUpdateStatus should delegate to repository', async () => {
      repo.updateStatusBulk.mockResolvedValueOnce(undefined);

      await useCase.bulkUpdateStatus(['u1', 'u2'], UserStatus.BLOCKED);
      expect(repo.updateStatusBulk).toHaveBeenCalledWith(['u1', 'u2'], UserStatus.BLOCKED);
    });
  });

  describe('AssetsUseCase', () => {
    let repo: jest.Mocked<AssetsRepository>;
    let useCase: AssetsUseCase;

    beforeEach(() => {
      repo = {
        getPaginated: jest.fn(),
        getAll: jest.fn(),
        getById: jest.fn(),
        getRawDoc: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn()
      } as unknown as jest.Mocked<AssetsRepository>;
      useCase = new AssetsUseCase(repo, mockStorage);
    });

    it('getPaginatedAssets should delegate to repository', async () => {
      const mockAsset: Asset = {
        id: 'a1',
        filename: 'test.jpg',
        caption: 'A sunny day',
        useCount: 0,
        status: AssetStatus.SUCCESS,
        url: 'http://test.jpg'
      };
      const mockResult = {
        data: [mockAsset],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 10 }
      };
      repo.getPaginated.mockResolvedValueOnce(mockResult);

      const res = await useCase.getPaginatedAssets({ page: 1, limit: 10 });
      expect(repo.getPaginated).toHaveBeenCalledWith({ page: 1, limit: 10 });
      expect(res).toEqual(mockResult);
    });

    it('getAllAssets should delegate to repository', async () => {
      const mockAssets: Asset[] = [{
        id: 'a1',
        filename: 'test.jpg',
        caption: 'A sunny day',
        useCount: 0,
        status: AssetStatus.SUCCESS,
        url: 'http://test.jpg'
      }];
      repo.getAll.mockResolvedValueOnce(mockAssets);

      const res = await useCase.getAllAssets();
      expect(repo.getAll).toHaveBeenCalled();
      expect(res).toEqual(mockAssets);
    });

    it('getAssetById should delegate to repository', async () => {
      const mockAsset: Asset = {
        id: 'a1',
        filename: 'test.jpg',
        caption: 'A sunny day',
        useCount: 0,
        status: AssetStatus.SUCCESS,
        url: 'http://test.jpg'
      };
      repo.getById.mockResolvedValueOnce(mockAsset);

      const res = await useCase.getAssetById('a1');
      expect(repo.getById).toHaveBeenCalledWith('a1');
      expect(res).toEqual(mockAsset);
    });

    it('updateAsset should delegate to repository without regenerating embedding when caption is not updated', async () => {
      repo.update.mockResolvedValueOnce(undefined);

      await useCase.updateAsset('a1', { status: AssetStatus.PENDING });
      expect(repo.update).toHaveBeenCalledWith('a1', { status: AssetStatus.PENDING });
      expect(mockEmbedContent).not.toHaveBeenCalled();
    });

    it('updateAsset should generate multimodal embedding and set SUCCESS status when caption is updated', async () => {
      const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.001);
      repo.update.mockResolvedValueOnce(undefined);
      jest.spyOn(useCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: pngBuffer,
        contentType: 'image/png',
      });
      mockEmbedContent.mockResolvedValueOnce({
        embeddings: [{ values: validEmbedding }]
      });

      await useCase.updateAsset('a1', { caption: '青空の下のレベッカ' });
      expect(mockEmbedContent).toHaveBeenCalledWith(expect.objectContaining({
        contents: [
          {
            inlineData: {
              data: pngBuffer.toString('base64'),
              mimeType: 'image/png',
            },
          },
          { text: '青空の下のレベッカ' },
        ],
        config: { outputDimensionality: 768 }
      }));
      expect(repo.update).toHaveBeenCalledWith('a1', {
        caption: '青空の下のレベッカ',
        embedding: validEmbedding,
        status: AssetStatus.SUCCESS
      });
    });

    it('updateAsset should delete embedding and set FAILED status without calling embedContent when image binary is missing, empty, or unsupported', async () => {
      repo.update.mockResolvedValue(undefined);
      const getBinarySpy = jest.spyOn(useCase, 'getAssetBinary');

      getBinarySpy.mockResolvedValueOnce(null);
      await useCase.updateAsset('a1', { caption: '画像がないアセット' });
      expect(mockEmbedContent).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: '画像がないアセット',
        embedding: null,
        status: AssetStatus.FAILED
      });

      getBinarySpy.mockResolvedValueOnce({ buffer: Buffer.alloc(0), contentType: 'image/png' });
      await useCase.updateAsset('a1', { caption: '空バイナリ' });
      expect(mockEmbedContent).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: '空バイナリ',
        embedding: null,
        status: AssetStatus.FAILED
      });

      getBinarySpy.mockResolvedValueOnce({ buffer: Buffer.from('<svg></svg>'), contentType: 'image/png' });
      await useCase.updateAsset('a1', { caption: '不正フォーマット' });
      expect(mockEmbedContent).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: '不正フォーマット',
        embedding: null,
        status: AssetStatus.FAILED
      });

      getBinarySpy.mockRejectedValueOnce(new Error('GCS read failed'));
      await useCase.updateAsset('a1', { caption: '取得エラー' });
      expect(mockEmbedContent).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: '取得エラー',
        embedding: null,
        status: AssetStatus.FAILED
      });
    });

    it('updateAsset should delete embedding with null, preserve caption, and set FAILED status when embedding generation fails or returns invalid vector', async () => {
      const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      repo.update.mockResolvedValue(undefined);
      const getBinarySpy = jest.spyOn(useCase, 'getAssetBinary');

      getBinarySpy.mockResolvedValueOnce({
        buffer: jpegBuffer,
        contentType: 'image/jpeg',
      });
      mockEmbedContent.mockRejectedValueOnce(new Error('Gemini embedding error'));

      await useCase.updateAsset('a1', { caption: 'エラーになるキャプション' });
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: 'エラーになるキャプション',
        embedding: null,
        status: AssetStatus.FAILED
      });

      getBinarySpy.mockResolvedValueOnce({
        buffer: jpegBuffer,
        contentType: 'image/jpeg',
      });
      mockEmbedContent.mockResolvedValueOnce({
        embeddings: [{ values: [0.1, 0.2, 0.3] }]
      });

      await useCase.updateAsset('a1', { caption: '次元数不正' });
      expect(repo.update).toHaveBeenLastCalledWith('a1', {
        caption: '次元数不正',
        embedding: null,
        status: AssetStatus.FAILED
      });
    });

    it('updateAsset should delete embedding with null and set FAILED status when caption is cleared', async () => {
      repo.update.mockResolvedValueOnce(undefined);

      await useCase.updateAsset('a1', { caption: '   ' });
      expect(repo.update).toHaveBeenCalledWith('a1', {
        caption: '   ',
        embedding: null,
        status: AssetStatus.FAILED
      });
      expect(mockEmbedContent).not.toHaveBeenCalled();
    });

    it('deleteAssets should delete Firestore docs before GCS objects and skip GCS deletion if Firestore fails', async () => {
      const callOrder: string[] = [];
      repo.getRawDoc.mockImplementation(async (id: string) => {
        callOrder.push(`getRawDoc:${id}`);
        return { url: `gs://rebecca-ai-gal-images/media_assets/${id}.png` };
      });
      repo.deleteMany.mockImplementationOnce(async () => {
        callOrder.push('deleteMany');
      });
      mockDelete.mockImplementation(async () => {
        callOrder.push('gcsDelete');
      });

      await useCase.deleteAssets(['img_a1']);
      expect(repo.deleteMany).toHaveBeenCalledWith(['img_a1']);
      const deleteManyIdx = callOrder.indexOf('deleteMany');
      const gcsDeleteIdx = callOrder.indexOf('gcsDelete');
      expect(deleteManyIdx).toBeGreaterThan(-1);
      expect(gcsDeleteIdx).toBeGreaterThan(deleteManyIdx);

      // If Firestore deletion fails, GCS objects must NOT be deleted
      callOrder.length = 0;
      repo.deleteMany.mockRejectedValueOnce(new Error('Firestore delete failed'));
      await expect(useCase.deleteAssets(['img_a2'])).rejects.toThrow('Firestore delete failed');
      expect(callOrder.includes('gcsDelete')).toBe(false);

      mockDelete.mockResolvedValue(undefined);
    });

    it('deleteAssets should return early when given an empty id list', async () => {
      await useCase.deleteAssets([]);
      expect(repo.getRawDoc).not.toHaveBeenCalled();
      expect(repo.deleteMany).not.toHaveBeenCalled();
    });

    it('uploadImages should save to GCS and generate caption + embedding with Gemini', async () => {
      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.001);
      const imageBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const file: UploadedFile = {
        originalname: 'summer_vibes.png',
        mimetype: 'image/png',
        buffer: imageBuffer
      };

      mockGenerateContent.mockResolvedValueOnce({
        text: '青空の下で微笑むレベッカのイラスト'
      });
      mockEmbedContent.mockResolvedValueOnce({
        embeddings: [{ values: validEmbedding }]
      });

      const res = await useCase.uploadImages([file]);
      expect(res).toHaveLength(1);
      expect(res[0].filename).toBe('summer_vibes.png');
      expect(res[0].status).toBe(AssetStatus.SUCCESS);
      expect(res[0].caption).toBe('青空の下で微笑むレベッカのイラスト');
      expect(res[0].useCount).toBe(0);
      expect(res[0].url).toMatch(/^gs:\/\/rebecca-ai-gal-images\/media_assets\//);
      expect(mockEmbedContent).toHaveBeenCalledWith(expect.objectContaining({
        contents: [
          expect.objectContaining({
            inlineData: expect.objectContaining({
              mimeType: expect.stringMatching(/^image\/(png|webp)$/),
            }),
          }),
          { text: '青空の下で微笑むレベッカのイラスト' },
        ],
        config: { outputDimensionality: 768 },
      }));
      expect(repo.create).toHaveBeenCalledWith(
        expect.stringMatching(/^img_/),
        expect.objectContaining({
          filename: 'summer_vibes.png',
          url: expect.stringMatching(/^gs:\/\/rebecca-ai-gal-images\/media_assets\//),
          caption: '青空の下で微笑むレベッカのイラスト',
          embedding: validEmbedding,
          useCount: 0,
          status: AssetStatus.SUCCESS,
          createdAt: expect.any(String)
        })
      );
    });

    it('uploadImages should handle GCS error with fallback data URL and Gemini error with FAILED status', async () => {
      const file: UploadedFile = {
        originalname: 'error.png',
        mimetype: 'image/png',
        buffer: Buffer.from('fake_data')
      };

      mockSave.mockRejectedValueOnce(new Error('GCS upload error'));
      mockGenerateContent.mockRejectedValueOnce(new Error('Vision API error'));

      const res = await useCase.uploadImages([file]);
      expect(res).toHaveLength(1);
      expect(res[0].status).toBe(AssetStatus.FAILED);
      expect(res[0].caption).toBe('');
      expect(res[0].url).toContain('data:image/png;base64,');
      expect(repo.create).toHaveBeenCalledWith(
        expect.stringMatching(/^img_/),
        expect.objectContaining({
          filename: 'error.png',
          caption: '',
          useCount: 0,
          status: AssetStatus.FAILED,
          createdAt: expect.any(String)
        })
      );
      const createData = repo.create.mock.calls[0][1];
      expect(createData.embedding).toBeUndefined();
    });

    it('uploadImages should omit embedding field and set FAILED status when embedding generation fails', async () => {
      const file: UploadedFile = {
        originalname: 'no_emb.png',
        mimetype: 'image/png',
        buffer: Buffer.from('fake_data')
      };

      mockGenerateContent.mockResolvedValueOnce({
        text: 'キャプションはあるが埋め込みが失敗する画像'
      });
      mockEmbedContent.mockRejectedValueOnce(new Error('Embedding service unavailable'));

      const res = await useCase.uploadImages([file]);
      expect(res).toHaveLength(1);
      expect(res[0].status).toBe(AssetStatus.FAILED);
      expect(res[0].caption).toBe('キャプションはあるが埋め込みが失敗する画像');

      const createData = repo.create.mock.calls[0][1];
      expect(createData.caption).toBe('キャプションはあるが埋め込みが失敗する画像');
      expect(createData.embedding).toBeUndefined();
      expect(createData.status).toBe(AssetStatus.FAILED);
    });

    it('uploadImages should eagerly persist portrait 400px WebP thumbnail before repo.create and warm RAM cache', async () => {
      const { PhotonImage } = await import('@silvia-odwyer/photon-node');
      const {
        ASSET_THUMBNAIL_CACHE_CONTROL,
        resolveAssetThumbnailId,
      } = await import('../../src/features/assets/usecase');
      const rgba = new Uint8Array(250 * 500 * 4).fill(180);
      const portrait = new PhotonImage(rgba, 250, 500);
      const portraitPng = Buffer.from(portrait.get_bytes());
      portrait.free();

      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.001);
      const callOrder: string[] = [];
      const savedObjects = new Map<string, { data: Buffer; options: Record<string, unknown> }>();
      const downloadSpy = jest.fn();

      const trackingStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockImplementation((objectPath: string) => ({
            save: jest.fn().mockImplementation(async (data: Buffer, options: Record<string, unknown>) => {
              callOrder.push(`save:${objectPath}`);
              savedObjects.set(objectPath, { data, options });
            }),
            download: downloadSpy,
          })),
        }),
      } as unknown as Storage;

      const trackingUseCase = new AssetsUseCase(repo, trackingStorage);
      repo.create.mockImplementationOnce(async (docId: string) => {
        callOrder.push(`repo.create:${docId}`);
      });
      mockGenerateContent.mockResolvedValueOnce({ text: '縦長のイラスト' });
      mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: validEmbedding }] });

      const res = await trackingUseCase.uploadImages([
        { originalname: 'portrait.png', mimetype: 'image/png', buffer: portraitPng },
      ]);

      expect(res).toHaveLength(1);
      const docId = res[0].id;
      const cleanId = resolveAssetThumbnailId(docId);
      const thumbPath = `thumbnails/${cleanId}.webp`;
      const savedThumb = savedObjects.get(thumbPath);
      expect(savedThumb).toBeDefined();
      expect(savedThumb?.options).toEqual({
        resumable: false,
        metadata: {
          contentType: 'image/webp',
          cacheControl: ASSET_THUMBNAIL_CACHE_CONTROL,
        },
      });

      const decodedThumb = PhotonImage.new_from_byteslice(new Uint8Array(savedThumb!.data));
      expect(decodedThumb.get_width()).toBe(200);
      expect(decodedThumb.get_height()).toBe(400);
      decodedThumb.free();

      expect(callOrder.indexOf(`save:${thumbPath}`)).toBeGreaterThan(-1);
      expect(callOrder.indexOf(`save:${thumbPath}`)).toBeLessThan(
        callOrder.indexOf(`repo.create:${docId}`),
      );

      // RAM cache should serve subsequent thumbnail reads without hitting GCS download.
      const cachedBinary = await trackingUseCase.getAssetBinary(docId, 'thumbnail');
      expect(cachedBinary?.contentType).toBe('image/webp');
      expect(cachedBinary?.buffer).toEqual(savedThumb!.data);
      expect(downloadSpy).not.toHaveBeenCalled();
    });

    it('uploadImages should isolate thumbnail GCS write failure without blocking repo.create', async () => {
      const { PhotonImage } = await import('@silvia-odwyer/photon-node');
      const rgba = new Uint8Array(60 * 120 * 4).fill(140);
      const img = new PhotonImage(rgba, 60, 120);
      const pngBuffer = Buffer.from(img.get_bytes());
      img.free();

      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.001);
      const failingThumbStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockImplementation((objectPath: string) => ({
            save: jest.fn().mockImplementation(async () => {
              if (objectPath.startsWith('thumbnails/')) {
                throw new Error('GCS thumbnail transient failure');
              }
            }),
          })),
        }),
      } as unknown as Storage;

      const isolatedUseCase = new AssetsUseCase(repo, failingThumbStorage);
      mockGenerateContent.mockResolvedValueOnce({ text: 'サムネ失敗テスト' });
      mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: validEmbedding }] });

      const res = await isolatedUseCase.uploadImages([
        { originalname: 'thumb_fail.png', mimetype: 'image/png', buffer: pngBuffer },
      ]);

      expect(res).toHaveLength(1);
      expect(res[0].status).toBe(AssetStatus.SUCCESS);
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it('regenerateCaptions should update existing assets with new captions and embeddings using image binary', async () => {
      const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.002);
      repo.getAll.mockResolvedValueOnce([
        {
          id: 'img_123',
          filename: 'rebecca_smile.png',
          caption: 'Old caption',
          useCount: 3,
          status: AssetStatus.SUCCESS,
          url: 'http://img1.png'
        }
      ]);

      // Mock getAssetBinary to return image buffer
      jest.spyOn(useCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: pngBuffer,
        contentType: 'image/png'
      });

      mockGenerateContent.mockResolvedValueOnce({
        text: '新しく生成された高画質なレベッカの笑顔イラスト'
      });
      mockEmbedContent.mockResolvedValueOnce({
        embeddings: [{ values: validEmbedding }]
      });

      await useCase.regenerateCaptions(['img_123']);

      expect(mockGenerateContent).toHaveBeenCalledWith(expect.objectContaining({
        contents: expect.arrayContaining([
          expect.objectContaining({
            inlineData: {
              data: pngBuffer.toString('base64'),
              mimeType: 'image/png'
            }
          })
        ])
      }));
      expect(mockEmbedContent).toHaveBeenCalledWith(expect.objectContaining({
        contents: [
          {
            inlineData: {
              data: pngBuffer.toString('base64'),
              mimeType: 'image/png'
            }
          },
          { text: '新しく生成された高画質なレベッカの笑顔イラスト' }
        ],
        config: { outputDimensionality: 768 }
      }));

      expect(repo.update).toHaveBeenCalledWith('img_123', {
        caption: '新しく生成された高画質なレベッカの笑顔イラスト',
        status: AssetStatus.SUCCESS,
        embedding: validEmbedding
      });
    });

    it('regenerateCaptions should fail fast without updating Firestore when image binary is unavailable', async () => {
      repo.getAll.mockResolvedValueOnce([
        {
          id: 'img_no_bin',
          filename: 'fallback_icon.png',
          caption: 'Old caption',
          useCount: 0,
          status: AssetStatus.SUCCESS,
          url: 'http://img_no_bin.png'
        }
      ]);

      jest.spyOn(useCase, 'getAssetBinary').mockResolvedValueOnce(null);

      await expect(useCase.regenerateCaptions(['img_no_bin'])).rejects.toThrow(
        'Image binary unavailable for asset img_no_bin',
      );
      expect(mockGenerateContent).not.toHaveBeenCalled();
      expect(mockEmbedContent).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('regenerateCaptions should throw without AI key and not save fallback', async () => {
      (config.gemini as any).apiKey = '';
      const noAiUseCase = new AssetsUseCase(repo, mockStorage);

      repo.getAll.mockResolvedValueOnce([
        {
          id: 'img_fallback',
          filename: 'fallback.png',
          caption: 'Old',
          useCount: 0,
          status: AssetStatus.FAILED,
          url: 'http://fallback.png'
        }
      ]);

      await expect(noAiUseCase.regenerateCaptions(['img_fallback'])).rejects.toThrow('Gemini API is not configured or missing API key');
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe('TimelineUseCase', () => {
    let repo: jest.Mocked<TimelineRepository>;
    let useCase: TimelineUseCase;

    beforeEach(() => {
      repo = {
        getMetrics: jest.fn(),
        getPosts: jest.fn(),
        getPostById: jest.fn(),
        deletePosts: jest.fn(),
        getAlerts: jest.fn()
      } as unknown as jest.Mocked<TimelineRepository>;
      useCase = new TimelineUseCase(repo);
    });

    it('getMetrics should delegate to repository', async () => {
      const mockMetrics: KpiMetrics = {
        followers: 100,
        followersTrend: 5,
        engagementRate: 3.5,
        engagementTrend: 0.2,
        dailyActiveUsers: 50,
        dauTrend: 2,
        apiCalls: 1200,
        apiCallsTrend: 2.5
      };
      repo.getMetrics.mockResolvedValueOnce(mockMetrics);

      const res = await useCase.getMetrics('monthly');
      expect(repo.getMetrics).toHaveBeenCalledWith('monthly');
      expect(res).toEqual(mockMetrics);
    });

    it('getPosts should delegate to repository', async () => {
      const mockPost: PostLeaderboard = {
        id: 'p1',
        time: '2026-08-18',
        snippet: 'Hello',
        impressions: 100,
        hasMedia: false
      };
      const mockResult = {
        data: [mockPost],
        meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 10 }
      };
      repo.getPosts.mockResolvedValueOnce(mockResult);

      const res = await useCase.getPosts({ page: 1, limit: 10 });
      expect(repo.getPosts).toHaveBeenCalledWith({ page: 1, limit: 10 });
      expect(res).toEqual(mockResult);
    });

    it('getPostById should delegate to repository', async () => {
      const mockPost: PostDetail = {
        id: 'p1',
        time: '2026-08-18',
        content: 'Hello world',
        impressions: 100,
        mediaUrls: []
      };
      repo.getPostById.mockResolvedValueOnce(mockPost);

      const res = await useCase.getPostById('p1');
      expect(repo.getPostById).toHaveBeenCalledWith('p1');
      expect(res).toEqual(mockPost);
    });

    it('deletePosts should call repository and gRPC client, handling non-HTTP errors gracefully', async () => {
      repo.deletePosts.mockResolvedValueOnce(undefined);

      await useCase.deletePosts(['p1', 'error_post']);
      expect(repo.deletePosts).toHaveBeenCalledWith(['p1', 'error_post']);
    });

    it('deletePosts should throw UpstreamServiceError with statusCode 403 and abort Firestore deletion when X deletion returns HTTP 403', async () => {
      (deleteTweetViaBotService as jest.Mock).mockResolvedValueOnce({
        success: false,
        message: 'Your monthly spend cap has been reached.',
        statusCode: 403,
      });

      await expect(useCase.deletePosts(['p1'])).rejects.toMatchObject({
        name: 'UpstreamApiError',
        statusCode: 403,
        message: 'Your monthly spend cap has been reached.',
      });
      expect(repo.deletePosts).not.toHaveBeenCalled();
    });

    it('getAlerts should delegate to repository', async () => {
      const mockAlerts: SystemAlert[] = [{
        id: 'al1',
        type: 'warning',
        message: 'Test alert',
        timestamp: '2026-08-18'
      }];
      repo.getAlerts.mockResolvedValueOnce(mockAlerts);

      const res = await useCase.getAlerts();
      expect(repo.getAlerts).toHaveBeenCalled();
      expect(res).toEqual(mockAlerts);
    });

    it('syncPosts should return result on success, throw Error without statusCode on internal failure, and throw UpstreamServiceError on HTTP failure', async () => {
      mockSyncPostsViaBotService.mockResolvedValueOnce({ success: true, message: 'Synced' });
      const res = await useCase.syncPosts();
      expect(res).toEqual({ success: true, message: 'Synced' });

      mockSyncPostsViaBotService.mockResolvedValueOnce({ success: false, message: 'Sync error' });
      try {
        await useCase.syncPosts();
        fail('Expected syncPosts to throw Error');
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(UpstreamServiceError);
        expect((err as Error).message).toBe('Sync error');
      }

      mockSyncPostsViaBotService.mockResolvedValueOnce({
        success: false,
        message: 'Your monthly spend cap has been reached.',
        statusCode: 403,
      });
      try {
        await useCase.syncPosts();
        fail('Expected syncPosts to throw UpstreamServiceError');
      } catch (err) {
        expect(err).toBeInstanceOf(UpstreamServiceError);
        expect((err as UpstreamServiceError).statusCode).toBe(403);
        expect((err as UpstreamServiceError).message).toBe('Your monthly spend cap has been reached.');
      }

      mockSyncPostsViaBotService.mockResolvedValueOnce({ success: false, message: '' });
      await expect(useCase.syncPosts()).rejects.toThrow('Failed to synchronize timeline posts');
    });

    it('triggerReply should return result on success, throw Error without statusCode on internal failure, and throw UpstreamServiceError on HTTP failure', async () => {
      mockTriggerReplyViaBotService.mockResolvedValueOnce({ success: true, message: 'Replied' });
      const res = await useCase.triggerReply();
      expect(res).toEqual({ success: true, message: 'Replied' });

      mockTriggerReplyViaBotService.mockResolvedValueOnce({ success: false, message: 'Reply error' });
      try {
        await useCase.triggerReply();
        fail('Expected triggerReply to throw Error');
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(UpstreamServiceError);
        expect((err as Error).message).toBe('Reply error');
      }

      mockTriggerReplyViaBotService.mockResolvedValueOnce({
        success: false,
        message: 'Your monthly spend cap has been reached.',
        statusCode: 403,
      });
      try {
        await useCase.triggerReply();
        fail('Expected triggerReply to throw UpstreamServiceError');
      } catch (err) {
        expect(err).toBeInstanceOf(UpstreamServiceError);
        expect((err as UpstreamServiceError).statusCode).toBe(403);
        expect((err as UpstreamServiceError).message).toBe('Your monthly spend cap has been reached.');
      }

      mockTriggerReplyViaBotService.mockResolvedValueOnce({ success: false, message: '' });
      await expect(useCase.triggerReply()).rejects.toThrow('Failed to trigger reply execution');
    });
  });

  describe('SystemMemoryUseCase', () => {
    let repo: jest.Mocked<SystemMemoryRepository>;
    let useCase: SystemMemoryUseCase;

    beforeEach(() => {
      repo = {
        getLayers: jest.fn(),
        getCoreMemory: jest.fn(),
        getExtendedMemory: jest.fn(),
        updateExtendedMemory: jest.fn(),
        getGlobalMemory: jest.fn(),
        updateGlobalMemory: jest.fn(),
        triggerDreaming: jest.fn()
      } as unknown as jest.Mocked<SystemMemoryRepository>;
      useCase = new SystemMemoryUseCase(repo);
    });

    it('getLayers should delegate to repository', async () => {
      const mockLayers: MemoryLayer[] = [{
        level: 0,
        name: 'Core Persona',
        description: 'Core',
        lastUpdated: '2026-08-18',
        isReadOnly: true
      }];
      repo.getLayers.mockResolvedValueOnce(mockLayers);

      const res = await useCase.getLayers();
      expect(repo.getLayers).toHaveBeenCalled();
      expect(res).toEqual(mockLayers);
    });

    it('getCoreMemory should delegate to repository', async () => {
      const mockContent: MemoryContent = {
        level: 0,
        name: 'Core Persona',
        content: 'Core prompt',
        isReadOnly: true
      };
      repo.getCoreMemory.mockResolvedValueOnce(mockContent);

      const res = await useCase.getCoreMemory();
      expect(repo.getCoreMemory).toHaveBeenCalled();
      expect(res).toEqual(mockContent);
    });

    it('getExtendedMemory should delegate to repository', async () => {
      const mockContent: MemoryContent = {
        level: 1,
        name: 'Extended Persona',
        content: 'Extended prompt',
        isReadOnly: false
      };
      repo.getExtendedMemory.mockResolvedValueOnce(mockContent);

      const res = await useCase.getExtendedMemory();
      expect(repo.getExtendedMemory).toHaveBeenCalled();
      expect(res).toEqual(mockContent);
    });

    it('updateExtendedMemory should delegate to repository', async () => {
      repo.updateExtendedMemory.mockResolvedValueOnce(undefined);

      await useCase.updateExtendedMemory('New extended prompt');
      expect(repo.updateExtendedMemory).toHaveBeenCalledWith('New extended prompt');
    });

    it('getGlobalMemory should delegate to repository', async () => {
      const mockContent: MemoryContent = {
        level: 2,
        name: 'Global Memory',
        content: 'Global timeline summary',
        isReadOnly: false
      };
      repo.getGlobalMemory.mockResolvedValueOnce(mockContent);

      const res = await useCase.getGlobalMemory();
      expect(repo.getGlobalMemory).toHaveBeenCalled();
      expect(res).toEqual(mockContent);
    });

    it('updateGlobalMemory should delegate to repository', async () => {
      repo.updateGlobalMemory.mockResolvedValueOnce(undefined);

      await useCase.updateGlobalMemory('New global summary');
      expect(repo.updateGlobalMemory).toHaveBeenCalledWith('New global summary');
    });

    it('triggerDreaming should delegate to repository', async () => {
      repo.triggerDreaming.mockResolvedValueOnce(undefined);
      await useCase.triggerDreaming();
      expect(repo.triggerDreaming).toHaveBeenCalled();
    });
  });

  describe('CopilotUseCase', () => {
    let timelineRepo: jest.Mocked<TimelineRepository>;
    let usersRepo: jest.Mocked<UsersRepository>;
    let assetsRepo: jest.Mocked<AssetsRepository>;
    let memoryRepo: jest.Mocked<SystemMemoryRepository>;
    let copilotUseCase: CopilotUseCase;

    beforeEach(() => {
      timelineRepo = {
        getMetrics: jest.fn().mockResolvedValue({
          followers: 120,
          followersTrend: 4,
          engagementRate: 4.8,
          engagementTrend: 0.5,
          dailyActiveUsers: 60,
          dauTrend: 3,
          apiCalls: 1500,
          apiCallsTrend: 5.0
        }),
        getPosts: jest.fn().mockResolvedValue({
          data: [{ id: 'post_1', snippet: 'Trending tweet', impressions: 500, time: '2026-08-18', hasMedia: false }],
          meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 10 }
        })
      } as unknown as jest.Mocked<TimelineRepository>;

      usersRepo = {
        getAll: jest.fn().mockResolvedValue({
          data: [{ id: 'u1', handle: '@bob', interactions: 20, status: UserStatus.ACTIVE }],
          meta: { totalItems: 1, totalPages: 1, currentPage: 1, limit: 10 }
        })
      } as unknown as jest.Mocked<UsersRepository>;

      assetsRepo = {
        getAll: jest.fn().mockResolvedValue([
          { id: 'a1', filename: 'failed.png', caption: '', status: AssetStatus.FAILED, useCount: 0, url: 'http://test' }
        ]),
        getPaginated: jest.fn().mockResolvedValue({
          data: [
            { id: 'a1', filename: 'failed.png', caption: '', status: AssetStatus.FAILED, useCount: 0, url: 'http://test' }
          ],
          pagination: { total: 1, page: 1, limit: 10, totalPages: 1 }
        }),
        findByVector: jest.fn().mockResolvedValue([])
      } as unknown as jest.Mocked<AssetsRepository>;

      memoryRepo = {} as unknown as jest.Mocked<SystemMemoryRepository>;

      copilotUseCase = new CopilotUseCase(timelineRepo, usersRepo, assetsRepo, memoryRepo);
    });

    it('processChat should handle Gemini response with structured action card', async () => {
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          thought: '悪質ユーザーへの対処をすぐ用意しないとね。',
          reply: 'マスター！悪質ユーザー @toxic_user をブロックするわね♡',
          actionRequired: {
            type: 'BLOCK_USER',
            title: 'Block User @toxic_user',
            description: 'Block user from replying',
            impactLevel: 'danger',
            requiresConfirmation: true,
            payload: { userId: 'toxic_user', handle: '@toxic_user' }
          },
          suggestionChips: ['OK', 'Cancel']
        })
      });

      const res = await copilotUseCase.processChat({
        message: '@toxic_user をブロックして',
        currentContext: 'User List',
        history: [{ role: 'user', text: 'Hello' }, { role: 'model', text: 'Hi Master!' }],
        language: 'ja'
      });

      expect(res.thought).toBe('悪質ユーザーへの対処をすぐ用意しないとね。');
      expect(res.reply).toContain('マスター！');
      expect(res.actionRequired).toBeDefined();
      expect(res.actionRequired?.type).toBe('BLOCK_USER');
    });

    it('processChat should return transparent communication error when Gemini API fails', async () => {
      mockGenerateContent.mockRejectedValueOnce(new Error('Quota limit'));

      const res = await copilotUseCase.processChat({
        message: 'Please delete this post right away',
        currentContext: 'Timeline',
        language: 'en'
      });

      expect(res.reply).toContain('A communication error occurred and no response could be received from the AI model');
      expect(res.actionRequired).toBeNull();
      expect(res.suggestionChips).toEqual(['Retry', 'Refresh page']);
    });

    it('processChat should return Japanese communication error when Gemini API fails in ja mode', async () => {
      mockGenerateContent.mockRejectedValueOnce(new Error('503 Service Unavailable'));

      const res = await copilotUseCase.processChat({
        message: '投稿を削除して',
        currentContext: 'Timeline',
        language: 'ja'
      });

      expect(res.reply).toContain('通信エラーが発生しました。現在AIモデルから応答がありません');
      expect(res.actionRequired).toBeNull();
      expect(res.suggestionChips).toEqual(['もう一度試す', 'ページを再読み込み']);
    });

    it('processChat should return honest unconfigured notification when Gemini is not configured', async () => {
      // Simulate offline / no AI configuration
      (copilotUseCase as any).ai = null;

      const res = await copilotUseCase.processChat({
        message: '画像アセットを見せて',
        currentContext: 'Assets Library',
        language: 'ja'
      });
      expect(res.reply).toContain('AIモデルの接続キーが設定されていません');
      expect(res.actionRequired).toBeNull();
    });

    it('AssetsUseCase and CopilotUseCase pin apiVersion v1beta when constructing GoogleGenAI', () => {
      const apiKeySpy = jest.replaceProperty(config.gemini, 'apiKey', 'test-api-key');
      try {
        (GoogleGenAI as jest.Mock).mockClear();
        new AssetsUseCase({} as unknown as AssetsRepository, mockStorage);
        new CopilotUseCase(
          {} as unknown as TimelineRepository,
          {} as unknown as UsersRepository,
          {} as unknown as AssetsRepository,
          {} as unknown as SystemMemoryRepository,
        );
        expect(GoogleGenAI).toHaveBeenNthCalledWith(1, {
          apiKey: 'test-api-key',
          apiVersion: 'v1beta',
        });
        expect(GoogleGenAI).toHaveBeenNthCalledWith(2, {
          apiKey: 'test-api-key',
          apiVersion: 'v1beta',
        });
      } finally {
        apiKeySpy.restore();
      }
    });
  });
});
