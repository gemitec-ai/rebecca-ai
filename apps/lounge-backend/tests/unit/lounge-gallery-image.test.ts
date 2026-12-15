const mockFirebaseApps: Array<{ readonly name: string }> = [];
jest.mock('firebase-admin/app', () => ({
  getApps: () => mockFirebaseApps,
  getApp: () => ({ name: '[DEFAULT]' }),
  initializeApp: (_opts: unknown, name?: string) => {
    const app = { name: name ?? '[DEFAULT]' };
    mockFirebaseApps.push(app);
    return app;
  },
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    tenantManager: () => ({
      authForTenant: () => ({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
      }),
    }),
  }),
}));

import { Timestamp, type Firestore } from '@google-cloud/firestore';
import { PhotonImage } from '@silvia-odwyer/photon-node';
import type { Storage } from '@google-cloud/storage';
import request from 'supertest';
import { getCollections } from '@rebecca/db';
import { AssetStatus, type LoungeUser } from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  BotImageThumbnailMemoryCache,
  GcsBotImageBinaryStorageAdapter,
  InMemoryBotImageBinaryStorageAdapter,
} from '../../src/features/gallery/adapters/gcsBotImageBinaryStorage.adapter';
import { LoungeGalleryController } from '../../src/features/gallery/controllers/loungeGallery.controller';
import {
  buildLoungeGalleryImagePath,
  parseAllowedBotImageGsUri,
  resolveLoungeGalleryResponseUrl,
} from '../../src/features/gallery/domain/loungeGalleryUrl.utils';
import type { IBotImageBinaryStoragePort } from '../../src/features/gallery/ports/botImageBinaryStorage.port';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { LoungeGalleryUseCase } from '../../src/features/gallery/usecases/loungeGallery.usecase';
import type { LoungeAuthenticatedRequest } from '../../src/middleware/loungeAuth';
import { detectRasterMimeByMagicBytes } from '../../src/utils/loungeImage.utils';

