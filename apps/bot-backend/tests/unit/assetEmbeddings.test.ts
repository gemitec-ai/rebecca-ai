import {
  DEFAULT_EMBEDDING_DIMENSION,
  IMAGE_EMBEDDING_DIMENSION,
  detectRasterImageMimeType,
  isMultimodalEmbeddingImageMimeType,
  isValidEmbeddingVector,
  isValidImageEmbeddingVector,
} from '@rebecca/types';
import { AssetEmbeddingsUseCase } from '../../src/features/assets/usecase';
import { AssetEmbeddingsController } from '../../src/features/assets/controller';
import { createAssetEmbeddingsRouter, createAssetEmbeddingsModule } from '../../src/features/assets';
import { createMockDeps } from './core/testUtils';
import { Request, Response } from 'express';

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP_HEADER = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary');
const GIF87_HEADER = Buffer.from('GIF87a\x01\x00\x01\x00', 'binary');
const GIF_HEADER = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');

describe('detectRasterImageMimeType', () => {
  it('detects JPEG, PNG, WebP, GIF87a, and GIF89a magic bytes and returns null for invalid/truncated/non-raster buffers', () => {
    expect(detectRasterImageMimeType(JPEG_HEADER)).toBe('image/jpeg');
    expect(detectRasterImageMimeType(PNG_HEADER)).toBe('image/png');
    expect(detectRasterImageMimeType(WEBP_HEADER)).toBe('image/webp');
    expect(detectRasterImageMimeType(GIF87_HEADER)).toBe('image/gif');
    expect(detectRasterImageMimeType(GIF_HEADER)).toBe('image/gif');

    const invalidInputs = [
      Buffer.alloc(0),
      Buffer.from([0xff, 0xd8]), // truncated JPEG (2 bytes)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]), // truncated PNG (7 bytes)
      Buffer.from('RIFF\x24\x00\x00\x00WEB', 'binary'), // truncated WebP (11 bytes)
      Buffer.from('RIFF\x24\x00\x00\x00WAVE', 'binary'), // RIFF WAVE, not WebP
      Buffer.from('GIF88a\x01\x00\x01\x00', 'binary'), // invalid GIF version
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      Buffer.from('<html><body>hi</body></html>'),
      Buffer.from('not-an-image'),
    ];
    for (const bad of invalidInputs) {
      expect(detectRasterImageMimeType(bad)).toBeNull();
    }
  });
});

describe('isMultimodalEmbeddingImageMimeType', () => {
  it('accepts JPEG, PNG, and WebP while rejecting GIF and null', () => {
    expect(isMultimodalEmbeddingImageMimeType('image/jpeg')).toBe(true);
    expect(isMultimodalEmbeddingImageMimeType('image/png')).toBe(true);
    expect(isMultimodalEmbeddingImageMimeType('image/webp')).toBe(true);
    expect(isMultimodalEmbeddingImageMimeType('image/gif')).toBe(false);
    expect(isMultimodalEmbeddingImageMimeType(null)).toBe(false);
  });
});

describe('isValidEmbeddingVector', () => {
  it('validates default 768-dim and custom-dimension finite non-zero vectors', () => {
    const valid768 = Array.from({ length: DEFAULT_EMBEDDING_DIMENSION }, (_, i) => 0.01 + i * 0.0001);
    expect(isValidEmbeddingVector(valid768)).toBe(true);
    expect(isValidEmbeddingVector([0.1, 0, -0.2], 3)).toBe(true);
    expect(isValidEmbeddingVector([0, 0, 0], 3)).toBe(false);
    expect(isValidEmbeddingVector([0.1, 0.2], 3)).toBe(false);
    expect(isValidEmbeddingVector([0.1, Number.NaN, 0.2], 3)).toBe(false);
    expect(isValidEmbeddingVector('not-an-array', 3)).toBe(false);
  });
});

