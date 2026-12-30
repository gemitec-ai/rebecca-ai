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

import type { Response } from 'express';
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
import { LoungeHttpError } from '../../src/utils/errors';
import { detectRasterMimeByMagicBytes } from '../../src/utils/loungeImage.utils';
import {
  createAttachmentInMemoryFirestore,
  makeSolidImageBuffer,
  makeValidConsent,
} from '../helpers/loungeAttachmentFixtures.helpers';

const BASE_PROD_ENV: NodeJS.ProcessEnv = {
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
    disclaimerConsent: makeValidConsent(),
    preferredCurrency: 'JPY',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastLoginAt: '2026-12-01T00:00:00.000Z',
  };
}

function setupGalleryApp() {
  const { firestore, collectionsMap } = createAttachmentInMemoryFirestore();
  const seedDoc = (docPath: string, data: Record<string, unknown>) => {
    const slash = docPath.indexOf('/');
    const colName = docPath.slice(0, slash);
    const id = docPath.slice(slash + 1);
    let col = collectionsMap.get(colName);
    if (!col) {
      col = new Map();
      collectionsMap.set(colName, col);
    }
    col.set(id, data);
  };
  const botStorage = new InMemoryBotImageBinaryStorageAdapter();
  const originalJpeg = makeSolidImageBuffer(600, 300, 'jpeg');
  const preCachedThumbWebp = makeSolidImageBuffer(200, 100, 'webp');
  botStorage.seedOriginal('images/asset_pre_01', originalJpeg);
  botStorage.seedThumbnail('asset_pre_01', preCachedThumbWebp);
  botStorage.seedOriginal('images/img_on_demand_02', originalJpeg);
  botStorage.seedOriginal('images/asset_locked_03', originalJpeg);

  seedDoc('lounge_users/uid_owner', makeActiveUser('uid_owner') as unknown as Record<string, unknown>);
  seedDoc('lounge_users/uid_other', makeActiveUser('uid_other') as unknown as Record<string, unknown>);
  seedDoc(
    'lounge_users/uid_suspended',
    makeActiveUser('uid_suspended', 'SUSPENDED') as unknown as Record<string, unknown>,
  );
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
    ...BASE_PROD_ENV,
    NODE_ENV: 'test',
    GCP_PROJECT_ID: 'demo-rebecca-local',
    STRIPE_SECRET_KEY: undefined,
    STRIPE_WEBHOOK_SECRET: undefined,
    LOUNGE_ATTACHMENT_BUCKET_NAME: 'demo-lounge-attachments',
    IMAGE_BUCKET_NAME: 'demo-bot-images-bucket',
  });
  const deps = createProductionLoungeDependencies(
    {},
    {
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
    },
  );
  return {
    app: createLoungeApp(deps),
    firestore,
    collections: getCollections(firestore),
    config,
    deps,
    botStorage,
    originalJpeg,
    preCachedThumbWebp,
  };
}

