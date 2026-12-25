import * as storageModule from '@google-cloud/storage';
import { Storage } from '@google-cloud/storage';
import { PassThroughClient } from 'google-auth-library';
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

  const createService = (emulatorHost?: string, allowLocalStorageEmulator = true) =>
    new GcsStorageService(
      { bucketName: 'rebecca-ai-gal-images', emulatorHost, allowLocalStorageEmulator },
      mockStorageClient,
    );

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

    it('should return emulator media url when http://-prefixed emulatorHost is injected in explicit dev/test mode', async () => {
      const service = createService('http://127.0.0.1:9199', true);
      const url = await service.generateSignedUrl('gs://rebecca-ai-gal-images/rewards/card.png');
      expect(url).toBe(
        'http://127.0.0.1:9199/v0/b/rebecca-ai-gal-images/o/rewards%2Fcard.png?alt=media',
      );
      expect(mockFile.getSignedUrl).not.toHaveBeenCalled();
    });

    it('should ignore emulatorHost and return v4 signed URL when allowLocalStorageEmulator is false or omitted', async () => {
      const prodService = createService('127.0.0.1:9199', false);
      expect(await prodService.generateSignedUrl('rewards/card.png')).toBe(
        'https://signed.url/image.png',
      );
      const omittedService = new GcsStorageService(
        { bucketName: 'rebecca-ai-gal-images', emulatorHost: '127.0.0.1:9199' },
        mockStorageClient,
      );
      expect(await omittedService.generateSignedUrl('rewards/card.png')).toBe(
        'https://signed.url/image.png',
      );
      expect(mockFile.getSignedUrl).toHaveBeenCalledTimes(2);
    });

    it('should reject blank, malformed, credentialed, non-http, portless, port-0, and non-loopback emulatorHost values', () => {
      for (const bad of [
        '   ',
        'http://[::1',
        'http://' + ['user', 'pass'].join(':') + '@127.0.0.1:9199',
        'https://127.0.0.1:9199',
        'http://127.0.0.1',
        'http://127.0.0.1:0',
        'http://169.254.169.254:80',
        'evil.example:9199',
      ]) {
        expect(() => createService(bad, true)).toThrow();
      }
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

  describe('default Storage client construction', () => {
    it('constructs default authenticated Storage without authClient when emulatorHost is unset', () => {
      const ctorSpy = jest
        .spyOn(storageModule, 'Storage')
        .mockImplementation(() => mockStorageClient);
      try {
        new GcsStorageService({
          bucketName: 'rebecca-ai-gal-images',
          allowLocalStorageEmulator: false,
        });
        expect(ctorSpy).toHaveBeenCalledWith();
      } finally {
        ctorSpy.mockRestore();
      }
    });

    it('never attaches PassThroughClient when allowLocalStorageEmulator is false or omitted even if emulatorHost is set', () => {
      const ctorSpy = jest
        .spyOn(storageModule, 'Storage')
        .mockImplementation(() => mockStorageClient);
      try {
        new GcsStorageService({
          bucketName: 'rebecca-ai-gal-images',
          emulatorHost: '127.0.0.1:9199',
          allowLocalStorageEmulator: false,
        });
        new GcsStorageService({
          bucketName: 'rebecca-ai-gal-images',
          emulatorHost: '127.0.0.1:9199',
        });
        expect(ctorSpy).toHaveBeenCalledTimes(2);
        expect(ctorSpy).toHaveBeenNthCalledWith(1);
        expect(ctorSpy).toHaveBeenNthCalledWith(2);
      } finally {
        ctorSpy.mockRestore();
      }
    });

    it('attaches apiEndpoint and PassThroughClient when emulatorHost is set in explicit dev/test mode', () => {
      const ctorSpy = jest
        .spyOn(storageModule, 'Storage')
        .mockImplementation(() => mockStorageClient);
      try {
        new GcsStorageService({
          bucketName: 'rebecca-ai-gal-images',
          emulatorHost: '127.0.0.1:9199',
          allowLocalStorageEmulator: true,
        });
        expect(ctorSpy).toHaveBeenCalledTimes(1);
        const callArg = ctorSpy.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(callArg['apiEndpoint']).toBe('http://127.0.0.1:9199');
        expect(callArg['authClient']).toBeInstanceOf(PassThroughClient);
      } finally {
        ctorSpy.mockRestore();
      }
    });
  });
});
