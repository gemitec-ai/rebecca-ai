import type { Storage } from '@google-cloud/storage';
import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
} from '@rebecca/types';
import { createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  GcsLoungeAttachmentStorageAdapter,
  LoungeAttachmentMemoryCache,
} from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import {
  BOT_CATALOG_MAX_PIXELS,
  BOT_CATALOG_MAX_PIXEL_EDGE,
  extractJpegExifOrientation,
  generateBotImageThumbnailWebp,
  validateAndConvertUserAttachmentToWebp,
} from '../../src/utils/loungeImage.utils';
import {
  createAttachmentInMemoryFirestore as createInMemoryFirestore,
  makeFakeJpegSofHeader,
  makeFakePngHeader,
  makeFakeWebpVp8xHeader,
  makeSolidImageBuffer,
} from '../helpers/loungeAttachmentFixtures.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-att-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      }),
    }),
  }),
}));

function injectJpegExifOrientation(
  jpeg: Buffer,
  orientation: number,
  bigEndian = false,
): Buffer {
  const tiffHeader = Buffer.alloc(26);
  tiffHeader.write(bigEndian ? 'MM' : 'II', 0, 'ascii');
  if (bigEndian) {
    tiffHeader.writeUInt16BE(42, 2);
    tiffHeader.writeUInt32BE(8, 4);
    tiffHeader.writeUInt16BE(1, 8);
    tiffHeader.writeUInt16BE(0x0112, 10);
    tiffHeader.writeUInt16BE(3, 12);
    tiffHeader.writeUInt32BE(1, 14);
    tiffHeader.writeUInt16BE(orientation, 18);
  } else {
    tiffHeader.writeUInt16LE(42, 2);
    tiffHeader.writeUInt32LE(8, 4);
    tiffHeader.writeUInt16LE(1, 8);
    tiffHeader.writeUInt16LE(0x0112, 10);
    tiffHeader.writeUInt16LE(3, 12);
    tiffHeader.writeUInt32LE(1, 14);
    tiffHeader.writeUInt16LE(orientation, 18);
  }
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiffHeader]);
  const app1 = Buffer.alloc(4 + exifPayload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(2 + exifPayload.length, 2);
  exifPayload.copy(app1, 4);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

describe('Private Lounge Attachment Image Processing & Storage Isolation', () => {
  describe('validateAndConvertUserAttachmentToWebp', () => {
    it.each([
      { format: 'png' as const, inW: 120, inH: 80, outW: 120, outH: 80, mime: 'image/png' },
      { format: 'jpeg' as const, inW: 1000, inH: 600, outW: 800, outH: 480, mime: 'image/jpeg' },
      { format: 'webp' as const, inW: 320, inH: 640, outW: 320, outH: 640, mime: 'image/webp' },
    ])(
      'converts $format ($inWx$inH) to compact WebP ($outWx$outH)',
      ({ format, inW, inH, outW, outH, mime }) => {
        const result = validateAndConvertUserAttachmentToWebp(
          makeSolidImageBuffer(inW, inH, format),
        );

        expect(result.mimeType).toBe('image/webp');
        expect(result.originalMimeType).toBe(mime);
        expect(result.width).toBe(outW);
        expect(result.height).toBe(outH);
        expect(result.webpBuffer.subarray(8, 12).toString('ascii')).toBe('WEBP');
      },
    );

    it('defaults JPEG EXIF orientation to 1 when APP1 Exif header is absent', () => {
      expect(extractJpegExifOrientation(makeSolidImageBuffer(120, 60, 'jpeg'))).toBe(1);
    });

    it.each([
      { orientation: 2, bigEndian: false, expectedW: 120, expectedH: 60 },
      { orientation: 3, bigEndian: false, expectedW: 120, expectedH: 60 },
      { orientation: 4, bigEndian: false, expectedW: 120, expectedH: 60 },
      { orientation: 5, bigEndian: false, expectedW: 60, expectedH: 120 },
      { orientation: 6, bigEndian: false, expectedW: 60, expectedH: 120 },
      { orientation: 7, bigEndian: false, expectedW: 60, expectedH: 120 },
      { orientation: 8, bigEndian: true, expectedW: 60, expectedH: 120 },
    ])(
      'applies EXIF orientation $orientation (bigEndian=$bigEndian) and strips Exif metadata',
      ({ orientation, bigEndian, expectedW, expectedH }) => {
        const landscape = makeSolidImageBuffer(120, 60, 'jpeg');
        const injected = injectJpegExifOrientation(landscape, orientation, bigEndian);

        expect(extractJpegExifOrientation(injected)).toBe(orientation);
        const out = validateAndConvertUserAttachmentToWebp(injected);
        expect(out.width).toBe(expectedW);
        expect(out.height).toBe(expectedH);
        expect(out.webpBuffer.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);
      },
    );

    it('rejects empty and oversized payloads before decoding', () => {
      expect(() => validateAndConvertUserAttachmentToWebp(Buffer.alloc(0))).toThrow(/empty/);
      expect(() =>
        validateAndConvertUserAttachmentToWebp(Buffer.alloc(LOUNGE_ATTACHMENT_MAX_BYTES + 1)),
      ).toThrow(
        expect.objectContaining({ statusCode: 413, code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE }),
      );
    });

    it.each([
      {
        label: 'SVG XML',
        payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
      },
      {
        label: 'GIF header',
        payload: Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00', 'binary'),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
      },
      {
        label: 'truncated PNG header',
        payload: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      },
      {
        label: 'header-only high-res PNG without pixel body',
        payload: makeFakePngHeader(5000, 3500),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      },
      {
        label: 'PNG decompression bomb (>6000px)',
        payload: makeFakePngHeader(6001, 6001),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
      },
      {
        label: 'WebP VP8X decompression bomb (>6000px)',
        payload: makeFakeWebpVp8xHeader(6001, 100),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
      },
      {
        label: 'JPEG SOF0 decompression bomb (>6000px)',
        payload: makeFakeJpegSofHeader(100, 6001),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
      },
      {
        label: 'PNG user attachment at Bot catalog dimensions (4224x7552 > 6000px)',
        payload: makeFakePngHeader(4224, 7552),
        code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
      },
    ])('rejects $label with $code', ({ payload, code }) => {
      expect(() => validateAndConvertUserAttachmentToWebp(payload)).toThrow(
        expect.objectContaining({ code }),
      );
    });

    it('decouples trusted Bot catalog limits from strict user attachment bounds', () => {
      expect(BOT_CATALOG_MAX_PIXEL_EDGE).toBe(10_000);
      expect(BOT_CATALOG_MAX_PIXELS).toBe(64_000_000);

      // Untrusted user attachment still rejects >6000px portrait images.
      const tallBotPng = makeSolidImageBuffer(200, 6100, 'png');
      expect(() => validateAndConvertUserAttachmentToWebp(tallBotPng)).toThrow(
        expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
      );

      // Trusted Bot catalog accepts >6000px portrait images up to 10000px / 64MP and downscales <=400px.
      const botThumb = generateBotImageThumbnailWebp(tallBotPng, 400);
      expect(botThumb.subarray(8, 12).toString('ascii')).toBe('WEBP');
      const webpInfo = validateAndConvertUserAttachmentToWebp(botThumb);
      expect(Math.max(webpInfo.width, webpInfo.height)).toBe(400);
      expect(webpInfo.width).toBe(13);
      expect(webpInfo.height).toBe(400);

      // 4224x7552 passes Bot catalog pre-decode limit check across PNG/WebP/JPEG (fails only at decode for header-only stubs).
      for (const stub of [
        makeFakePngHeader(4224, 7552),
        makeFakeWebpVp8xHeader(4224, 7552),
        makeFakeJpegSofHeader(4224, 7552),
      ]) {
        expect(() => generateBotImageThumbnailWebp(stub, 400)).toThrow(
          expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
        );
      }

      // Bot catalog still rejects decompression bombs beyond 10000px edge or 64MP.
      expect(() => generateBotImageThumbnailWebp(makeFakePngHeader(10_001, 100), 400)).toThrow(
        expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
      );
      expect(() => generateBotImageThumbnailWebp(makeFakePngHeader(8100, 8100), 400)).toThrow(
        expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
      );
    });
  });

  describe('attachment bucket config requirement', () => {
    it.each(['production', 'development'])(
      'requires LOUNGE_ATTACHMENT_BUCKET_NAME in %s outside emulator mode',
      (nodeEnv) => {
        expect(() =>
          loadLoungeRuntimeConfig({
            NODE_ENV: nodeEnv,
            GCP_PROJECT_ID: 'demo-rebecca-env',
            CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
            LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
            FIREBASE_WEB_API_KEY: 'key',
            FIREBASE_WEB_APP_ID: 'app',
            LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
            LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec',
            LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
            LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
            GEMINI_API_KEY: 'gem',
            LOUNGE_X_OAUTH2_CLIENT_ID: 'cid',
            LOUNGE_X_OAUTH2_CLIENT_SECRET: 'sec',
            IMAGE_BUCKET_NAME: 'demo-bot-images',
          }),
        ).toThrow(/LOUNGE_ATTACHMENT_BUCKET_NAME is required outside local emulator mode/);
      },
    );

    it('fails fast in createProductionLoungeDependencies when attachmentBucketName is unset outside emulator mode', () => {
      const configMissingBucket = {
        ...loadLoungeRuntimeConfig({
          NODE_ENV: 'development',
          GCP_PROJECT_ID: 'demo-rebecca-dev',
          CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
          LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
          FIREBASE_WEB_API_KEY: 'key',
          FIREBASE_WEB_APP_ID: 'app',
          LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
          LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec',
          GEMINI_API_KEY: 'gem',
          LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-bucket',
          IMAGE_BUCKET_NAME: 'demo-bot-images',
        }),
        attachmentBucketName: undefined,
      };
      const { firestore } = createInMemoryFirestore();

      expect(() =>
        createProductionLoungeDependencies({}, { config: configMissingBucket, firestore }),
      ).toThrow(/LOUNGE_ATTACHMENT_BUCKET_NAME is required outside local emulator mode/);
    });
  });

  describe('LoungeAttachmentMemoryCache', () => {
    it('isolates cache entries strictly by tenant uid and evicts LRU entries on capacity', () => {
      const cache = new LoungeAttachmentMemoryCache(2, 200, () => 1_000_000);
      cache.set('uid_a', 'att_1', Buffer.alloc(60, 1), 1_060_000);
      cache.set('uid_a', 'att_2', Buffer.alloc(60, 2), 1_060_000);

      expect(cache.get('uid_b', 'att_1')).toBeNull();
      expect(cache.get('uid_a', 'att_1')?.length).toBe(60);

      cache.set('uid_a', 'att_3', Buffer.alloc(60, 3), 1_060_000);
      expect(cache.get('uid_a', 'att_2')).toBeNull();
      expect(cache.get('uid_a', 'att_3')?.length).toBe(60);
    });

    it('skips already-expired or oversized payloads and purges expired entries on read', () => {
      let fakeNowMs = 1_000_000;
      const cache = new LoungeAttachmentMemoryCache(4, 100, () => fakeNowMs);

      cache.set('uid_a', 'att_expired', Buffer.alloc(10, 4), fakeNowMs - 1);
      cache.set('uid_a', 'att_oversized', Buffer.alloc(101, 5), fakeNowMs + 60_000);
      expect(cache.get('uid_a', 'att_expired')).toBeNull();
      expect(cache.get('uid_a', 'att_oversized')).toBeNull();

      cache.set('uid_a', 'att_live', Buffer.alloc(40, 6), fakeNowMs + 10_000);
      fakeNowMs += 10_000;
      expect(cache.get('uid_a', 'att_live')).toBeNull();
    });

    it('replaces existing entry bytes accurately and supports delete and clearForUid', () => {
      const cache = new LoungeAttachmentMemoryCache(4, 100, () => 1_000_000);
      cache.set('uid_a', 'att_1', Buffer.alloc(60, 1), 1_060_000);
      cache.set('uid_a', 'att_1', Buffer.alloc(50, 2), 1_060_000);
      cache.set('uid_a', 'att_2', Buffer.alloc(50, 3), 1_060_000);

      expect(cache.get('uid_a', 'att_1')).toEqual(Buffer.alloc(50, 2));
      cache.delete('uid_a', 'att_1');
      expect(cache.get('uid_a', 'att_1')).toBeNull();
      cache.clearForUid('   ');
      cache.clearForUid('uid_a');
      expect(cache.get('uid_a', 'att_2')).toBeNull();
    });
  });

  describe('GcsLoungeAttachmentStorageAdapter', () => {
    it('fails fast when bucket name is empty or whitespace', () => {
      expect(() => new GcsLoungeAttachmentStorageAdapter('   ')).toThrow(/must not be empty/);
    });

    it('saves, reads, returns null on 404, and deletes single objects and user prefixes', async () => {
      const saveMock = jest.fn().mockResolvedValue(undefined);
      const downloadMock = jest
        .fn()
        .mockResolvedValueOnce([Buffer.from('webp-bytes')])
        .mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 404 }));
      const deleteMock = jest.fn().mockResolvedValue(undefined);
      const deleteFilesMock = jest.fn().mockResolvedValue(undefined);
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            save: saveMock,
            download: downloadMock,
            delete: deleteMock,
          }),
          deleteFiles: deleteFilesMock,
        }),
      } as unknown as Storage;

      const adapter = new GcsLoungeAttachmentStorageAdapter('private-bucket', mockStorage);
      await adapter.saveWebpObject('lounge-attachments/uid_a/att_1.webp', Buffer.from('abc'));
      expect(saveMock).toHaveBeenCalledWith(expect.any(Buffer), {
        resumable: false,
        metadata: {
          contentType: 'image/webp',
          cacheControl: 'private, no-store',
        },
      });
      expect(await adapter.readWebpObject('lounge-attachments/uid_a/att_1.webp')).toEqual(
        Buffer.from('webp-bytes'),
      );
      expect(await adapter.readWebpObject('lounge-attachments/uid_a/missing.webp')).toBeNull();
      await adapter.deleteObject('lounge-attachments/uid_a/att_1.webp');
      await adapter.deletePrefix('lounge-attachments/uid_a/');
      expect(deleteMock).toHaveBeenCalledWith({ ignoreNotFound: true });
      expect(deleteFilesMock).toHaveBeenCalledWith({
        prefix: 'lounge-attachments/uid_a/',
        force: true,
      });
    });

    it('wraps non-404 GCS save, read, delete, and deletePrefix errors with cause', async () => {
      const boom = Object.assign(new Error('gcs unavailable'), { code: 503 });
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            save: jest.fn().mockRejectedValue(boom),
            download: jest.fn().mockRejectedValue(boom),
            delete: jest.fn().mockRejectedValue(boom),
          }),
          deleteFiles: jest.fn().mockRejectedValue(boom),
        }),
      } as unknown as Storage;

      const adapter = new GcsLoungeAttachmentStorageAdapter('private-bucket', mockStorage);
      await expect(
        adapter.saveWebpObject('lounge-attachments/uid_a/att_1.webp', Buffer.from('abc')),
      ).rejects.toMatchObject({ cause: boom });
      await expect(
        adapter.readWebpObject('lounge-attachments/uid_a/att_1.webp'),
      ).rejects.toMatchObject({ cause: boom });
      await expect(
        adapter.deleteObject('lounge-attachments/uid_a/att_1.webp'),
      ).rejects.toMatchObject({ cause: boom });
      await expect(adapter.deletePrefix('lounge-attachments/uid_a/')).rejects.toMatchObject({
        cause: boom,
      });
    });
  });
});