describe('Authenticated BFF Gallery Illustration Streaming & Fail-Fast Isolation', () => {
  describe('loungeGalleryUrl.utils', () => {
    it('builds safe BFF gallery paths and rejects traversal or empty asset IDs', () => {
      expect(buildLoungeGalleryImagePath('asset_01-AB')).toBe(
        '/api/v1/lounge/gallery/asset_01-AB/image',
      );
      expect(() => buildLoungeGalleryImagePath('../bad')).toThrow(/Invalid Bot gallery assetId/);
      expect(() => buildLoungeGalleryImagePath('   ')).toThrow(/Invalid Bot gallery assetId/);
    });

    it.each([
      { raw: undefined, assetId: 'a1', expected: undefined },
      { raw: '   ', assetId: 'a1', expected: undefined },
      { raw: 'gs://bot-images/images/a1.jpg', assetId: 'a1', expected: '/api/v1/lounge/gallery/a1/image' },
      { raw: 'GS://bot-images/images/a1.jpg', assetId: 'a1', expected: '/api/v1/lounge/gallery/a1/image' },
      { raw: 'gs://bot-images/images/a1.jpg', assetId: undefined, expected: undefined },
      { raw: 'gs://bot-images/images/a1.jpg', assetId: '../bad', expected: undefined },
      { raw: 'assets/preset.webp', assetId: undefined, expected: 'assets/preset.webp' },
      { raw: '/assets/preset.webp', assetId: undefined, expected: '/assets/preset.webp' },
      { raw: 'https://cdn.example.com/ok.webp', assetId: undefined, expected: 'https://cdn.example.com/ok.webp' },
      { raw: '/api/v1/lounge/gallery/a1/image', assetId: undefined, expected: '/api/v1/lounge/gallery/a1/image' },
      { raw: 'javascript:alert(1)', assetId: undefined, expected: undefined },
      { raw: 'data:image/png;base64,AAAA', assetId: undefined, expected: undefined },
      { raw: 'http://insecure.example.com/a.webp', assetId: undefined, expected: undefined },
      { raw: 'assets/../secret.webp', assetId: undefined, expected: undefined },
      { raw: 'https://storage.googleapis.com/bot-images/images/a1.jpg', assetId: 'a1', expected: undefined },
      { raw: 'https://storage.cloud.google.com/bot-images/images/a1.jpg', assetId: 'a1', expected: undefined },
      { raw: 'https://bot-images.storage.googleapis.com/images/a1.jpg', assetId: 'a1', expected: undefined },
    ])('resolves gallery URL %s (assetId=%s)', ({ raw, assetId, expected }) => {
      expect(resolveLoungeGalleryResponseUrl(raw, assetId)).toBe(expected);
    });

    it('enforces exact allowed Bot bucket parsing and blocks attachment or traversal gs:// URIs', () => {
      expect(
        parseAllowedBotImageGsUri('gs://bot-images/images/a1.jpg', 'bot-images', 'att-bucket'),
      ).toEqual({ bucket: 'bot-images', objectPath: 'images/a1.jpg' });
      expect(
        parseAllowedBotImageGsUri('GS://bot-images/images/a1.jpg', 'bot-images', 'att-bucket'),
      ).toEqual({ bucket: 'bot-images', objectPath: 'images/a1.jpg' });
      expect(
        parseAllowedBotImageGsUri(
          'gs://att-bucket/lounge-attachments/u/a.webp',
          'bot-images',
          'att-bucket',
        ),
      ).toBeNull();
      expect(
        parseAllowedBotImageGsUri('gs://other-bucket/images/a1.jpg', 'bot-images', 'att-bucket'),
      ).toBeNull();
      expect(
        parseAllowedBotImageGsUri('gs://bot-images/images/../secret', 'bot-images', undefined),
      ).toBeNull();
      expect(parseAllowedBotImageGsUri('gs://bot-images', 'bot-images', undefined)).toBeNull();
      expect(parseAllowedBotImageGsUri('https://example.com/a.jpg', 'bot-images', undefined)).toBeNull();
    });
  });

  describe('BotImageThumbnailMemoryCache & IMAGE_BUCKET_NAME config', () => {
    it('enforces LRU eviction, skips oversized entries, and rejects blank keys', () => {
      const cache = new BotImageThumbnailMemoryCache(2, 10);
      expect(cache.get('missing')).toBeNull();
      expect(cache.get('   ')).toBeNull();
      expect(() => cache.set('  ', Buffer.from([1]))).toThrow(/must not be empty/);

      cache.set('too_big', Buffer.alloc(11));
      expect(cache.get('too_big')).toBeNull();

      cache.set('a', Buffer.alloc(6, 1));
      cache.set('b', Buffer.alloc(4, 2));
      expect(cache.get('a')).toEqual(Buffer.alloc(6, 1));
      cache.set('c', Buffer.alloc(4, 3));
      expect(cache.get('b')).toBeNull();
      expect(cache.get('c')).toEqual(Buffer.alloc(4, 3));
      cache.clear();
      expect(cache.get('a')).toBeNull();
    });

    it('requires IMAGE_BUCKET_NAME distinct from LOUNGE_ATTACHMENT_BUCKET_NAME outside emulator mode', () => {
      expect(() => loadLoungeRuntimeConfig(BASE_PROD_ENV)).toThrow(/IMAGE_BUCKET_NAME is required/);
      expect(() =>
        loadLoungeRuntimeConfig({ ...BASE_PROD_ENV, IMAGE_BUCKET_NAME: 'demo-attachments-bucket' }),
      ).toThrow(/IMAGE_BUCKET_NAME must not match LOUNGE_ATTACHMENT_BUCKET_NAME/);

      const valid = loadLoungeRuntimeConfig({
        ...BASE_PROD_ENV,
        IMAGE_BUCKET_NAME: 'demo-bot-images-bucket',
      });
      expect(valid.botImageBucketName).toBe('demo-bot-images-bucket');
      expect(() =>
        createProductionLoungeDependencies({}, { config: { ...valid, botImageBucketName: undefined } }),
      ).toThrow(/IMAGE_BUCKET_NAME is required/);
    });
  });

  describe('GcsBotImageBinaryStorageAdapter', () => {
    it('fails fast when bucket name is empty or whitespace', () => {
      expect(() => new GcsBotImageBinaryStorageAdapter('   ')).toThrow(/must not be empty/);
    });

    it('reads valid thumbnails, returns null on 404 or traversal, and throws on corrupt MIME or GCS error', async () => {
      const validWebp = makeSolidImageBuffer(12, 12, 'webp');
      const validJpeg = makeSolidImageBuffer(20, 16, 'jpeg');
      const downloads = new Map<string, () => Promise<[Buffer]>>([
        ['thumbnails/ok_thumb.webp', async () => [validWebp]],
        ['thumbnails/corrupt.webp', async () => [validJpeg]],
        ['thumbnails/bad_bytes.webp', async () => [Buffer.from('not-a-raster-image')]],
        [
          'thumbnails/err.webp',
          async () => {
            throw Object.assign(new Error('permission denied'), { code: 403 });
          },
        ],
      ]);
      const adapter = new GcsBotImageBinaryStorageAdapter('demo-bot-images-bucket', {
        bucket: () => ({
          file: (filePath: string) => ({
            download: async () => {
              const fn = downloads.get(filePath);
              if (!fn) throw Object.assign(new Error('not found'), { code: 404 });
              return fn();
            },
          }),
        }),
      } as unknown as Storage);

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
    });

    it('reads valid originals, returns null on 404, and throws on corrupt bytes or GCS error', async () => {
      const validJpeg = makeSolidImageBuffer(20, 16, 'jpeg');
      const downloads = new Map<string, () => Promise<[Buffer]>>([
        ['images/ok.jpg', async () => [validJpeg]],
        ['images/corrupt.jpg', async () => [Buffer.from('not-a-raster-image')]],
        [
          'images/err.jpg',
          async () => {
            throw Object.assign(new Error('backend outage'), { code: 503 });
          },
        ],
      ]);
      const adapter = new GcsBotImageBinaryStorageAdapter('demo-bot-images-bucket', {
        bucket: () => ({
          file: (filePath: string) => ({
            download: async () => {
              const fn = downloads.get(filePath);
              if (!fn) throw Object.assign(new Error('not found'), { code: 404 });
              return fn();
            },
          }),
        }),
      } as unknown as Storage);

      expect(await adapter.readOriginalObject('images/missing.jpg')).toBeNull();
      expect(await adapter.readOriginalObject('images/ok.jpg')).toEqual({
        buffer: validJpeg,
        contentType: 'image/jpeg',
      });
      await expect(adapter.readOriginalObject('images/corrupt.jpg')).rejects.toThrow(
        /invalid or unsupported raster format/,
      );
      await expect(adapter.readOriginalObject('images/err.jpg')).rejects.toThrow(
        /Failed to read Bot original image object/,
      );
    });
  });

  describe('BFF HTTP gallery image endpoint and isolation', () => {
    it('enforces auth (401), allows SUSPENDED read-only (200/404), EEA geo block (403), and invalid size query (400)', async () => {
      const { app } = setupGalleryApp();

      expect((await request(app).get('/api/v1/lounge/gallery/asset_pre_01/image')).status).toBe(401);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/gallery/asset_pre_01/image')
            .set('Authorization', 'Bearer uid_suspended')
        ).status,
      ).not.toBe(403);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/gallery/asset_pre_01/image')
            .set('Authorization', 'Bearer uid_owner')
            .set('x-client-country', 'DE')
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/gallery/asset_pre_01/image?size=huge')
            .set('Authorization', 'Bearer uid_owner')
        ).status,
      ).toBe(400);
    });

    it('rewrites gs:// URLs in gallery and message list DTOs to authenticated BFF paths', async () => {
      const { app } = setupGalleryApp();

      const galleryRes = await request(app)
        .get('/api/v1/lounge/gallery')
        .set('Authorization', 'Bearer uid_owner');
      const msgRes = await request(app)
        .get('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer uid_owner');

      expect(galleryRes.status).toBe(200);
      expect(JSON.stringify(galleryRes.body)).not.toContain('gs://');
      expect(galleryRes.body.data[0].imageUrl).toBe('/api/v1/lounge/gallery/asset_pre_01/image');
      expect(msgRes.status).toBe(200);
      expect(JSON.stringify(msgRes.body)).not.toContain('gs://');
      expect(msgRes.body.data[0].imageUrl).toBe('/api/v1/lounge/gallery/asset_pre_01/image');
    });

    it('serves pre-cached WebP thumbnail with hardened headers and hits RAM cache on repeat request', async () => {
      const { app, botStorage, preCachedThumbWebp } = setupGalleryApp();
      const first = await request(app)
        .get('/api/v1/lounge/gallery/asset_pre_01/image?size=thumbnail')
        .set('Authorization', 'Bearer uid_owner');

      expect(first.status).toBe(200);
      expect(first.headers['content-type']).toMatch(/^image\/webp/);
      expect(first.headers['cache-control']).toBe('private, max-age=3600');
      expect(first.headers['vary']).toBe('Authorization');
      expect(first.headers['x-content-type-options']).toBe('nosniff');
      expect(first.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(first.headers['content-security-policy']).toBe("default-src 'none'");
      expect(first.body).toEqual(preCachedThumbWebp);

      const readThumbSpy = jest.spyOn(botStorage, 'readPreCachedThumbnail');
      const second = await request(app)
        .get('/api/v1/lounge/gallery/asset_pre_01/image?size=thumbnail')
        .set('Authorization', 'Bearer uid_owner');
      expect(second.status).toBe(200);
      expect(second.body).toEqual(preCachedThumbWebp);
      expect(readThumbSpy).not.toHaveBeenCalled();
    });

    it('generates on-demand WebP thumbnail on cache miss and streams original JPEG for full size', async () => {
      const { app, originalJpeg } = setupGalleryApp();

      const thumb = await request(app)
        .get('/api/v1/lounge/gallery/img_on_demand_02/image?size=thumbnail')
        .set('Authorization', 'Bearer uid_owner');
      expect(thumb.status).toBe(200);
      expect(detectRasterMimeByMagicBytes(thumb.body)).toBe('image/webp');

      const full = await request(app)
        .get('/api/v1/lounge/gallery/asset_pre_01/image')
        .set('Authorization', 'Bearer uid_owner');
      expect(full.status).toBe(200);
      expect(full.headers['content-type']).toMatch(/^image\/jpeg/);
      expect(full.body).toEqual(originalJpeg);
    });

    it.each([
      { label: 'foreign user', token: 'uid_other', assetId: 'asset_pre_01' },
      { label: 'locked asset', token: 'uid_owner', assetId: 'asset_locked_03' },
      { label: 'nonexistent asset', token: 'uid_owner', assetId: 'nonexistent_asset' },
      { label: 'failed catalog asset', token: 'uid_owner', assetId: 'asset_failed_04' },
      { label: 'wrong bucket asset', token: 'uid_owner', assetId: 'asset_wrong_bucket_05' },
      { label: 'traversal assetId', token: 'uid_owner', assetId: 'invalid..id' },
    ])('returns uniform 404 for $label', async ({ token, assetId }) => {
      const { app } = setupGalleryApp();
      const res = await request(app)
        .get(`/api/v1/lounge/gallery/${assetId}/image`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    });
  });

  describe('LoungeGalleryUseCase & controller edge cases', () => {
    it('requires explicit bucket policy and rejects missing assetId controller param with 400', async () => {
      const { collections, deps, botStorage } = setupGalleryApp();
      const repo = new LoungeGalleryRepository(setupGalleryApp().firestore, collections);

      expect(
        () =>
          new LoungeGalleryUseCase(
            repo,
            deps.authUseCase as never,
            { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
            botStorage,
            new BotImageThumbnailMemoryCache(),
            {},
          ),
      ).toThrow(/BotImageBucketPolicy requires allowedBucketName/);

      const useCase = new LoungeGalleryUseCase(
        repo,
        deps.authUseCase as never,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        botStorage,
        new BotImageThumbnailMemoryCache(),
        { allowAnyBucketForLocalEmulator: true },
      );
      const ctrl = new LoungeGalleryController(useCase, 'JP', 'x-client-country');
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        setHeader: jest.fn(),
        send: jest.fn(),
      } as unknown as Response;
      await ctrl.getGalleryImage(
        {
          headers: {},
          params: {},
          query: {},
          loungeIdentity: { uid: 'uid_owner', xUserId: 'x', xHandle: '@x', displayName: 'X', avatarUrl: '' },
        } as unknown as LoungeAuthenticatedRequest,
        res,
      );
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('generates thumbnail for img_ edge ID and falls back to original bytes when decode fails', async () => {
      const { originalJpeg } = setupGalleryApp();
      const repo = {
        findUnlockedGalleryItem: async () => ({
          id: 'uid_owner_img_',
          uid: 'uid_owner',
          assetId: 'img_',
          unlocked: true,
        }),
        findReadyBotImageUrl: async () => 'gs://demo-bot-images-bucket/images/img_',
      } as unknown as LoungeGalleryRepository;
      const authStub = {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never;

      const edgeStorage = new InMemoryBotImageBinaryStorageAdapter();
      edgeStorage.seedOriginal('images/img_', originalJpeg);
      const edgeUseCase = new LoungeGalleryUseCase(
        repo,
        authStub,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        edgeStorage,
        new BotImageThumbnailMemoryCache(),
        { allowedBucketName: 'demo-bot-images-bucket' },
      );
      expect((await edgeUseCase.getGalleryImage('uid_owner', 'img_', 'thumbnail')).mimeType).toBe(
        'image/webp',
      );

      const hugeJpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x20, 0x00, 0x20, 0x00, 0x03, 0x01, 0x11, 0x00,
      ]);
      const oversizedStorage: IBotImageBinaryStoragePort = {
        readPreCachedThumbnail: async () => null,
        readOriginalObject: async () => ({ buffer: hugeJpeg, contentType: 'image/jpeg' }),
      };
      const fallbackUseCase = new LoungeGalleryUseCase(
        repo,
        authStub,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        oversizedStorage,
        new BotImageThumbnailMemoryCache(),
        { allowedBucketName: 'demo-bot-images-bucket' },
      );
      expect(await fallbackUseCase.getGalleryImage('uid_owner', 'img_', 'thumbnail')).toEqual({
        buffer: hugeJpeg,
        mimeType: 'image/jpeg',
      });
    });

    it('rejects corrupt in-memory original bytes and returns 404 when original blob is missing', async () => {
      const { collections } = setupGalleryApp();
      const authStub = {
        async findUserByUid(uid: string) {
          return uid === 'uid_owner' ? makeActiveUser('uid_owner') : null;
        },
      } as never;

      const corruptMem = new InMemoryBotImageBinaryStorageAdapter();
      corruptMem.seedOriginal('images/corrupt_orig', Buffer.from('not-an-image'));
      await expect(corruptMem.readOriginalObject('images/corrupt_orig')).rejects.toThrow(
        /invalid or unsupported raster format/,
      );

      const emptyUseCase = new LoungeGalleryUseCase(
        new LoungeGalleryRepository(setupGalleryApp().firestore, collections),
        authStub,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        { readPreCachedThumbnail: async () => null, readOriginalObject: async () => null },
        new BotImageThumbnailMemoryCache(),
        { allowedBucketName: 'demo-bot-images-bucket', forbiddenBucketName: 'demo-lounge-attachments' },
      );
      await expect(emptyUseCase.getGalleryImage('uid_owner', 'asset_pre_01', 'thumbnail')).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(emptyUseCase.getGalleryImage('uid_owner', 'asset_pre_01', 'full')).rejects.toMatchObject({
        statusCode: 404,
      });
    });

    it('strips unresolvable gs:// URLs in listGallery', async () => {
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
      const rewritten = await new LoungeGalleryUseCase(
        repoWithBadGs,
        { async findUserByUid() { return makeActiveUser('uid_owner'); } } as never,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        { readPreCachedThumbnail: async () => null, readOriginalObject: async () => null },
        new BotImageThumbnailMemoryCache(),
        { allowAnyBucketForLocalEmulator: true },
      ).listGallery('uid_owner');
      expect(rewritten.data.map((item) => item.imageUrl)).toEqual([
        '/api/v1/lounge/gallery/asset_pre_01/image',
        '',
      ]);
    });

    it('maps 503 auth errors cleanly on GET /gallery', async () => {
      const { firestore, config, botStorage } = setupGalleryApp();
      const unavailableDeps = createProductionLoungeDependencies(
        {},
        {
          config,
          firestore,
          botImageStorage: botStorage,
          authVerifier: {
            verifyBearerToken: async () => {
              throw new LoungeHttpError(503, 'Authentication service temporarily unavailable', {
                code: 'AUTH_SERVICE_UNAVAILABLE',
              });
            },
          },
        },
      );
      const res = await request(createLoungeApp(unavailableDeps))
        .get('/api/v1/lounge/gallery')
        .set('Authorization', 'Bearer any_token');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        error: 'Service temporarily unavailable',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      });
    });

    it('deduplicates concurrent cache misses for the same asset via single-flight', async () => {
      const { originalJpeg } = setupGalleryApp();
      let releaseRead!: () => void;
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      let markReadStarted!: () => void;
      const readStarted = new Promise<void>((resolve) => {
        markReadStarted = resolve;
      });
      const readOriginalObject = jest.fn(async () => {
        markReadStarted();
        await readGate;
        return { buffer: originalJpeg, contentType: 'image/jpeg' as const };
      });
      const useCase = new LoungeGalleryUseCase(
        {
          findUnlockedGalleryItem: async (_uid: string, assetId: string) => ({
            id: `uid_owner_${assetId}`,
            uid: 'uid_owner',
            assetId,
            unlocked: true,
          }),
          findReadyBotImageUrl: async (assetId: string) =>
            `gs://demo-bot-images-bucket/images/${assetId}`,
        } as unknown as LoungeGalleryRepository,
        { async findUserByUid() { return makeActiveUser('uid_owner'); } } as never,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        { readPreCachedThumbnail: async () => null, readOriginalObject },
        new BotImageThumbnailMemoryCache(),
        { allowedBucketName: 'demo-bot-images-bucket' },
      );

      const p1 = useCase.getGalleryImage('uid_owner', 'img_singleflight_01', 'thumbnail');
      const p2 = useCase.getGalleryImage('uid_owner', 'img_singleflight_01', 'thumbnail');
      const p3 = useCase.getGalleryImage('uid_owner', 'img_singleflight_01', 'thumbnail');

      await readStarted;
      releaseRead();

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(readOriginalObject).toHaveBeenCalledTimes(1);
      expect(r1.mimeType).toBe('image/webp');
      expect(r2.buffer).toEqual(r1.buffer);
      expect(r3.buffer).toEqual(r1.buffer);
    });

    it('serializes distinct cache misses to max concurrency 1 and releases lock on error', async () => {
      const { originalJpeg } = setupGalleryApp();
      let active = 0;
      let maxObservedConcurrency = 0;
      const events: string[] = [];

      const readOriginalObject = jest.fn(async (objectPath: string) => {
        active += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, active);
        events.push(`start:${objectPath}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
        events.push(`end:${objectPath}`);
        active -= 1;
        if (objectPath.endsWith('asset_fail')) {
          throw new Error('simulated GCS read failure');
        }
        return { buffer: originalJpeg, contentType: 'image/jpeg' as const };
      });

      const useCase = new LoungeGalleryUseCase(
        {
          findUnlockedGalleryItem: async (_uid: string, assetId: string) => ({
            id: `uid_owner_${assetId}`,
            uid: 'uid_owner',
            assetId,
            unlocked: true,
          }),
          findReadyBotImageUrl: async (assetId: string) =>
            `gs://demo-bot-images-bucket/images/${assetId}`,
        } as unknown as LoungeGalleryRepository,
        { async findUserByUid() { return makeActiveUser('uid_owner'); } } as never,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
        { readPreCachedThumbnail: async () => null, readOriginalObject },
        new BotImageThumbnailMemoryCache(),
        { allowedBucketName: 'demo-bot-images-bucket' },
      );

      const failCall = useCase.getGalleryImage('uid_owner', 'asset_fail', 'thumbnail');
      const coalescedFailCall = useCase.getGalleryImage('uid_owner', 'asset_fail', 'thumbnail');
      const queuedOkCall = useCase.getGalleryImage('uid_owner', 'asset_ok', 'thumbnail');

      await expect(failCall).rejects.toThrow('simulated GCS read failure');
      await expect(coalescedFailCall).rejects.toThrow('simulated GCS read failure');
      const okRes = await queuedOkCall;

      expect(maxObservedConcurrency).toBe(1);
      expect(events).toEqual([
        'start:images/asset_fail',
        'end:images/asset_fail',
        'start:images/asset_ok',
        'end:images/asset_ok',
      ]);
      expect(okRes.mimeType).toBe('image/webp');

      // Single-flight entry must have been cleared after rejection so a retry executes cleanly.
      const retryCall = useCase.getGalleryImage('uid_owner', 'asset_fail', 'thumbnail');
      await expect(retryCall).rejects.toThrow('simulated GCS read failure');
      expect(readOriginalObject).toHaveBeenCalledTimes(3);
    });
  });
});