function cloneFirestoreValue(val: unknown): unknown {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (val instanceof Timestamp || val instanceof Date) {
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

function createInMemoryFirestore(): {
  readonly firestore: Firestore;
  readonly seedDoc: (path: string, data: object) => void;
} {
  const collectionsMap = new Map<string, Map<string, Record<string, unknown>>>();
  const getStore = (name: string): Map<string, Record<string, unknown>> => {
    let col = collectionsMap.get(name);
    if (!col) {
      col = new Map();
      collectionsMap.set(name, col);
    }
    return col;
  };
  const fromStored = (
    id: string,
    stored: Record<string, unknown>,
    converter?: { readonly fromFirestore?: (snap: unknown) => unknown },
  ): unknown => {
    const cloned = cloneFirestoreValue(stored);
    return converter?.fromFirestore
      ? converter.fromFirestore({ id, data: () => cloned })
      : { id, ...(cloned as Record<string, unknown>) };
  };
  const makeDocRef = (
    name: string,
    id: string,
    converter?: {
      readonly toFirestore?: (data: unknown) => Record<string, unknown>;
      readonly fromFirestore?: (snap: unknown) => unknown;
    },
  ): Record<string, unknown> => ({
    id,
    collectionName: name,
    get: async () => {
      const raw = getStore(name).get(id);
      if (!raw) {
        return { id, exists: false, ref: makeDocRef(name, id, converter), data: () => undefined };
      }
      return {
        id,
        exists: true,
        ref: makeDocRef(name, id, converter),
        data: () => fromStored(id, raw, converter),
      };
    },
    set: async (data: Record<string, unknown>, opts?: { readonly merge?: boolean }) => {
      const raw = converter?.toFirestore ? converter.toFirestore(data) : { ...data };
      const cloned = cloneFirestoreValue(raw) as Record<string, unknown>;
      const store = getStore(name);
      store.set(id, opts?.merge ? { ...(store.get(id) ?? {}), ...cloned } : cloned);
    },
  });
  const makeColRef = (
    name: string,
    converter?: {
      readonly toFirestore?: (data: unknown) => Record<string, unknown>;
      readonly fromFirestore?: (snap: unknown) => unknown;
    },
    filters: ReadonlyArray<{ readonly field: string; readonly op: string; readonly value: unknown }> = [],
    orders: ReadonlyArray<{ readonly field: string; readonly dir: 'asc' | 'desc' }> = [],
    limitCount?: number,
  ): Record<string, unknown> => {
    const execQuery = async () => {
      let rows = Array.from(getStore(name).entries()).map(([id, raw]) => ({
        id,
        raw,
        ref: makeDocRef(name, id, converter),
      }));
      for (const f of filters) {
        if (f.op === '==') {
          rows = rows.filter((row) => row.raw[f.field] === f.value);
        }
      }
      if (orders.length > 0) {
        rows.sort((a, b) => {
          for (const o of orders) {
            const va = o.field === '__name__' ? a.id : String(a.raw[o.field] ?? '');
            const vb = o.field === '__name__' ? b.id : String(b.raw[o.field] ?? '');
            const cmp = o.dir === 'desc' ? vb.localeCompare(va) : va.localeCompare(vb);
            if (cmp !== 0) {
              return cmp;
            }
          }
          return 0;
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
          data: () => fromStored(r.id, r.raw, converter),
        })),
      };
    };
    return {
      withConverter: (nextConverter: typeof converter) =>
        makeColRef(name, nextConverter, filters, orders, limitCount),
      doc: (id: string) => makeDocRef(name, id, converter),
      where: (field: string, op: string, value: unknown) =>
        makeColRef(name, converter, [...filters, { field, op, value }], orders, limitCount),
      orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
        makeColRef(name, converter, filters, [...orders, { field, dir }], limitCount),
      limit: (n: number) => makeColRef(name, converter, filters, orders, n),
      offset: () => makeColRef(name, converter, filters, orders, limitCount),
      count: () => ({
        get: async () => {
          const res = await execQuery();
          return { data: () => ({ count: res.size }) };
        },
      }),
      get: execQuery,
    };
  };
  const firestore = {
    collection: (name: string) => makeColRef(name),
    runTransaction: async <T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> =>
      fn({
        get: async (target: { readonly get?: () => Promise<unknown> }) => target.get?.(),
        set: (docRef: { readonly set: (d: Record<string, unknown>) => Promise<void> }, d: Record<string, unknown>) =>
          docRef.set(d),
      }),
  } as unknown as Firestore;

  const seedDoc = (docPath: string, data: object): void => {
    const slash = docPath.indexOf('/');
    const col = docPath.slice(0, slash);
    const id = docPath.slice(slash + 1);
    getStore(col).set(id, cloneFirestoreValue(data) as Record<string, unknown>);
  };
  return { firestore, seedDoc };
}

function makeSolidImageBuffer(
  width: number,
  height: number,
  format: 'jpeg' | 'png' | 'webp',
): Buffer {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 168;
    pixels[i + 1] = 85;
    pixels[i + 2] = 247;
    pixels[i + 3] = 255;
  }
  const img = new PhotonImage(pixels, width, height);
  try {
    if (format === 'jpeg') {
      return Buffer.from(img.get_bytes_jpeg(90));
    }
    if (format === 'png') {
      return Buffer.from(img.get_bytes());
    }
    return Buffer.from(img.get_bytes_webp());
  } finally {
    img.free();
  }
}