describe('isValidImageEmbeddingVector', () => {
  const makeValidVector = (seed = 0.01): number[] =>
    Array.from({ length: IMAGE_EMBEDDING_DIMENSION }, (_, i) => seed + i * 0.0001);

  it('accepts finite non-zero 768-dim vectors and rejects empty, wrong-dim, all-zero, NaN, ±Infinity, non-numeric, and non-array inputs', () => {
    expect(isValidImageEmbeddingVector(makeValidVector())).toBe(true);
    expect(isValidImageEmbeddingVector(null)).toBe(false);
    expect(isValidImageEmbeddingVector([])).toBe(false);
    expect(isValidImageEmbeddingVector(new Array(767).fill(0.1))).toBe(false);
    expect(isValidImageEmbeddingVector(new Array(769).fill(0.1))).toBe(false);
    expect(isValidImageEmbeddingVector(new Array(768).fill(0))).toBe(false);

    const withNaN = makeValidVector();
    withNaN[0] = Number.NaN;
    expect(isValidImageEmbeddingVector(withNaN)).toBe(false);

    const withPosInf = makeValidVector();
    withPosInf[5] = Number.POSITIVE_INFINITY;
    expect(isValidImageEmbeddingVector(withPosInf)).toBe(false);

    const withNegInf = makeValidVector();
    withNegInf[6] = Number.NEGATIVE_INFINITY;
    expect(isValidImageEmbeddingVector(withNegInf)).toBe(false);

    const withString: unknown[] = [...makeValidVector()];
    withString[7] = '0.1';
    expect(isValidImageEmbeddingVector(withString)).toBe(false);
  });
});

