import type { GoogleGenAI, Part } from '@google/genai';
import type { Storage } from '@google-cloud/storage';
import { Timestamp, type Firestore } from '@google-cloud/firestore';
import { PhotonImage } from '@silvia-odwyer/photon-node';
import type { Response } from 'express';
import request from 'supertest';
import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
  LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
  LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
  type LoungeMessageDoc,
  type LoungeUserDisclaimerConsent,
} from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig, loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import {
  GcsLoungeAttachmentStorageAdapter,
  InMemoryLoungeAttachmentStorageAdapter,
  LoungeAttachmentMemoryCache,
} from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import { LoungeAttachmentController } from '../../src/features/attachments/controllers/loungeAttachment.controller';
import { FirestoreLoungeAttachmentRepository } from '../../src/features/attachments/repositories/loungeAttachment.repository';
import { LoungeAttachmentUseCase } from '../../src/features/attachments/usecases/loungeAttachment.usecase';
import type { LoungeAuthenticatedRequest } from '../../src/middleware/loungeAuth';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { LocalEmulatorLoungeAiAdapter } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import { composeLoungeDialoguePrompt } from '../../src/features/sessions/domain/loungePrompt.composer';
import {
  extractJpegExifOrientation,
  validateAndConvertUserAttachmentToWebp,
} from '../../src/utils/loungeImage.utils';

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

type DocMap = Map<string, Map<string, Record<string, unknown>>>;

function cloneFirestoreValue(val: unknown): unknown {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (val instanceof Timestamp || val instanceof Date) {
    return val;
  }
  if (typeof (val as { toArray?: unknown }).toArray === 'function') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(cloneFirestoreValue);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = cloneFirestoreValue(v);
  }
  return out;
}

