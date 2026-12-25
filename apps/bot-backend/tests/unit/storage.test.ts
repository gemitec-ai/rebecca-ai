import { Storage } from '@google-cloud/storage';
import { GcsStorageService } from '../../src/services/storage';

describe('GcsStorageService', () => {
  let mockFile: {
    save: jest.Mock;
    download: jest.Mock;
    getSignedUrl: jest.Mock;
  };
  let mockBucket: {
    name: string;
    file: jest.Mock;
  };
  let mockStorageClient: Storage;

  beforeEach(() => {
    jest.clearAllMocks();
    mockFile = {
      save: jest.fn().mockResolvedValue(undefined),
      download: jest.fn().mockResolvedValue([Buffer.from('test')]),
      getSignedUrl: jest.fn().mockResolvedValue(['https://signed.url/image.png']),
    };
    mockBucket = {
      name: 'rebecca-ai-gal-images',
      file: jest.fn().mockReturnValue(mockFile),
    };
    mockStorageClient = {
      bucket: jest.fn().mockReturnValue(mockBucket),
    } as unknown as Storage;
  });

  const createService = (emulatorHost?: string) =>
    new GcsStorageService({ bucketName: 'rebecca-ai-gal-images', emulatorHost }, mockStorageClient);

  describe('uploadImage', () => {
    it('should upload image and return internal gs:// URI', async () => {
      const service = createService();
      const result = await service.uploadImage('hash123', Buffer.from('test'), 'image/jpeg');
      expect(result).toBe('gs://rebecca-ai-gal-images/images/hash123');
      expect(mockFile.save).toHaveBeenCalled();
    });

    it('should propagate errors if upload fails', async () => {
      const service = createService();
      mockFile.save.mockRejectedValue(new Error('upload failed'));
      await expect(service.uploadImage('hash123', Buffer.from('test'), 'image/jpeg')).rejects.toThrow(
        'upload failed',
      );
    });
  });

  describe('downloadImage', () => {
    it('should download image and return buffer', async () => {
      const service = createService();
      const buffer = await service.downloadImage('hash123');
      expect(buffer.toString()).toBe('test');
      expect(mockFile.download).toHaveBeenCalled();
    });

    it('should propagate errors if download fails', async () => {
      const service = createService();
      mockFile.download.mockRejectedValue(new Error('download failed'));
      await expect(service.downloadImage('hash123')).rejects.toThrow('download failed');
    });

    it('should reject gs:// URIs from foreign buckets or with path traversal', async () => {
      const service = createService();
      await expect(service.downloadImage('gs://attacker-bucket/secret.png')).rejects.toThrow(
        'Disallowed storage bucket',
      );
      await expect(service.downloadImage('gs://rebecca-ai-gal-images/../secret.png')).rejects.toThrow(
        'Path traversal detected',
      );
    });
  });

  describe('generateSignedUrl', () => {
    it('should generate signed url with normalized path from gsUri', async () => {
      const service = createService();
      const url = await service.generateSignedUrl('gs://rebecca-ai-gal-images/rewards/card.png', 15);
      expect(url).toBe('https://signed.url/image.png');
      expect(mockBucket.file).toHaveBeenCalledWith('rewards/card.png');
      expect(mockFile.getSignedUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 'v4',
          action: 'read',
        }),
      );
    });

    it('should generate signed url with plain relative path', async () => {
      const service = createService();
      const url = await service.generateSignedUrl('/rewards/card.png');
      expect(url).toBe('https://signed.url/image.png');
      expect(mockBucket.file).toHaveBeenCalledWith('rewards/card.png');
    });

    it('should return emulator media url when emulatorHost is injected', async () => {
      const service = createService('127.0.0.1:9199');
      const url = await service.generateSignedUrl('gs://rebecca-ai-gal-images/rewards/card.png');
      expect(url).toBe(
        'http://127.0.0.1:9199/v0/b/rebecca-ai-gal-images/o/rewards%2Fcard.png?alt=media',
      );
      expect(mockFile.getSignedUrl).not.toHaveBeenCalled();
    });

    it('should reject traversal paths even in emulator mode', async () => {
      const service = createService('127.0.0.1:9199');
      await expect(service.generateSignedUrl('../secret.png')).rejects.toThrow(
        'Invalid storage path for signed URL',
      );
    });

    it('should throw fail-fast error when getSignedUrl fails instead of returning unsigned URL', async () => {
      const service = createService();
      mockFile.getSignedUrl.mockRejectedValue(new Error('IAM signBlob denied'));
      await expect(service.generateSignedUrl('rewards/card.png')).rejects.toThrow(
        'Failed to generate signed URL for rewards/card.png',
      );
    });
  });
});
