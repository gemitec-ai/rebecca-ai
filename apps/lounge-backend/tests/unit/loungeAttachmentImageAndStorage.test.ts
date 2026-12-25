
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
import { GcsLoungeAttachmentStorageAdapter, LoungeAttachmentMemoryCache } from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';

import { extractJpegExifOrientation, validateAndConvertUserAttachmentToWebp } from '../../src/utils/loungeImage.utils';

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

describe('Private Lounge Attachment Image Processing & Storage Isolation', () => {
  it('validates, strips metadata, downscales above 800px, and converts PNG/JPEG/WebP into compact WebP', () => {
    const pngSmall = makeSolidImageBuffer(120, 80, 'png');
    const convertedPng = validateAndConvertUserAttachmentToWebp(pngSmall);
    expect(convertedPng.mimeType).toBe('image/webp');
    expect(convertedPng.originalMimeType).toBe('image/png');
    expect(convertedPng.width).toBe(120);
    expect(convertedPng.height).toBe(80);
    expect(convertedPng.webpBuffer.subarray(8, 12).toString('ascii')).toBe('WEBP');

    const jpegLarge = makeSolidImageBuffer(1000, 600, 'jpeg');
    const convertedJpeg = validateAndConvertUserAttachmentToWebp(jpegLarge);
    expect(convertedJpeg.mimeType).toBe('image/webp');
    expect(convertedJpeg.originalMimeType).toBe('image/jpeg');
    expect(convertedJpeg.width).toBe(800);
    expect(convertedJpeg.height).toBe(480);

    const webpBuf = makeSolidImageBuffer(320, 640, 'webp');
    const convertedWebp = validateAndConvertUserAttachmentToWebp(webpBuf);
    expect(convertedWebp.originalMimeType).toBe('image/webp');
    expect(convertedWebp.width).toBe(320);
    expect(convertedWebp.height).toBe(640);
  });

  it('auto-rotates JPEG pixels according to EXIF Orientation (1..8) before stripping EXIF metadata', () => {
    const injectJpegExifOrientation = (jpeg: Buffer, orientation: number, bigEndian = false): Buffer => {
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
    };

    const landscapeJpeg = makeSolidImageBuffer(120, 60, 'jpeg');
    expect(extractJpegExifOrientation(landscapeJpeg)).toBe(1);

    const rotatedPortrait6 = injectJpegExifOrientation(landscapeJpeg, 6, false);
    expect(extractJpegExifOrientation(rotatedPortrait6)).toBe(6);
    const out6 = validateAndConvertUserAttachmentToWebp(rotatedPortrait6);
    expect(out6.width).toBe(60);
    expect(out6.height).toBe(120);
    // Stripped WebP output must not contain APP1 Exif header bytes
    expect(out6.webpBuffer.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);

    const rotatedPortrait8 = injectJpegExifOrientation(landscapeJpeg, 8, true);
    expect(extractJpegExifOrientation(rotatedPortrait8)).toBe(8);
    const out8 = validateAndConvertUserAttachmentToWebp(rotatedPortrait8);
    expect(out8.width).toBe(60);
    expect(out8.height).toBe(120);

    for (const orientation of [2, 3, 4, 5, 7]) {
      const injected = injectJpegExifOrientation(landscapeJpeg, orientation, false);
      const out = validateAndConvertUserAttachmentToWebp(injected);
      expect(out.width).toBe(orientation >= 5 ? 60 : 120);
      expect(out.height).toBe(orientation >= 5 ? 120 : 60);
    }
  });

  it('rejects oversized, SVG/GIF, corrupt, and >6000x6000 decompression bomb payloads fail-fast before decoding', () => {
    expect(() => validateAndConvertUserAttachmentToWebp(Buffer.alloc(0))).toThrow(/empty/);
    expect(() =>
      validateAndConvertUserAttachmentToWebp(Buffer.alloc(LOUNGE_ATTACHMENT_MAX_BYTES + 1)),
    ).toThrow(expect.objectContaining({ statusCode: 413, code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE }));

    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(() => validateAndConvertUserAttachmentToWebp(svgPayload)).toThrow(
      expect.objectContaining({ statusCode: 400, code: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE }),
    );

    const gifHeader = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00', 'binary');
    expect(() => validateAndConvertUserAttachmentToWebp(gifHeader)).toThrow(
      expect.objectContaining({ statusCode: 400, code: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE }),
    );

    const pngAllowedHighRes = makeFakePngHeader(5000, 3500);
    expect(() => validateAndConvertUserAttachmentToWebp(pngAllowedHighRes)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
    );

    const pngBomb = makeFakePngHeader(6001, 6001);
    expect(() => validateAndConvertUserAttachmentToWebp(pngBomb)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
    );

    const webpBomb = makeFakeWebpVp8xHeader(6001, 100);
    expect(() => validateAndConvertUserAttachmentToWebp(webpBomb)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
    );

    const jpegBomb = makeFakeJpegSofHeader(100, 6001);
    expect(() => validateAndConvertUserAttachmentToWebp(jpegBomb)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED }),
    );

    const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(() => validateAndConvertUserAttachmentToWebp(truncatedPng)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
    );
  });

  it('requires LOUNGE_ATTACHMENT_BUCKET_NAME outside local emulator mode and enforces strict GCS & tenant-scoped cache isolation', async () => {
    expect(() =>
      loadLoungeRuntimeConfig({
        NODE_ENV: 'production',
        GCP_PROJECT_ID: 'demo-rebecca-prod',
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

    expect(() =>
      loadLoungeRuntimeConfig({
        NODE_ENV: 'development',
        GCP_PROJECT_ID: 'demo-rebecca-dev',
        CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
        LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
        FIREBASE_WEB_API_KEY: 'key',
        FIREBASE_WEB_APP_ID: 'app',
        LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'sec',
        GEMINI_API_KEY: 'gem',
        IMAGE_BUCKET_NAME: 'demo-bot-images',
      }),
    ).toThrow(/LOUNGE_ATTACHMENT_BUCKET_NAME is required outside local emulator mode/);

    const nonEmulatorConfigMissingBucket = {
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
    const { firestore: nonEmuFirestore } = createInMemoryFirestore();
    expect(() =>
      createProductionLoungeDependencies({}, { config: nonEmulatorConfigMissingBucket, firestore: nonEmuFirestore }),
    ).toThrow(/LOUNGE_ATTACHMENT_BUCKET_NAME is required outside local emulator mode/);

    let fakeNowMs = 1_000_000;
    const cache = new LoungeAttachmentMemoryCache(2, 200, () => fakeNowMs);
    cache.set('uid_a', 'att_1', Buffer.alloc(60, 1), fakeNowMs + 60_000);
    cache.set('uid_a', 'att_2', Buffer.alloc(60, 2), fakeNowMs + 60_000);
    // Foreign tenant cannot read uid_a's cached attachment even with same attachmentId.
    expect(cache.get('uid_b', 'att_1')).toBeNull();
    expect(cache.get('uid_a', 'att_1')?.length).toBe(60);
    cache.set('uid_a', 'att_3', Buffer.alloc(60, 3), fakeNowMs + 60_000); // Evicts LRU ('uid_a:att_2')
    expect(cache.get('uid_a', 'att_2')).toBeNull();
    // Already-expired TTL is skipped and advancing past expireAtMs evicts hot entries cleanly
    cache.set('uid_a', 'att_already_expired', Buffer.alloc(10, 4), fakeNowMs - 1);
    expect(cache.get('uid_a', 'att_already_expired')).toBeNull();
    fakeNowMs += 70_000;
    expect(cache.get('uid_a', 'att_1')).toBeNull();
    cache.clearForUid('uid_a');
    expect(cache.get('uid_a', 'att_3')).toBeNull();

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

    const gcsAdapter = new GcsLoungeAttachmentStorageAdapter('private-bucket', mockStorage);
    await gcsAdapter.saveWebpObject('lounge-attachments/uid_a/att_1.webp', Buffer.from('abc'));
    expect(saveMock).toHaveBeenCalledWith(expect.any(Buffer), {
      resumable: false,
      metadata: {
        contentType: 'image/webp',
        cacheControl: 'private, no-store',
      },
    });
    expect(await gcsAdapter.readWebpObject('lounge-attachments/uid_a/att_1.webp')).toEqual(
      Buffer.from('webp-bytes'),
    );
    expect(await gcsAdapter.readWebpObject('lounge-attachments/uid_a/missing.webp')).toBeNull();
    await gcsAdapter.deleteObject('lounge-attachments/uid_a/att_1.webp');
    await gcsAdapter.deletePrefix('lounge-attachments/uid_a/');
    expect(deleteMock).toHaveBeenCalledWith({ ignoreNotFound: true });
    expect(deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'lounge-attachments/uid_a/',
      force: true,
    });
  });

});