describe('Asset Embeddings Batch', () => {
  let deps: any;

  beforeEach(() => {
    jest.clearAllMocks();
    deps = createMockDeps();
  });

  describe('AssetEmbeddingsUseCase', () => {
    it('should complete with zero counts when no assets are pending embeddings', async () => {
      deps.assetRepo.getAssetsPendingEmbedding.mockResolvedValueOnce([]);

      const useCase = new AssetEmbeddingsUseCase(deps);
      const result = await useCase.execute();

      expect(result).toEqual({
        status: 'success',
        processed: 0,
        failed: 0,
        totalPending: 0,
      });
      expect(deps.storage.downloadImage).not.toHaveBeenCalled();
      expect(deps.geminiEmbedding.generateMultimodalEmbedding).not.toHaveBeenCalled();
      expect(deps.assetRepo.updateAssetEmbedding).not.toHaveBeenCalled();
    });

    it('should download image binaries, generate multimodal embeddings, and update firestore for pending assets', async () => {
      deps.assetRepo.getAssetsPendingEmbedding.mockResolvedValueOnce([
        { id: 'img_001', caption: '笑顔のレベッカ', url: 'gs://test-bucket/images/img_001.jpg' },
        { id: 'img_002', caption: '夕焼け空とビル街', url: 'gs://test-bucket/images/img_002.png' },
      ]);
      const mockVector1 = new Array(768).fill(0.1);
      const mockVector2 = new Array(768).fill(0.2);
      deps.storage.downloadImage
        .mockResolvedValueOnce(JPEG_HEADER)
        .mockResolvedValueOnce(PNG_HEADER);
      deps.geminiEmbedding.generateMultimodalEmbedding
        .mockResolvedValueOnce(mockVector1)
        .mockResolvedValueOnce(mockVector2);

      const useCase = new AssetEmbeddingsUseCase(deps);
      const result = await useCase.execute();

      expect(result).toEqual({
        status: 'success',
        processed: 2,
        failed: 0,
        totalPending: 2,
      });
      expect(deps.storage.downloadImage).toHaveBeenCalledWith('gs://test-bucket/images/img_001.jpg');
      expect(deps.storage.downloadImage).toHaveBeenCalledWith('gs://test-bucket/images/img_002.png');
      expect(deps.geminiEmbedding.generateMultimodalEmbedding).toHaveBeenCalledWith('笑顔のレベッカ', JPEG_HEADER, 'image/jpeg');
      expect(deps.geminiEmbedding.generateMultimodalEmbedding).toHaveBeenCalledWith('夕焼け空とビル街', PNG_HEADER, 'image/png');
      expect(deps.assetRepo.updateAssetEmbedding).toHaveBeenCalledWith('img_001', mockVector1);
      expect(deps.assetRepo.updateAssetEmbedding).toHaveBeenCalledWith('img_002', mockVector2);
    });

    it('should handle empty vector, invalid vector, GIF/unknown binary format, download error, and Gemini exceptions gracefully without aborting remaining items', async () => {
      deps.assetRepo.getAssetsPendingEmbedding.mockResolvedValueOnce([
        { id: 'img_fail_empty', caption: '空ベクトルが返る', url: 'gs://test-bucket/images/a.jpg' },
        { id: 'img_fail_dims', caption: '次元数不正ベクトル', url: 'gs://test-bucket/images/a2.jpg' },
        { id: 'img_fail_gif', caption: 'GIFは非対応', url: 'gs://test-bucket/images/anim.gif' },
        { id: 'img_fail_format', caption: '不正バイナリ', url: 'gs://test-bucket/images/b.bin' },
        { id: 'img_fail_download', caption: 'ダウンロード失敗', url: 'gs://test-bucket/images/dl.jpg' },
        { id: 'img_fail_error', caption: 'エラーが起きる', url: 'gs://test-bucket/images/c.webp' },
        { id: 'img_success', caption: '成功する', url: 'gs://test-bucket/images/d.webp' },
      ]);
      const mockVector = new Array(768).fill(0.5);
      deps.storage.downloadImage
        .mockResolvedValueOnce(JPEG_HEADER)
        .mockResolvedValueOnce(JPEG_HEADER)
        .mockResolvedValueOnce(GIF_HEADER)
        .mockResolvedValueOnce(Buffer.from('invalid-bytes'))
        .mockRejectedValueOnce(new Error('GCS download failed'))
        .mockResolvedValueOnce(WEBP_HEADER)
        .mockResolvedValueOnce(WEBP_HEADER);
      deps.geminiEmbedding.generateMultimodalEmbedding
        .mockResolvedValueOnce([]) // empty
        .mockResolvedValueOnce([0.1, 0.2]) // wrong dimension
        .mockRejectedValueOnce(new Error('Rate limit exceeded')) // throws
        .mockResolvedValueOnce(mockVector); // succeeds

      const useCase = new AssetEmbeddingsUseCase(deps);
      const result = await useCase.execute();

      expect(result).toEqual({
        status: 'success',
        processed: 1,
        failed: 6,
        totalPending: 7,
      });
      expect(deps.assetRepo.updateAssetEmbedding).toHaveBeenCalledTimes(1);
      expect(deps.assetRepo.updateAssetEmbedding).toHaveBeenCalledWith('img_success', mockVector);
    });

    it('should decode valid base64 data-URI assets without calling storage.downloadImage and fail on malformed data URIs', async () => {
      const validDataUri = `data:image/png;base64,${PNG_HEADER.toString('base64')}`;
      const mockVector = new Array(768).fill(0.25);
      deps.assetRepo.getAssetsPendingEmbedding.mockResolvedValueOnce([
        { id: 'img_data_uri_ok', caption: 'Data URI image', url: validDataUri },
        { id: 'img_data_uri_bad', caption: 'Malformed Data URI', url: 'data:image/png;notbase64,oops' },
        { id: 'img_data_uri_empty', caption: 'Empty Data URI', url: 'data:image/png;base64,   ' },
      ]);
      deps.geminiEmbedding.generateMultimodalEmbedding.mockResolvedValueOnce(mockVector);

      const useCase = new AssetEmbeddingsUseCase(deps);
      const result = await useCase.execute();

      expect(deps.storage.downloadImage).not.toHaveBeenCalled();
      expect(deps.geminiEmbedding.generateMultimodalEmbedding).toHaveBeenCalledTimes(1);
      expect(deps.geminiEmbedding.generateMultimodalEmbedding).toHaveBeenCalledWith('Data URI image', PNG_HEADER, 'image/png');
      expect(deps.assetRepo.updateAssetEmbedding).toHaveBeenCalledWith('img_data_uri_ok', mockVector);
      expect(result).toEqual({
        status: 'success',
        processed: 1,
        failed: 2,
        totalPending: 3,
      });
    });

    it('should rethrow errors if getAssetsPendingEmbedding fails', async () => {
      deps.assetRepo.getAssetsPendingEmbedding.mockRejectedValueOnce(new Error('Firestore connection failed'));

      const useCase = new AssetEmbeddingsUseCase(deps);
      await expect(useCase.execute()).rejects.toThrow('Firestore connection failed');
    });
  });

  describe('AssetEmbeddingsController', () => {
    it('should respond with 200 and result on success', async () => {
      const mockUseCase = {
        execute: jest.fn().mockResolvedValue({ status: 'success', processed: 1, failed: 0, totalPending: 1 }),
      } as unknown as AssetEmbeddingsUseCase;

      const controller = new AssetEmbeddingsController(mockUseCase);
      const req = {} as Request;
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await controller.handle(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ status: 'success', processed: 1, failed: 0, totalPending: 1 });
    });

    it('should respond with 500 when usecase throws', async () => {
      const mockUseCase = {
        execute: jest.fn().mockRejectedValue(new Error('Fatal batch error')),
      } as unknown as AssetEmbeddingsUseCase;

      const controller = new AssetEmbeddingsController(mockUseCase);
      const req = {} as Request;
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await controller.handle(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });

  describe('createAssetEmbeddingsModule & Router', () => {
    it('should configure GET and POST routes properly', () => {
      const router = createAssetEmbeddingsModule(deps);
      expect(router).toBeDefined();

      const controller = new AssetEmbeddingsController({ execute: jest.fn() } as any);
      const configuredRouter = createAssetEmbeddingsRouter(controller);
      expect(configuredRouter).toBeDefined();
    });
  });
});