function createInMemoryFirestore(): { firestore: Firestore; collectionsMap: DocMap } {
  const collectionsMap: DocMap = new Map();
  const getCollectionStore = (name: string): Map<string, Record<string, unknown>> => {
    let col = collectionsMap.get(name);
    if (!col) {
      col = new Map();
      collectionsMap.set(name, col);
    }
    return col;
  };

  const applyConverterToFirestore = (
    converter: { toFirestore?: (data: unknown) => Record<string, unknown> } | undefined,
    data: Record<string, unknown>,
  ): Record<string, unknown> => {
    const raw = converter?.toFirestore ? converter.toFirestore(data) : { ...data };
    return cloneFirestoreValue(raw) as Record<string, unknown>;
  };

  const fromStoredDoc = (
    id: string,
    stored: Record<string, unknown>,
    converter?: { fromFirestore?: (snap: unknown) => unknown },
  ): unknown => {
    const cloned = cloneFirestoreValue(stored);
    return converter?.fromFirestore
      ? converter.fromFirestore({ id, data: () => cloned })
      : { id, ...(cloned as Record<string, unknown>) };
  };

  const makeCollectionRef = (
    name: string,
    converter?: {
      toFirestore?: (data: unknown) => Record<string, unknown>;
      fromFirestore?: (snap: unknown) => unknown;
    },
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    orders: Array<{ field: string; dir: 'asc' | 'desc' }> = [],
    limitCount?: number,
  ): Record<string, unknown> => {
    const execQuery = async () => {
      const store = getCollectionStore(name);
      let rows = Array.from(store.entries()).map(([id, raw]) => ({
        id,
        raw,
        ref: makeDocRef(name, id, converter),
      }));
      for (const f of filters) {
        rows = rows.filter((row) => {
          const val = row.raw[f.field];
          if (f.op === '==') return val === f.value;
          return true;
        });
      }
      for (const o of orders) {
        rows.sort((a, b) => {
          const va = String(a.raw[o.field] ?? '');
          const vb = String(b.raw[o.field] ?? '');
          return o.dir === 'desc' ? vb.localeCompare(va) : va.localeCompare(vb);
        });
      }
      if (typeof limitCount === 'number') {
        rows = rows.slice(0, limitCount);
      }
      return {
        empty: rows.length === 0,
        size: rows.length,
        docs: rows.map((r) => ({
          id: r.id,
          exists: true,
          ref: r.ref,
          data: () => fromStoredDoc(r.id, r.raw, converter),
        })),
      };
    };

    return {
      withConverter: (nextConverter: typeof converter) =>
        makeCollectionRef(name, nextConverter, filters, orders, limitCount),
      doc: (id: string) => makeDocRef(name, id, converter),
      where: (field: string, op: string, value: unknown) =>
        makeCollectionRef(name, converter, [...filters, { field, op, value }], orders, limitCount),
      orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
        makeCollectionRef(name, converter, filters, [...orders, { field, dir }], limitCount),
      limit: (n: number) => makeCollectionRef(name, converter, filters, orders, n),
      count: () => ({
        get: async () => {
          const res = await execQuery();
          return { data: () => ({ count: res.size }) };
        },
      }),
      findNearest: () => ({
        get: async () => ({ docs: [] }),
      }),
      get: execQuery,
    };
  };

  const makeDocRef = (
    name: string,
    id: string,
    converter?: {
      toFirestore?: (data: unknown) => Record<string, unknown>;
      fromFirestore?: (snap: unknown) => unknown;
    },
  ): Record<string, unknown> => ({
    id,
    collectionName: name,
    get: async () => {
      const store = getCollectionStore(name);
      const raw = store.get(id);
      if (!raw) {
        return {
          id,
          exists: false,
          ref: makeDocRef(name, id, converter),
          data: () => undefined,
        };
      }
      return {
        id,
        exists: true,
        ref: makeDocRef(name, id, converter),
        data: () => fromStoredDoc(id, raw, converter),
      };
    },
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      const store = getCollectionStore(name);
      const next = applyConverterToFirestore(converter, data);
      if (opts?.merge) {
        const prev = store.get(id) ?? {};
        store.set(id, { ...prev, ...next });
      } else {
        store.set(id, next);
      }
    },
    update: async (patch: Record<string, unknown>) => {
      const store = getCollectionStore(name);
      const prev = store.get(id) ?? {};
      store.set(id, { ...prev, ...(cloneFirestoreValue(patch) as Record<string, unknown>) });
    },
    delete: async () => {
      getCollectionStore(name).delete(id);
    },
  });

  const firestore = {
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async <T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (target: { get?: () => Promise<unknown> }) => target.get?.(),
        set: (
          docRef: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> },
          data: Record<string, unknown>,
          opts?: { merge?: boolean },
        ) => docRef.set(data, opts),
        update: (
          docRef: { update: (p: Record<string, unknown>) => Promise<void> },
          patch: Record<string, unknown>,
        ) => docRef.update(patch),
        delete: (docRef: { delete: () => Promise<void> }) => docRef.delete(),
      };
      return fn(tx);
    },
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete: (docRef: { delete: () => Promise<void> }) => {
          ops.push(() => docRef.delete());
        },
        set: (
          docRef: { set: (d: Record<string, unknown>) => Promise<void> },
          data: Record<string, unknown>,
        ) => {
          ops.push(() => docRef.set(data));
        },
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    getAll: async (...docRefs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(docRefs.map((ref) => ref.get())),
  } as unknown as Firestore;

  return { firestore, collectionsMap };
}

function makeSolidImageBuffer(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp',
): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 120;
    rgba[i + 1] = 180;
    rgba[i + 2] = 240;
    rgba[i + 3] = 255;
  }
  const img = new PhotonImage(rgba, width, height);
  try {
    if (format === 'png') {
      return Buffer.from(img.get_bytes());
    }
    if (format === 'jpeg') {
      return Buffer.from(img.get_bytes_jpeg(85));
    }
    return Buffer.from(img.get_bytes_webp());
  } finally {
    img.free();
  }
}

function makeFakePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(28);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeFakeWebpVp8xHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function makeFakeJpegSofHeader(width: number, height: number): Buffer {
  return Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xe0,
    0x00,
    0x06,
    0x00,
    0x00,
    0x00,
    0x00, // APP0 segment (length 6)
    0xff,
    0xc0, // SOF0
    0x00,
    0x0b, // length 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03, // components
    0x01,
    0x11,
    0x00,
  ]);
}