function makeActiveUser(uid: string, status: LoungeUser['status'] = 'ACTIVE'): LoungeUser {
  return {
    uid,
    xUserId: `100000${uid}`,
    xHandle: `@${uid}`,
    displayName: `User ${uid}`,
    avatarUrl: 'assets/gemitec_icon.svg',
    language: 'ja',
    timezone: 'Asia/Tokyo',
    countryCode: 'JP',
    isEeaResident: false,
    status,
    onboardingCompleted: true,
    disclaimerConsent: {
      disclaimerVersion: 1,
      scrolledToBottomAt: '2026-12-01T00:00:00.000Z',
      consentedAt: '2026-12-01T00:00:00.000Z',
      agreedToGeminiTrainingUsage: true,
      agreedToZeroPiiProhibition: true,
      agreedToOneWayMemoryIsolation: true,
      agreedToNonEeaEligibility: true,
    },
    preferredCurrency: 'JPY',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastLoginAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('Authenticated BFF Gallery Illustration Streaming & Fail-Fast Isolation', () => {
  it('validates BFF gallery URL construction, gs:// rewriting, bucket isolation, and thumbnail LRU cache', () => {
    expect(buildLoungeGalleryImagePath('asset_01-AB')).toBe('/api/v1/lounge/gallery/asset_01-AB/image');
    expect(() => buildLoungeGalleryImagePath('../bad')).toThrow(/Invalid Bot gallery assetId/);
    expect(() => buildLoungeGalleryImagePath('   ')).toThrow(/Invalid Bot gallery assetId/);

    expect(resolveLoungeGalleryResponseUrl(undefined, 'a1')).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('   ', 'a1')).toBeUndefined();
    expect(
      resolveLoungeGalleryResponseUrl('gs://bot-images/images/a1.jpg', 'a1'),
    ).toBe('/api/v1/lounge/gallery/a1/image');
    expect(
      resolveLoungeGalleryResponseUrl('GS://bot-images/images/a1.jpg', 'a1'),
    ).toBe('/api/v1/lounge/gallery/a1/image');
    expect(resolveLoungeGalleryResponseUrl('gs://bot-images/images/a1.jpg', undefined)).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('gs://bot-images/images/a1.jpg', '../bad')).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('assets/preset.webp', undefined)).toBe('assets/preset.webp');
    expect(resolveLoungeGalleryResponseUrl('/assets/preset.webp', undefined)).toBe('/assets/preset.webp');
    expect(resolveLoungeGalleryResponseUrl('https://cdn.example.com/ok.webp', undefined)).toBe(
      'https://cdn.example.com/ok.webp',
    );
    expect(resolveLoungeGalleryResponseUrl('/api/v1/lounge/gallery/a1/image', undefined)).toBe(
      '/api/v1/lounge/gallery/a1/image',
    );
    expect(resolveLoungeGalleryResponseUrl('javascript:alert(1)', undefined)).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('data:image/png;base64,AAAA', undefined)).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('http://insecure.example.com/a.webp', undefined)).toBeUndefined();
    expect(resolveLoungeGalleryResponseUrl('assets/../secret.webp', undefined)).toBeUndefined();
    for (const gcsHttpsUrl of [
      'https://storage.googleapis.com/bot-images/images/a1.jpg',
      'https://storage.cloud.google.com/bot-images/images/a1.jpg',
      'https://bot-images.storage.googleapis.com/images/a1.jpg',
    ]) {
      expect(resolveLoungeGalleryResponseUrl(gcsHttpsUrl, 'a1')).toBeUndefined();
    }

    expect(
      parseAllowedBotImageGsUri('gs://bot-images/images/a1.jpg', 'bot-images', 'att-bucket'),
    ).toEqual({ bucket: 'bot-images', objectPath: 'images/a1.jpg' });
    expect(
      parseAllowedBotImageGsUri('GS://bot-images/images/a1.jpg', 'bot-images', 'att-bucket'),
    ).toEqual({ bucket: 'bot-images', objectPath: 'images/a1.jpg' });
    expect(
      parseAllowedBotImageGsUri('gs://att-bucket/lounge-attachments/u/a.webp', 'bot-images', 'att-bucket'),
    ).toBeNull();
    expect(
      parseAllowedBotImageGsUri('gs://other-bucket/images/a1.jpg', 'bot-images', 'att-bucket'),
    ).toBeNull();
    expect(parseAllowedBotImageGsUri('gs://bot-images/images/../secret', 'bot-images', undefined)).toBeNull();
    expect(parseAllowedBotImageGsUri('gs://bot-images', 'bot-images', undefined)).toBeNull();
    expect(parseAllowedBotImageGsUri('https://example.com/a.jpg', 'bot-images', undefined)).toBeNull();

    const cache = new BotImageThumbnailMemoryCache(2, 10);
    expect(cache.get('missing')).toBeNull();
    expect(cache.get('   ')).toBeNull();
    expect(() => cache.set('  ', Buffer.from([1]))).toThrow(/must not be empty/);
    cache.set('too_big', Buffer.alloc(11));
    expect(cache.get('too_big')).toBeNull();

    cache.set('a', Buffer.alloc(6, 1));
    cache.set('b', Buffer.alloc(4, 2));
    expect(cache.get('a')).toEqual(Buffer.alloc(6, 1)); // touches 'a', making 'b' LRU
    cache.set('c', Buffer.alloc(4, 3)); // evicts 'b'
    expect(cache.get('b')).toBeNull();
    expect(cache.get('c')).toEqual(Buffer.alloc(4, 3));
    cache.clear();
    expect(cache.get('a')).toBeNull();
  });

  it('enforces IMAGE_BUCKET_NAME fail-fast outside emulator mode and rejects matching attachment bucket', () => {
    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      GCP_PROJECT_ID: 'demo-proj',
      CORS_ALLOWED_ORIGINS: 'https://lounge.example.com',
      LOUNGE_PUBLIC_ORIGIN: 'https://lounge.example.com',
      FIREBASE_WEB_API_KEY: 'api-key',
      FIREBASE_WEB_APP_ID: 'app-id',
      LOUNGE_FIREBASE_TENANT_ID: 'tenant-lounge',
      LOUNGE_TRIAL_HMAC_SECRET_V1: 'hmac-v1',
      LOUNGE_BATCH_OIDC_AUDIENCE: 'https://lounge.example.com/api/v1/lounge/batch',
      LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL: 'scheduler@example.iam.gserviceaccount.com',
      STRIPE_SECRET_KEY: 'sk_live_key',
      STRIPE_WEBHOOK_SECRET: 'whsec_key',
      GEMINI_API_KEY: 'gemini-key',
      LOUNGE_X_OAUTH2_CLIENT_ID: 'x-cid',
      LOUNGE_X_OAUTH2_CLIENT_SECRET: 'x-csecret',
      LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-attachments-bucket',
    };

    expect(() => loadLoungeRuntimeConfig(baseProdEnv)).toThrow(/IMAGE_BUCKET_NAME is required/);
    expect(() =>
      loadLoungeRuntimeConfig({
        ...baseProdEnv,
        IMAGE_BUCKET_NAME: 'demo-attachments-bucket',
      }),
    ).toThrow(/IMAGE_BUCKET_NAME must not match LOUNGE_ATTACHMENT_BUCKET_NAME/);

    const validConfig = loadLoungeRuntimeConfig({
      ...baseProdEnv,
      IMAGE_BUCKET_NAME: 'demo-bot-images-bucket',
    });
    expect(validConfig.botImageBucketName).toBe('demo-bot-images-bucket');
    expect(() =>
      createProductionLoungeDependencies({}, { config: { ...validConfig, botImageBucketName: undefined } }),
    ).toThrow(/IMAGE_BUCKET_NAME is required/);
  });

  it('handles GcsBotImageBinaryStorageAdapter read paths, 404 misses, MIME checks, and non-404 propagation', async () => {
    expect(() => new GcsBotImageBinaryStorageAdapter('   ')).toThrow(/must not be empty/);

    const validWebp = makeSolidImageBuffer(12, 12, 'webp');
    const validJpeg = makeSolidImageBuffer(20, 16, 'jpeg');
    const downloads = new Map<string, () => Promise<[Buffer]>>([
      ['thumbnails/ok_thumb.webp', async () => [validWebp]],
      ['thumbnails/corrupt.webp', async () => [validJpeg]],
      ['thumbnails/err.webp', async () => {
        throw Object.assign(new Error('permission denied'), { code: 403 });
      }],
      ['images/ok.jpg', async () => [validJpeg]],
      ['images/corrupt.jpg', async () => [Buffer.from('not-a-raster-image')]],
      ['thumbnails/bad_bytes.webp', async () => [Buffer.from('not-a-raster-image')]],
      ['images/err.jpg', async () => {
        throw Object.assign(new Error('backend outage'), { code: 503 });
      }],
    ]);
    const fakeStorage = {
      bucket: () => ({
        file: (filePath: string) => ({
          download: async () => {
            const fn = downloads.get(filePath);
            if (!fn) {
              throw Object.assign(new Error('not found'), { code: 404 });
            }
            return fn();
          },
        }),
      }),
    } as unknown as Storage;

    const adapter = new GcsBotImageBinaryStorageAdapter('demo-bot-images-bucket', fakeStorage);
    expect(await adapter.readPreCachedThumbnail('../invalid')).toBeNull();
    expect(await adapter.readPreCachedThumbnail('missing')).toBeNull();
    expect(await adapter.readPreCachedThumbnail('ok_thumb')).toEqual(validWebp);
    await expect(adapter.readPreCachedThumbnail('corrupt')).rejects.toThrow(/unexpected MIME type/);
    await expect(adapter.readPreCachedThumbnail('bad_bytes')).rejects.toThrow(
      /invalid or unsupported raster format/,
    );
    await expect(adapter.readPreCachedThumbnail('err')).rejects.toThrow(
      /Failed to read Bot thumbnail object/,
    );

    expect(await adapter.readOriginalObject('images/missing.jpg')).toBeNull();
    const orig = await adapter.readOriginalObject('images/ok.jpg');
    expect(orig).toEqual({ buffer: validJpeg, contentType: 'image/jpeg' });
    await expect(adapter.readOriginalObject('images/corrupt.jpg')).rejects.toThrow(
      /invalid or unsupported raster format/,
    );
    await expect(adapter.readOriginalObject('images/err.jpg')).rejects.toThrow(
      /Failed to read Bot original image object/,
    );
  });

  it('streams authorized gallery images via BFF HTTP endpoint, rewrites gs:// DTOs, and enforces strict per-user unlock 404 isolation', async () => {
    const { firestore, seedDoc } = createInMemoryFirestore();
    const collections = getCollections(firestore);
    const botStorage = new InMemoryBotImageBinaryStorageAdapter();

    const originalJpeg = makeSolidImageBuffer(600, 300, 'jpeg');
    const preCachedThumbWebp = makeSolidImageBuffer(200, 100, 'webp');
    botStorage.seedOriginal('images/asset_pre_01', originalJpeg);
    botStorage.seedThumbnail('asset_pre_01', preCachedThumbWebp);
    botStorage.seedOriginal('images/img_on_demand_02', originalJpeg);
    botStorage.seedOriginal('images/asset_locked_03', originalJpeg);

    seedDoc('lounge_users/uid_owner', makeActiveUser('uid_owner'));
    seedDoc('lounge_users/uid_other', makeActiveUser('uid_other'));
    seedDoc('lounge_users/uid_suspended', makeActiveUser('uid_suspended', 'SUSPENDED'));

    seedDoc('images/img_asset_pre_01', {
      id: 'img_asset_pre_01',
      url: 'gs://demo-bot-images-bucket/images/asset_pre_01',
      status: AssetStatus.SUCCESS,
    });
    // Also match direct unprefixed doc ID 'asset_pre_01' used by live gallery docs
    seedDoc('images/asset_pre_01', {
      id: 'asset_pre_01',
      url: 'gs://demo-bot-images-bucket/images/asset_pre_01',
      status: AssetStatus.SUCCESS,
    });
    seedDoc('images/img_on_demand_02', {
      id: 'img_on_demand_02',
      url: 'gs://demo-bot-images-bucket/images/img_on_demand_02',
      status: AssetStatus.SUCCESS,
    });
    seedDoc('images/asset_locked_03', {
      id: 'asset_locked_03',
      url: 'gs://demo-bot-images-bucket/images/asset_locked_03',
      status: AssetStatus.SUCCESS,
    });
    seedDoc('images/asset_failed_04', {
      id: 'asset_failed_04',
      url: 'gs://demo-bot-images-bucket/images/asset_failed_04',
      status: AssetStatus.FAILED,
    });
    seedDoc('images/asset_wrong_bucket_05', {
      id: 'asset_wrong_bucket_05',
      url: 'gs://demo-lounge-attachments/lounge-attachments/uid_other/secret.webp',
      status: AssetStatus.SUCCESS,
    });

    seedDoc('lounge_gallery/uid_owner_asset_pre_01', {
      id: 'uid_owner_asset_pre_01',
      uid: 'uid_owner',
      assetId: 'asset_pre_01',
      imageUrl: 'gs://demo-bot-images-bucket/images/asset_pre_01',
      unlocked: true,
      unlockedAt: '2026-12-10T01:00:00.000Z',
    });
    seedDoc('lounge_gallery/uid_owner_img_on_demand_02', {
      id: 'uid_owner_img_on_demand_02',
      uid: 'uid_owner',
      assetId: 'img_on_demand_02',
      imageUrl: 'gs://demo-bot-images-bucket/images/img_on_demand_02',
      unlocked: true,
      unlockedAt: '2026-12-10T02:00:00.000Z',
    });
    seedDoc('lounge_gallery/uid_owner_asset_locked_03', {
      id: 'uid_owner_asset_locked_03',
      uid: 'uid_owner',
      assetId: 'asset_locked_03',
      imageUrl: 'gs://demo-bot-images-bucket/images/asset_locked_03',
      unlocked: false,
    });
    seedDoc('lounge_gallery/uid_owner_asset_failed_04', {
      id: 'uid_owner_asset_failed_04',
      uid: 'uid_owner',
      assetId: 'asset_failed_04',
      imageUrl: 'gs://demo-bot-images-bucket/images/asset_failed_04',
      unlocked: true,
      unlockedAt: '2026-12-10T03:00:00.000Z',
    });
    seedDoc('lounge_gallery/uid_owner_asset_wrong_bucket_05', {
      id: 'uid_owner_asset_wrong_bucket_05',
      uid: 'uid_owner',
      assetId: 'asset_wrong_bucket_05',
      imageUrl: 'gs://demo-lounge-attachments/lounge-attachments/uid_other/secret.webp',
      unlocked: true,
      unlockedAt: '2026-12-10T04:00:00.000Z',
    });

    seedDoc('lounge_sessions/uid_owner', {
      id: 'uid_owner',
      uid: 'uid_owner',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T02:00:00.000Z',
      lastMessageAt: '2026-12-10T02:00:00.000Z',
      messageCount: 1,
    });
    seedDoc('lounge_messages/msg_with_gs', {
      id: 'msg_with_gs',
      sessionId: 'uid_owner',
      uid: 'uid_owner',
      role: 'ASSISTANT',
      content: 'Look at this!',
      emotion: 'HAPPY',
      imageAssetId: 'asset_pre_01',
      imageUrl: 'gs://demo-bot-images-bucket/images/asset_pre_01',
      createdAt: '2026-12-10T02:00:00.000Z',
    });

    const config = loadLoungeRuntimeConfig({
      NODE_ENV: 'test',
      GCP_PROJECT_ID: 'demo-rebecca-local',
      LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-lounge-attachments',
      IMAGE_BUCKET_NAME: 'demo-bot-images-bucket',
    });

    const deps = createProductionLoungeDependencies({}, {
      config,
      firestore,
      botImageStorage: botStorage,
      authVerifier: {
        async verifyBearerToken(idToken: string) {
          const uid = idToken.trim();
          return {
            uid,
            xUserId: `100000${uid}`,
            xHandle: `@${uid}`,
            displayName: `User ${uid}`,
            avatarUrl: 'assets/gemitec_icon.svg',
          };
        },
      },
    });
    const app = createLoungeApp(deps);

    // Unauthenticated request rejected with 401
    expect((await request(app).get('/api/v1/lounge/gallery/asset_pre_01/image')).status).toBe(401);

    // Suspended user & EEA blocked geo rejected with 403
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_pre_01/image')
          .set('Authorization', 'Bearer uid_suspended')
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_pre_01/image')
          .set('Authorization', 'Bearer uid_owner')
          .set('x-client-country', 'DE')
      ).status,
    ).toBe(403);

    // listGallery rewrites gs:// to authenticated BFF path and keeps locked tiles empty
    const galleryRes = await request(app)
      .get('/api/v1/lounge/gallery')
      .set('Authorization', 'Bearer uid_owner');
    expect(galleryRes.status).toBe(200);
    expect(JSON.stringify(galleryRes.body)).not.toContain('gs://');
    expect(galleryRes.body.data[0].imageUrl).toBe('/api/v1/lounge/gallery/asset_pre_01/image');

    // listMessages rewrites gs:// to authenticated BFF path
    const msgRes = await request(app)
      .get('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer uid_owner');
    expect(msgRes.status).toBe(200);
    expect(JSON.stringify(msgRes.body)).not.toContain('gs://');
    expect(msgRes.body.data[0].imageUrl).toBe('/api/v1/lounge/gallery/asset_pre_01/image');

    // Authorized pre-cached thumbnail -> 200 WebP + hardened Dashboard-parity headers
    const preThumbRes = await request(app)
      .get('/api/v1/lounge/gallery/asset_pre_01/image?size=thumbnail')
      .set('Authorization', 'Bearer uid_owner');
    expect(preThumbRes.status).toBe(200);
    expect(preThumbRes.headers['content-type']).toMatch(/^image\/webp/);
    expect(preThumbRes.headers['cache-control']).toBe('private, max-age=3600');
    expect(preThumbRes.headers['vary']).toBe('Authorization');
    expect(preThumbRes.headers['x-content-type-options']).toBe('nosniff');
    expect(preThumbRes.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(preThumbRes.headers['content-security-policy']).toBe("default-src 'none'");
    expect(preThumbRes.body).toEqual(preCachedThumbWebp);

    // Subsequent call hits RAM cache cleanly
    const readThumbSpy = jest.spyOn(botStorage, 'readPreCachedThumbnail');
    const cachedThumbRes = await request(app)
      .get('/api/v1/lounge/gallery/asset_pre_01/image?size=thumbnail')
      .set('Authorization', 'Bearer uid_owner');
    expect(cachedThumbRes.status).toBe(200);
    expect(cachedThumbRes.body).toEqual(preCachedThumbWebp);
    expect(readThumbSpy).not.toHaveBeenCalled();

    // Thumbnail miss triggers on-demand 400px Photon WebP generation (600x300 -> 400x200)
    const onDemandThumbRes = await request(app)
      .get('/api/v1/lounge/gallery/img_on_demand_02/image?size=thumbnail')
      .set('Authorization', 'Bearer uid_owner');
    expect(onDemandThumbRes.status).toBe(200);
    expect(onDemandThumbRes.headers['content-type']).toMatch(/^image\/webp/);
    expect(detectRasterMimeByMagicBytes(onDemandThumbRes.body)).toBe('image/webp');

    // Full size (explicit or omitted) streams original JPEG binary
    const fullRes = await request(app)
      .get('/api/v1/lounge/gallery/asset_pre_01/image')
      .set('Authorization', 'Bearer uid_owner');
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers['content-type']).toMatch(/^image\/jpeg/);
    expect(fullRes.body).toEqual(originalJpeg);

    // Another user cannot read uid_owner's unlocked illustration -> uniform 404
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_pre_01/image')
          .set('Authorization', 'Bearer uid_other')
      ).status,
    ).toBe(404);

    // Locked / missing / failed / wrong-bucket / traversal IDs -> uniform 404
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_locked_03/image')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/nonexistent_asset/image')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_failed_04/image')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_wrong_bucket_05/image')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/invalid..id/image')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(404);

    // Invalid size query -> 400
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery/asset_pre_01/image?size=huge')
          .set('Authorization', 'Bearer uid_owner')
      ).status,
    ).toBe(400);

    // Constructor fails fast when allowedBucketName is omitted without explicit emulator opt-in
    const galleryRepo = new LoungeGalleryRepository(firestore, collections);
    expect(
      () =>
        new LoungeGalleryUseCase(
          galleryRepo,
          deps.authUseCase as never,
          { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
          botStorage,
          new BotImageThumbnailMemoryCache(),
          {},
        ),
    ).toThrow(/BotImageBucketPolicy requires allowedBucketName/);

    // Controller rejects missing assetId path parameter with 400
    const missingStorageUseCase = new LoungeGalleryUseCase(
      galleryRepo,
      deps.authUseCase as never,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      botStorage,
      new BotImageThumbnailMemoryCache(),
      { allowAnyBucketForLocalEmulator: true },
    );
    const ctrl = new LoungeGalleryController(missingStorageUseCase, 'JP', 'x-client-country');
    const badRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
      send: jest.fn(),
    } as unknown as import('express').Response;
    await ctrl.getGalleryImage(
      {
        headers: {},
        params: {},
        query: {},
        loungeIdentity: { uid: 'uid_owner', xUserId: 'x', xHandle: '@x', displayName: 'X', avatarUrl: '' },
      } as unknown as LoungeAuthenticatedRequest,
      badRes,
    );
    expect(badRes.status).toHaveBeenCalledWith(400);

    // Edge case: assetId === 'img_' thumbnail & thumbnail-decode fallback to valid original binary
    const imgEdgeRepo = {
      findUnlockedGalleryItem: async () => ({
        id: 'uid_owner_img_',
        uid: 'uid_owner',
        assetId: 'img_',
        unlocked: true,
      }),
      findReadyBotImageUrl: async (assetId: string) =>
        assetId === 'img_' ? 'gs://demo-bot-images-bucket/images/img_' : null,
    } as unknown as LoungeGalleryRepository;
    const edgeStorage = new InMemoryBotImageBinaryStorageAdapter();
    edgeStorage.seedOriginal('images/img_', originalJpeg);
    const edgeThumbUseCase = new LoungeGalleryUseCase(
      imgEdgeRepo,
      {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      edgeStorage,
      new BotImageThumbnailMemoryCache(),
      { allowedBucketName: 'demo-bot-images-bucket' },
    );
    const edgeImgRes = await edgeThumbUseCase.getGalleryImage('uid_owner', 'img_', 'thumbnail');
    expect(edgeImgRes.mimeType).toBe('image/webp');

    // Oversized dimensions failing WebP thumbnail conversion fall back cleanly to valid original binary
    const hugeMockJpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x20, 0x00, 0x20, 0x00, 0x03, 0x01, 0x11, 0x00,
    ]);
    const oversizedStorage: IBotImageBinaryStoragePort = {
      readPreCachedThumbnail: async () => null,
      readOriginalObject: async () => ({ buffer: hugeMockJpeg, contentType: 'image/jpeg' }),
    };
    const fallbackThumbUseCase = new LoungeGalleryUseCase(
      imgEdgeRepo,
      {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      oversizedStorage,
      new BotImageThumbnailMemoryCache(),
      { allowedBucketName: 'demo-bot-images-bucket' },
    );
    const fallbackImg = await fallbackThumbUseCase.getGalleryImage('uid_owner', 'img_', 'thumbnail');
    expect(fallbackImg).toEqual({ buffer: hugeMockJpeg, mimeType: 'image/jpeg' });

    // Corrupted bytes in storage throw plain Error (maps to 500, never 400)
    const corruptMemStorage = new InMemoryBotImageBinaryStorageAdapter();
    corruptMemStorage.seedOriginal('images/corrupt_orig', Buffer.from('not-an-image'));
    await expect(corruptMemStorage.readOriginalObject('images/corrupt_orig')).rejects.toThrow(
      /invalid or unsupported raster format/,
    );

    // Missing original GCS blob returns 404
    const emptyStorage: IBotImageBinaryStoragePort = {
      readPreCachedThumbnail: async () => null,
      readOriginalObject: async () => null,
    };
    const emptyGalleryUseCase = new LoungeGalleryUseCase(
      galleryRepo,
      {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      emptyStorage,
      new BotImageThumbnailMemoryCache(),
      { allowedBucketName: 'demo-bot-images-bucket', forbiddenBucketName: 'demo-lounge-attachments' },
    );
    await expect(emptyGalleryUseCase.getGalleryImage('uid_owner', 'asset_pre_01', 'thumbnail')).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(emptyGalleryUseCase.getGalleryImage('uid_owner', 'asset_pre_01', 'full')).rejects.toMatchObject({
      statusCode: 404,
    });

    // Edge case: direct useCase.listGallery rewrites unlocked gs:// & strips unresolvable gs:// cleanly
    const repoWithBadGs = {
      listGalleryByUid: async () => ({
        data: [
          {
            id: 'uid_owner_good',
            uid: 'uid_owner',
            assetId: 'asset_pre_01',
            imageUrl: 'gs://demo-bot-images-bucket/images/asset_pre_01',
            unlocked: true,
          },
          {
            id: 'uid_owner_corrupt_gs',
            uid: 'uid_owner',
            assetId: '../invalid',
            imageUrl: 'gs://demo-bot-images-bucket/images/corrupt',
            unlocked: true,
          },
        ],
        meta: { currentPage: 1, limit: 12, totalItems: 2, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 2, totalCount: 2 },
      }),
    } as unknown as LoungeGalleryRepository;
    const rewritingUseCase = new LoungeGalleryUseCase(
      repoWithBadGs,
      {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never,
      { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      emptyStorage,
      new BotImageThumbnailMemoryCache(),
      { allowAnyBucketForLocalEmulator: true },
    );
    const rewritten = await rewritingUseCase.listGallery('uid_owner');
    expect(rewritten.data[0].imageUrl).toBe('/api/v1/lounge/gallery/asset_pre_01/image');
    expect(rewritten.data[1].imageUrl).toBe('');

    // Verify controller handles 503 LoungeHttpError with clean Service temporarily unavailable message
    const unavailableDeps = createProductionLoungeDependencies({}, {
      config,
      firestore,
      botImageStorage: botStorage,
      authVerifier: {
        verifyBearerToken: async () => {
          const { LoungeHttpError } = await import('../../src/utils/errors');
          throw new LoungeHttpError(503, 'Authentication service temporarily unavailable', {
            code: 'AUTH_SERVICE_UNAVAILABLE',
          });
        },
      },
    });
    const unavailableRes = await request(createLoungeApp(unavailableDeps))
      .get('/api/v1/lounge/gallery')
      .set('Authorization', 'Bearer any_token');
    expect(unavailableRes.status).toBe(503);
    expect(unavailableRes.body).toEqual({
      error: 'Service temporarily unavailable',
      code: 'AUTH_SERVICE_UNAVAILABLE',
    });
  });
});