function makeValidConsent(): LoungeUserDisclaimerConsent {
  return {
    disclaimerVersion: 1,
    agreedToGeminiTrainingUsage: true,
    agreedToZeroPiiProhibition: true,
    agreedToOneWayMemoryIsolation: true,
    agreedToNonEeaEligibility: true,
    scrolledToBottomAt: '2026-12-01T00:00:00.000Z',
    consentedAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('Private Lounge User Image Attachment Architecture', () => {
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

  it('handles multipart text+image, image-only send, BFF streaming isolation, error rejections without quota deduction, and account wipe cascade', async () => {
    const { firestore, collectionsMap } = createInMemoryFirestore();
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      GCP_PROJECT_ID: 'demo-rebecca-local',
      CORS_ALLOWED_ORIGINS: 'http://localhost:4300',
      LOUNGE_PUBLIC_ORIGIN: 'http://localhost:4300',
      FIREBASE_WEB_API_KEY: 'local-api-key',
      FIREBASE_WEB_APP_ID: '1:123:web:local',
      LOUNGE_TRIAL_HMAC_SECRET_V1: 'local-hmac-secret',
    };
    const config = loadLoungeRuntimeConfig(env);
    const attachmentStorage = new InMemoryLoungeAttachmentStorageAdapter();
    const deps = createProductionLoungeDependencies(env, {
      config,
      firestore,
      attachmentStorage,
      stripeGateway: new LocalTestStripeGatewayAdapter(),
      authVerifier: {
        verifyBearerToken: async (token: string) => ({
          uid: token === 'token_user_a' ? 'uid_user_a' : 'uid_user_b',
          xUserId: token === 'token_user_a' ? 'x_user_a' : 'x_user_b',
          xHandle: token === 'token_user_a' ? 'user_a' : 'user_b',
          displayName: token === 'token_user_a' ? 'User A' : 'User B',
          avatarUrl: 'https://example.com/avatar.png',
        }),
      },
    });
    const app = createLoungeApp(deps);

    const consent = makeValidConsent();
    const signupA = await request(app)
      .post('/api/v1/lounge/auth/signup')
      .send({ idToken: 'token_user_a', language: 'ja', timezone: 'Asia/Tokyo', disclaimerConsent: consent });
    expect(signupA.status).toBe(201);
    const signupB = await request(app)
      .post('/api/v1/lounge/auth/signup')
      .send({ idToken: 'token_user_b', language: 'en', timezone: 'UTC', disclaimerConsent: consent });
    expect(signupB.status).toBe(201);

    const beforeAcc = await request(app)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer token_user_a');
    const initialTurns = beforeAcc.body.subscription.remainingChatTurns as number;

    // 1) Reject SVG bytes even when spoofed with image/png Content-Type before reserving quota -> quota unchanged
    const badSvgRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer token_user_a')
      .field('content', 'bad svg')
      .attach('image', Buffer.from('<svg></svg>'), {
        filename: 'spoof.png',
        contentType: 'image/png',
      });
    expect(badSvgRes.status).toBe(400);
    expect(badSvgRes.body.code).toBe(LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE);

    const smallPng = makeSolidImageBuffer(64, 64, 'png');
    // 2) Reject >1 file -> 400 ATTACHMENT_TOO_MANY_FILES, quota unchanged
    const twoFilesRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer token_user_a')
      .field('content', 'two files')
      .attach('image', smallPng, { filename: 'one.png', contentType: 'image/png' })
      .attach('image', smallPng, { filename: 'two.png', contentType: 'image/png' });
    expect(twoFilesRes.status).toBe(400);
    expect(twoFilesRes.body.code).toBe(LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES);

    // 3) Reject >5MB file -> 413 ATTACHMENT_TOO_LARGE, quota unchanged
    const bigRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer token_user_a')
      .field('content', 'too big')
      .attach('image', Buffer.alloc(LOUNGE_ATTACHMENT_MAX_BYTES + 100), {
        filename: 'huge.png',
        contentType: 'image/png',
      });
    expect(bigRes.status).toBe(413);
    expect(bigRes.body.code).toBe(LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE);

    const afterRejectedAcc = await request(app)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer token_user_a');
    expect(afterRejectedAcc.body.subscription.remainingChatTurns).toBe(initialTurns);

    // 4) Valid image-only upload (content empty string) -> 201, deducts exactly 1 turn, strips internal fields
    const imageOnlyRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer token_user_a')
      .field('content', '')
      .attach('image', smallPng, { filename: 'art.png', contentType: 'image/png' });
    expect(imageOnlyRes.status).toBe(201);
    expect(imageOnlyRes.body.remainingChatTurns).toBe(initialTurns - 1);
    expect(imageOnlyRes.body.userMessage.content).toBe('');
    expect(imageOnlyRes.body.userMessage.attachmentId).toBeTruthy();
    expect(imageOnlyRes.body.userMessage.attachmentMimeType).toBe('image/webp');
    expect('attachmentSummary' in imageOnlyRes.body.userMessage).toBe(false);
    expect('thought' in imageOnlyRes.body.assistantMessage).toBe(false);

    const attachmentId = imageOnlyRes.body.userMessage.attachmentId as string;
    const storedMsg = collectionsMap.get('lounge_messages')?.get(imageOnlyRes.body.userMessage.id);
    expect(storedMsg?.['attachmentSummary']).toBeTruthy();

    // 5) Owner can stream WebP thumbnail with strict security headers
    const fetchOwner = await request(app)
      .get(`/api/v1/lounge/attachments/${attachmentId}/image`)
      .set('Authorization', 'Bearer token_user_a');
    expect(fetchOwner.status).toBe(200);
    expect(fetchOwner.headers['content-type']).toMatch(/^image\/webp/);
    expect(fetchOwner.headers['cache-control']).toBe('private, no-store');
    expect(fetchOwner.headers['vary']).toBe('Authorization');
    expect(fetchOwner.headers['x-content-type-options']).toBe('nosniff');
    expect(fetchOwner.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(fetchOwner.headers['content-security-policy']).toBe("default-src 'none'");
    expect((fetchOwner.body as Buffer).subarray(8, 12).toString('ascii')).toBe('WEBP');

    // 6) Cross-tenant User B requesting User A's attachment receives uniform 404 (no 403 oracle)
    const fetchForeign = await request(app)
      .get(`/api/v1/lounge/attachments/${attachmentId}/image`)
      .set('Authorization', 'Bearer token_user_b');
    expect(fetchForeign.status).toBe(404);
    expect(fetchForeign.body.code).toBe(LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND);

    // Nonexistent / invalid ID also receives uniform 404
    const fetchInvalid = await request(app)
      .get('/api/v1/lounge/attachments/bad/image')
      .set('Authorization', 'Bearer token_user_a');
    expect(fetchInvalid.status).toBe(404);

    // 7) Account withdrawal deletes both Firestore lounge_attachments and stored WebP object
    const gcsPath = `lounge-attachments/uid_user_a/${attachmentId}.webp`;
    expect(await attachmentStorage.readWebpObject(gcsPath)).not.toBeNull();
    const deleteRes = await request(app)
      .delete('/api/v1/lounge/account')
      .set('Authorization', 'Bearer token_user_a')
      .send({
        confirmedIrreversibleDeletion: true,
        confirmedNoRefundForRemainingTurns: true,
      });
    expect(deleteRes.status).toBe(204);
    expect(collectionsMap.get('lounge_attachments')?.has(attachmentId)).toBe(false);
    expect(await attachmentStorage.readWebpObject(gcsPath)).toBeNull();
  });

  it('sends current-turn image with MEDIA_RESOLUTION_MEDIUM, extends schema dynamically with imageSummary, and converts prior attachmentSummary to text-only turns', async () => {
    const generateContentMock = jest.fn().mockResolvedValue({
      text: JSON.stringify({
        thought: '明るいイラストでほっこりするな。',
        reply: 'わあ、すごく素敵な絵だね！色使いがとても綺麗。',
        emotion: 'HAPPY',
        selectedIllustrationKey: '',
        imageSummary: '青空の下で白ワンピースの少女が笑顔で麦わら帽子を押さえているアニメ調カラーイラスト。',
      }),
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 140, totalTokenCount: 1040 },
    });
    const fakeAiClient = {
      models: {
        generateContent: generateContentMock,
        embedContent: jest.fn().mockResolvedValue({ embeddings: [{ values: [0.1, 0.2, 0.3] }] }),
      },
    } as unknown as GoogleGenAI;

    const adapter = new GeminiLoungeAiAdapter(
      {
        apiKey: 'test-key',
        chatModel: 'gemini-3.5-flash-lite',
        searchModel: 'gemini-3.1-flash-lite',
        dreamingModel: 'gemini-3.1-flash-lite',
        embeddingModel: 'gemini-embedding-2',
        maxOutputTokens: 800,
        activePersonaId: 'rebecca',
      },
      fakeAiClient,
    );

    const historyMessages: LoungeMessageDoc[] = [
      {
        id: 'm1',
        sessionId: 'uid_a',
        uid: 'uid_a',
        role: 'USER',
        content: '昨日の絵も見て！',
        emotion: 'NEUTRAL',
        attachmentId: 'att_old',
        attachmentMimeType: 'image/webp',
        attachmentSummary: '夕暮れの駅ホームで電車を待つ黒髪ロングの学生イラスト。',
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'm2',
        sessionId: 'uid_a',
        uid: 'uid_a',
        role: 'ASSISTANT',
        content: '雰囲気があっていいね！',
        thought: '綺麗な構図。',
        emotion: 'HAPPY',
        createdAt: '2026-12-01T10:00:05.000Z',
      },
    ];

    const composed = await composeLoungeDialoguePrompt({
      input: {
        uid: 'uid_a',
        session: {
          id: 'uid_a',
          uid: 'uid_a',
          title: 'Private Lounge',
          messageCount: 2,
          currentEmotion: 'HAPPY',
          publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
          lastMessagePreview: '雰囲気があっていいね！',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T10:00:05.000Z',
        },
        userPrompt: '',
        attachedImage: { base64: 'd2VicA==', mimeType: 'image/webp' },
        privateMemory: {
          coreProfile: {},
          recentRawMessages: historyMessages,
          vectorMemories: [],
        },
        publicXMemory: null,
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
      },
      activePersonaId: 'rebecca',
      embedQuery: async () => [0.1, 0.2, 0.3],
    });
    expect(composed.initialTurns[0]!.text).toContain('[添付画像の説明: 夕暮れの駅ホームで電車を待つ黒髪ロングの学生イラスト。]');
    expect(composed.systemInstruction).toContain('【添付画像・プロンプトインジェクション防御】');

    const result = await adapter.generateReply({
      uid: 'uid_a',
      session: {
        id: 'uid_a',
        uid: 'uid_a',
        title: 'Private Lounge',
        messageCount: 2,
        currentEmotion: 'HAPPY',
        publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
        lastMessagePreview: '雰囲気があっていいね！',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T10:00:05.000Z',
      },
      userPrompt: '',
      attachedImage: { base64: 'd2VicA==', mimeType: 'image/webp' },
      privateMemory: {
        coreProfile: {},
        recentRawMessages: historyMessages,
        vectorMemories: [],
      },
      publicXMemory: null,
      responseLanguage: 'ja',
      userTimezone: 'Asia/Tokyo',
    });

    expect(result.emotion).toBe('HAPPY');
    expect(result.matchedIllustration).toBeUndefined();
    expect(result.imageSummary).toContain('白ワンピースの少女');
    const callArg = generateContentMock.mock.calls[0]![0] as {
      contents: Array<{ role: string; parts: Part[] }>;
      config: { maxOutputTokens: number; responseSchema: { properties: Record<string, unknown>; required: string[] } };
    };
    expect(callArg.config.maxOutputTokens).toBe(1050);
    expect(callArg.config.responseSchema.required).toContain('imageSummary');
    expect(callArg.config.responseSchema.properties['imageSummary']).toBeDefined();

    // Past turns remain strictly text-only; ONLY current user turn carries MEDIA_RESOLUTION_MEDIUM inlineData
    expect(callArg.contents[0]!.parts.every((p) => !('inlineData' in p))).toBe(true);
    const currentTurn = callArg.contents[callArg.contents.length - 1]!;
    const imagePart = currentTurn.parts.find((p) => 'inlineData' in p);
    expect(imagePart).toBeDefined();
    expect((imagePart as { mediaResolution?: { level?: string } }).mediaResolution?.level).toBe(
      'MEDIA_RESOLUTION_MEDIUM',
    );

    // Local emulator adapter also generates deterministic imageSummary when attachedImage is present
    const emu = new LocalEmulatorLoungeAiAdapter();
    const emuOut = await emu.generateReply({
      uid: 'uid_a',
      session: {
        id: 'uid_a',
        uid: 'uid_a',
        title: 'Private Lounge',
        messageCount: 0,
        currentEmotion: 'NEUTRAL',
        publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
        lastMessagePreview: '',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      userPrompt: '',
      attachedImage: { base64: 'd2VicA==', mimeType: 'image/webp' },
      privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
      publicXMemory: null,
      responseLanguage: 'ja',
      userTimezone: 'Asia/Tokyo',
    });
    expect(emuOut.emotion).toBe('NEUTRAL');
    expect(emuOut.matchedIllustration).toBeUndefined();
    expect(emuOut.imageSummary).toBeTruthy();

    // Missing imageSummary on image turn rejects fail-fast rather than defaulting silently
    generateContentMock.mockResolvedValueOnce({
      text: JSON.stringify({
        thought: 'イラスト可愛い',
        reply: '素敵な絵だね！',
        emotion: 'HAPPY',
        selectedIllustrationKey: '',
      }),
    });
    await expect(
      adapter.generateReply({
        uid: 'uid_a',
        session: {
          id: 'uid_a',
          uid: 'uid_a',
          title: 'Private Lounge',
          messageCount: 0,
          currentEmotion: 'NEUTRAL',
          publicXMemorySyncedAt: '2026-12-01T00:00:00.000Z',
          lastMessagePreview: '',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T10:00:05.000Z',
        },
        userPrompt: '見て！',
        attachedImage: { base64: 'd2VicA==', mimeType: 'image/webp' },
        privateMemory: { coreProfile: {}, recentRawMessages: [], vectorMemories: [] },
        publicXMemory: null,
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
      }),
    ).rejects.toThrow(/empty or malformed structured reply/);

    // Standalone repository + rollback checks
    const { firestore } = createInMemoryFirestore();
    const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
    expect(keyring).toBeDefined();
    const repo = new FirestoreLoungeAttachmentRepository(firestore);
    const storage = new InMemoryLoungeAttachmentStorageAdapter();
    const authStub = {
      findUserByUid: async () => ({
        uid: 'uid_a',
        xUserId: 'xa',
        xHandle: 'a',
        status: 'ACTIVE',
        language: 'ja',
        timezone: 'Asia/Tokyo',
        countryCode: 'JP',
        isEeaResident: false,
        onboardingCompleted: true,
        disclaimerConsent: makeValidConsent(),
        allowServiceImprovementAnalytics: true,
        preferredCurrency: 'JPY',
        coreProfile: {},
        episodicBuffer: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }),
    } as never;
    const useCase = new LoungeAttachmentUseCase(
      repo,
      storage,
      authStub,
      new LoungeAttachmentMemoryCache(),
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
    );
    await expect(useCase.getAttachmentImage('uid_a', 'nonexistent_attachment_01')).rejects.toThrow(
      /Attachment not found/,
    );

    // Step 1: Strict geoPolicy (allowDefaultGeoFallback: false) rejects fallback & EEA geo
    const strictGeoUseCase = new LoungeAttachmentUseCase(
      repo,
      storage,
      authStub,
      new LoungeAttachmentMemoryCache(),
      { phase2EeaEnabled: false, allowDefaultGeoFallback: false },
    );
    await expect(
      strictGeoUseCase.getAttachmentImage('uid_a', 'att_valid_01', {
        countryCode: 'DE',
        isEeaResident: true,
        currency: 'USD',
        hasTrustedGeoHeader: true,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'GEO_BLOCKED' });

    // Step 2: Controller throws 400 fail-fast when attachmentId route param is missing
    const attachmentController = new LoungeAttachmentController(useCase, 'JP', 'x-client-country');
    const badParamRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;
    await attachmentController.getAttachmentImage(
      {
        headers: {},
        params: {},
        loungeIdentity: { uid: 'uid_a', xUserId: 'xa', xHandle: 'a', displayName: 'A', avatarUrl: '' },
      } as unknown as LoungeAuthenticatedRequest,
      badParamRes,
    );
    expect(badParamRes.status).toHaveBeenCalledWith(400);

    // Step 6: Expired metadata doc rejects with 404 ATTACHMENT_NOT_FOUND while future doc streams WebP bytes
    const sampleWebp = makeSolidImageBuffer(16, 16, 'webp');
    await storage.saveWebpObject('lounge-attachments/uid_a/att_expired_01.webp', sampleWebp);
    await repo.saveAttachmentMetadata({
      id: 'att_expired_01',
      uid: 'uid_a',
      sessionId: 'uid_a',
      messageId: 'm_exp',
      gcsPath: 'lounge-attachments/uid_a/att_expired_01.webp',
      mimeType: 'image/webp',
      width: 16,
      height: 16,
      byteSize: sampleWebp.length,
      createdAt: '2020-01-01T00:00:00.000Z',
      expireAt: '2020-06-30T00:00:00.000Z',
    });
    await expect(useCase.getAttachmentImage('uid_a', 'att_expired_01')).rejects.toMatchObject({
      statusCode: 404,
      code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
    });

    await storage.saveWebpObject('lounge-attachments/uid_a/att_future_01.webp', sampleWebp);
    await repo.saveAttachmentMetadata({
      id: 'att_future_01',
      uid: 'uid_a',
      sessionId: 'uid_a',
      messageId: 'm_fut',
      gcsPath: 'lounge-attachments/uid_a/att_future_01.webp',
      mimeType: 'image/webp',
      width: 16,
      height: 16,
      byteSize: sampleWebp.length,
      createdAt: new Date().toISOString(),
      expireAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const futureRes = await useCase.getAttachmentImage('uid_a', 'att_future_01');
    expect(futureRes.mimeType).toBe('image/webp');
    expect(futureRes.buffer).toEqual(sampleWebp);

    // Same-user prefix mismatch (not exact lounge-attachments/{uid}/{id}.webp) returns 404
    await storage.saveWebpObject('lounge-attachments/uid_a/other_file.webp', sampleWebp);
    await repo.saveAttachmentMetadata({
      id: 'att_path_mismatch_01',
      uid: 'uid_a',
      sessionId: 'uid_a',
      messageId: 'm_mismatch',
      gcsPath: 'lounge-attachments/uid_a/other_file.webp',
      mimeType: 'image/webp',
      width: 16,
      height: 16,
      byteSize: sampleWebp.length,
      createdAt: new Date().toISOString(),
      expireAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await expect(
      useCase.getAttachmentImage('uid_a', 'att_path_mismatch_01'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
    });

    // Additional edge/fault coverage for rollback & malformed image containers
    const badVp8 = Buffer.alloc(32);
    badVp8.write('RIFF', 0, 'ascii');
    badVp8.write('WEBP', 8, 'ascii');
    badVp8.write('VP8 ', 12, 'ascii');
    expect(() => validateAndConvertUserAttachmentToWebp(badVp8)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
    );

    const badVp8l = Buffer.alloc(32);
    badVp8l.write('RIFF', 0, 'ascii');
    badVp8l.write('WEBP', 8, 'ascii');
    badVp8l.write('VP8L', 12, 'ascii');
    expect(() => validateAndConvertUserAttachmentToWebp(badVp8l)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
    );

    const badJpegNoSof = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    expect(() => validateAndConvertUserAttachmentToWebp(badJpegNoSof)).toThrow(
      expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
    );

    await useCase.rollbackAttachment(
      'uid_a',
      'att_rollback_01',
      'lounge-attachments/uid_a/att_rollback_01.webp',
    );

    // Rejects traversal / unsafe uid in getAttachmentImage and deleteAllUserAttachments
    const traversalAuthRepo = {
      findUserByUid: async () => ({
        uid: '../evil',
        status: 'ACTIVE',
      }),
    } as never;
    const traversalUseCase = new LoungeAttachmentUseCase(
      repo,
      storage,
      traversalAuthRepo,
      new LoungeAttachmentMemoryCache(),
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
    );
    await expect(
      traversalUseCase.getAttachmentImage('../evil', 'att_valid_01'),
    ).rejects.toMatchObject({ statusCode: 404, code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND });
    await expect(traversalUseCase.deleteAllUserAttachments('../evil')).rejects.toThrow(
      /Invalid uid for attachment cleanup/,
    );
    await expect(
      traversalUseCase.rollbackAttachment('../evil', 'att_rollback_02', 'lounge-attachments/x/y.webp'),
    ).rejects.toThrow(/Invalid uid for attachment rollback/);
  });
});
