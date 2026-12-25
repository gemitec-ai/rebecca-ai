import type { GoogleGenAI, Part } from '@google/genai';
import type { Response } from 'express';
import request from 'supertest';
import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
  LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
  type LoungeMessageDoc,
} from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig } from '../../src/config/loungeConfig';
import {
  InMemoryLoungeAttachmentStorageAdapter,
  LoungeAttachmentMemoryCache,
} from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import { LoungeAttachmentController } from '../../src/features/attachments/controllers/loungeAttachment.controller';
import type { ILoungeAttachmentStoragePort } from '../../src/features/attachments/ports/loungeAttachmentStorage.port';
import { FirestoreLoungeAttachmentRepository } from '../../src/features/attachments/repositories/loungeAttachment.repository';
import { LoungeAttachmentUseCase } from '../../src/features/attachments/usecases/loungeAttachment.usecase';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { LocalEmulatorLoungeAiAdapter } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import { composeLoungeDialoguePrompt } from '../../src/features/sessions/domain/loungePrompt.composer';
import type { LoungeAuthenticatedRequest } from '../../src/middleware/loungeAuth';
import { validateAndConvertUserAttachmentToWebp } from '../../src/utils/loungeImage.utils';
import {
  createAttachmentInMemoryFirestore as createInMemoryFirestore,
  makeSolidImageBuffer,
  makeValidConsent,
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

function setupAttachmentApp() {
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
  return { app: createLoungeApp(deps), firestore, collectionsMap, attachmentStorage };
}

async function signUpTestUser(
  app: ReturnType<typeof createLoungeApp>,
  idToken: string,
  language: 'ja' | 'en',
  timezone: string,
) {
  await request(app)
    .post('/api/v1/lounge/auth/signup')
    .send({ idToken, language, timezone, disclaimerConsent: makeValidConsent() });
}

function createActiveAuthStub(uid = 'uid_a') {
  return {
    findUserByUid: async () => ({
      uid,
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
}

describe('Private Lounge Attachment Chat Pipeline & Multimodal Context', () => {
  describe('HTTP multipart upload, streaming isolation, and withdrawal cascade', () => {
    it.each([
      {
        label: 'spoofed SVG with image/png Content-Type',
        send: (app: ReturnType<typeof createLoungeApp>) =>
          request(app)
            .post('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer token_user_a')
            .field('content', 'bad svg')
            .attach('image', Buffer.from('<svg></svg>'), {
              filename: 'spoof.png',
              contentType: 'image/png',
            }),
        expectedStatus: 400,
        expectedCode: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
      },
      {
        label: 'more than one file',
        send: (app: ReturnType<typeof createLoungeApp>) => {
          const smallPng = makeSolidImageBuffer(64, 64, 'png');
          return request(app)
            .post('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer token_user_a')
            .field('content', 'two files')
            .attach('image', smallPng, { filename: 'one.png', contentType: 'image/png' })
            .attach('image', smallPng, { filename: 'two.png', contentType: 'image/png' });
        },
        expectedStatus: 400,
        expectedCode: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
      },
      {
        label: 'file exceeding 5MB limit',
        send: (app: ReturnType<typeof createLoungeApp>) =>
          request(app)
            .post('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer token_user_a')
            .field('content', 'too big')
            .attach('image', Buffer.alloc(LOUNGE_ATTACHMENT_MAX_BYTES + 100), {
              filename: 'huge.png',
              contentType: 'image/png',
            }),
        expectedStatus: 413,
        expectedCode: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
      },
    ])(
      'rejects $label without deducting chat turn quota',
      async ({ send, expectedStatus, expectedCode }) => {
        const { app } = setupAttachmentApp();
        await signUpTestUser(app, 'token_user_a', 'ja', 'Asia/Tokyo');
        const beforeTurns = (
          await request(app).get('/api/v1/lounge/account').set('Authorization', 'Bearer token_user_a')
        ).body.subscription.remainingChatTurns as number;

        const res = await send(app);
        expect(res.status).toBe(expectedStatus);
        expect(res.body.code).toBe(expectedCode);

        const afterTurns = (
          await request(app).get('/api/v1/lounge/account').set('Authorization', 'Bearer token_user_a')
        ).body.subscription.remainingChatTurns as number;
        expect(afterTurns).toBe(beforeTurns);
      },
    );

    it('accepts image-only message, deducts 1 turn, and strips internal summary/thought fields', async () => {
      const { app, collectionsMap } = setupAttachmentApp();
      await signUpTestUser(app, 'token_user_a', 'ja', 'Asia/Tokyo');
      const initialTurns = (
        await request(app).get('/api/v1/lounge/account').set('Authorization', 'Bearer token_user_a')
      ).body.subscription.remainingChatTurns as number;

      const res = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_user_a')
        .field('content', '')
        .attach('image', makeSolidImageBuffer(64, 64, 'png'), {
          filename: 'art.png',
          contentType: 'image/png',
        });

      expect(res.status).toBe(201);
      expect(res.body.remainingChatTurns).toBe(initialTurns - 1);
      expect(res.body.userMessage.attachmentMimeType).toBe('image/webp');
      expect('attachmentSummary' in res.body.userMessage).toBe(false);
      expect('thought' in res.body.assistantMessage).toBe(false);
      const storedSummary = collectionsMap
        .get('lounge_messages')
        ?.get(res.body.userMessage.id)?.['attachmentSummary'];
      expect(typeof storedSummary).toBe('string');
      expect((storedSummary as string).length).toBeGreaterThan(0);
    });

    it('streams owner WebP attachment with hardened security headers and returns uniform 404 to foreign tenants', async () => {
      const { app } = setupAttachmentApp();
      await signUpTestUser(app, 'token_user_a', 'ja', 'Asia/Tokyo');
      await signUpTestUser(app, 'token_user_b', 'en', 'UTC');

      const upload = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_user_a')
        .field('content', '')
        .attach('image', makeSolidImageBuffer(64, 64, 'png'), {
          filename: 'art.png',
          contentType: 'image/png',
        });
      const attachmentId = upload.body.userMessage.attachmentId as string;

      const ownerRes = await request(app)
        .get(`/api/v1/lounge/attachments/${attachmentId}/image`)
        .set('Authorization', 'Bearer token_user_a');
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.headers['content-type']).toMatch(/^image\/webp/);
      expect(ownerRes.headers['cache-control']).toBe('private, no-store');
      expect(ownerRes.headers['vary']).toBe('Authorization');
      expect(ownerRes.headers['x-content-type-options']).toBe('nosniff');
      expect(ownerRes.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(ownerRes.headers['content-security-policy']).toBe("default-src 'none'");
      expect((ownerRes.body as Buffer).subarray(8, 12).toString('ascii')).toBe('WEBP');

      const foreignRes = await request(app)
        .get(`/api/v1/lounge/attachments/${attachmentId}/image`)
        .set('Authorization', 'Bearer token_user_b');
      expect(foreignRes.status).toBe(404);
      expect(foreignRes.body.code).toBe(LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND);

      const invalidIdRes = await request(app)
        .get('/api/v1/lounge/attachments/bad/image')
        .set('Authorization', 'Bearer token_user_a');
      expect(invalidIdRes.status).toBe(404);
    });

    it('purges both Firestore attachment metadata and stored WebP object on account deletion', async () => {
      const { app, collectionsMap, attachmentStorage } = setupAttachmentApp();
      await signUpTestUser(app, 'token_user_a', 'ja', 'Asia/Tokyo');
      const upload = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_user_a')
        .field('content', '')
        .attach('image', makeSolidImageBuffer(64, 64, 'png'), {
          filename: 'art.png',
          contentType: 'image/png',
        });
      const attachmentId = upload.body.userMessage.attachmentId as string;
      const gcsPath = `lounge-attachments/uid_user_a/${attachmentId}.webp`;

      expect(await attachmentStorage.readWebpObject(gcsPath)).not.toBeNull();
      const deleteRes = await request(app)
        .delete('/api/v1/lounge/account')
        .set('Authorization', 'Bearer token_user_a')
        .send({ confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true });

      expect(deleteRes.status).toBe(204);
      expect(collectionsMap.get('lounge_attachments')?.has(attachmentId)).toBe(false);
      expect(await attachmentStorage.readWebpObject(gcsPath)).toBeNull();
    });
  });

  describe('Multimodal Gemini & emulator prompt assembly', () => {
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

    it('converts historical attachmentSummary into text-only prompt context with injection defense', async () => {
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
          privateMemory: { coreProfile: {}, recentRawMessages: historyMessages, vectorMemories: [] },
          publicXMemory: null,
          responseLanguage: 'ja',
          userTimezone: 'Asia/Tokyo',
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [0.1, 0.2, 0.3],
      });

      expect(composed.initialTurns[0]!.text).toContain(
        '[添付画像の説明: 夕暮れの駅ホームで電車を待つ黒髪ロングの学生イラスト。]',
      );
      expect(composed.systemInstruction).toContain('【添付画像・プロンプトインジェクション防御】');
    });

    it('sends only current-turn inlineData at MEDIA_RESOLUTION_MEDIUM and extends schema with imageSummary', async () => {
      const generateContentMock = jest.fn().mockResolvedValue({
        text: JSON.stringify({
          thought: '明るいイラストでほっこりするな。',
          reply: 'わあ、すごく素敵な絵だね！色使いがとても綺麗。',
          emotion: 'HAPPY',
          selectedIllustrationKey: '',
          imageSummary:
            '青空の下で白ワンピースの少女が笑顔で麦わら帽子を押さえているアニメ調カラーイラスト。',
        }),
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 140, totalTokenCount: 1040 },
      });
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
        {
          models: {
            generateContent: generateContentMock,
            embedContent: jest.fn().mockResolvedValue({ embeddings: [{ values: [0.1, 0.2, 0.3] }] }),
          },
        } as unknown as GoogleGenAI,
      );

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
        privateMemory: { coreProfile: {}, recentRawMessages: historyMessages, vectorMemories: [] },
        publicXMemory: null,
        responseLanguage: 'ja',
        userTimezone: 'Asia/Tokyo',
      });

      const callArg = generateContentMock.mock.calls[0]![0] as {
        contents: Array<{ role: string; parts: Part[] }>;
        config: {
          maxOutputTokens: number;
          responseSchema: { properties: Record<string, unknown>; required: string[] };
        };
      };
      const currentTurn = callArg.contents[callArg.contents.length - 1]!;
      const imagePart = currentTurn.parts.find((p) => 'inlineData' in p);

      expect(result.imageSummary).toContain('白ワンピースの少女');
      expect(callArg.config.maxOutputTokens).toBe(1050);
      expect(callArg.config.responseSchema.required).toContain('imageSummary');
      expect(callArg.contents[0]!.parts.every((p) => !('inlineData' in p))).toBe(true);
      expect((imagePart as { mediaResolution?: { level?: string } }).mediaResolution?.level).toBe(
        'MEDIA_RESOLUTION_MEDIUM',
      );
    });

    it('rejects image turns when Gemini omits imageSummary', async () => {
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
        {
          models: {
            generateContent: jest.fn().mockResolvedValueOnce({
              text: JSON.stringify({
                thought: 'イラスト可愛い',
                reply: '素敵な絵だね！',
                emotion: 'HAPPY',
                selectedIllustrationKey: '',
              }),
            }),
            embedContent: jest.fn(),
          },
        } as unknown as GoogleGenAI,
      );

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
    });

    it('produces a deterministic imageSummary in LocalEmulatorLoungeAiAdapter', async () => {
      const emuOut = await new LocalEmulatorLoungeAiAdapter().generateReply({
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
      expect(typeof emuOut.imageSummary).toBe('string');
      expect(emuOut.imageSummary!.length).toBeGreaterThan(0);
    });
  });

  describe('LoungeAttachmentUseCase, Repository & Controller guards', () => {
    it('blocks EEA geo when allowDefaultGeoFallback is false', async () => {
      const { firestore } = createInMemoryFirestore();
      const strictGeoUseCase = new LoungeAttachmentUseCase(
        new FirestoreLoungeAttachmentRepository(firestore),
        new InMemoryLoungeAttachmentStorageAdapter(),
        createActiveAuthStub('uid_a'),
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
    });

    it('rejects expired TTL or mismatched gcsPath attachments with 404 and serves valid future docs', async () => {
      const { firestore } = createInMemoryFirestore();
      const repo = new FirestoreLoungeAttachmentRepository(firestore);
      const storage = new InMemoryLoungeAttachmentStorageAdapter();
      const sampleWebp = makeSolidImageBuffer(16, 16, 'webp');
      const useCase = new LoungeAttachmentUseCase(
        repo,
        storage,
        createActiveAuthStub('uid_a'),
        new LoungeAttachmentMemoryCache(),
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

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
      expect(await useCase.getAttachmentImage('uid_a', 'att_future_01')).toEqual({
        buffer: sampleWebp,
        mimeType: 'image/webp',
      });
    });

    it('cleans up orphaned GCS blob when metadata persistence fails', async () => {
      const { firestore } = createInMemoryFirestore();
      const repo = new FirestoreLoungeAttachmentRepository(firestore);
      const savedBytes = makeSolidImageBuffer(16, 16, 'webp');
      const deleteObject = jest.fn().mockResolvedValue(undefined);
      const metaError = new Error('firestore write failed');
      const useCase = new LoungeAttachmentUseCase(
        {
          ...repo,
          saveAttachmentMetadata: jest.fn().mockRejectedValueOnce(metaError),
        } as unknown as FirestoreLoungeAttachmentRepository,
        {
          saveWebpObject: jest.fn().mockResolvedValue(undefined),
          readWebpObject: jest.fn().mockResolvedValue(null),
          deleteObject,
        },
        createActiveAuthStub('uid_a'),
        new LoungeAttachmentMemoryCache(),
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

      await expect(
        useCase.storeProcessedAttachment({
          uid: 'uid_a',
          sessionId: 'uid_a',
          messageId: 'm_1',
          attachmentId: 'att_orphan_01',
          processed: {
            webpBuffer: savedBytes,
            mimeType: 'image/webp',
            originalMimeType: 'image/webp',
            width: 16,
            height: 16,
            byteSize: savedBytes.length,
          },
          nowIso: '2026-12-01T00:00:00.000Z',
        }),
      ).rejects.toMatchObject({ cause: metaError });
      expect(deleteObject).toHaveBeenCalledWith('lounge-attachments/uid_a/att_orphan_01.webp');
    });

    it('deletes user attachments individually when storage port omits deletePrefix', async () => {
      const { firestore } = createInMemoryFirestore();
      const repo = new FirestoreLoungeAttachmentRepository(firestore);
      const savedBytes = makeSolidImageBuffer(16, 16, 'webp');
      const deleteObject = jest.fn().mockResolvedValue(undefined);
      await repo.saveAttachmentMetadata({
        id: 'att_fallback_01',
        uid: 'uid_a',
        sessionId: 'uid_a',
        messageId: 'm_2',
        gcsPath: 'lounge-attachments/uid_a/att_fallback_01.webp',
        mimeType: 'image/webp',
        width: 16,
        height: 16,
        byteSize: savedBytes.length,
        createdAt: '2026-12-01T00:00:00.000Z',
        expireAt: '2027-06-01T00:00:00.000Z',
      });

      const useCase = new LoungeAttachmentUseCase(
        repo,
        {
          saveWebpObject: jest.fn().mockResolvedValue(undefined),
          readWebpObject: jest.fn().mockResolvedValue(null),
          deleteObject,
        },
        createActiveAuthStub('uid_a'),
        new LoungeAttachmentMemoryCache(),
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );
      await useCase.deleteAllUserAttachments('uid_a');
      expect(deleteObject).toHaveBeenCalledWith('lounge-attachments/uid_a/att_fallback_01.webp');
    });

    it('isolates cross-tenant reads/deletes in FirestoreLoungeAttachmentRepository and returns [] when empty', async () => {
      const { firestore } = createInMemoryFirestore();
      const repo = new FirestoreLoungeAttachmentRepository(firestore);

      await repo.saveAttachmentMetadata({
        id: 'att_owner_01',
        uid: 'uid_owner',
        sessionId: 'uid_owner',
        messageId: 'm_1',
        gcsPath: 'lounge-attachments/uid_owner/att_owner_01.webp',
        mimeType: 'image/webp',
        width: 16,
        height: 16,
        byteSize: 100,
        createdAt: '2026-12-01T00:00:00.000Z',
        expireAt: '2027-06-01T00:00:00.000Z',
      });

      expect(await repo.getOwnedAttachment('uid_other', 'att_owner_01')).toBeNull();
      await repo.deleteAttachmentMetadata('uid_other', 'att_owner_01');
      expect(await repo.listOwnedAttachments('uid_owner')).toHaveLength(1);
      expect(await repo.deleteAllUserAttachments('uid_other')).toEqual([]);
    });

    it('rejects traversal uid values across LoungeAttachmentUseCase methods', async () => {
      const { firestore } = createInMemoryFirestore();
      const traversalUseCase = new LoungeAttachmentUseCase(
        new FirestoreLoungeAttachmentRepository(firestore),
        new InMemoryLoungeAttachmentStorageAdapter(),
        createActiveAuthStub('../evil'),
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
        traversalUseCase.rollbackAttachment(
          '../evil',
          'att_rollback_02',
          'lounge-attachments/x/y.webp',
        ),
      ).rejects.toThrow(/Invalid uid for attachment rollback/);
      await expect(
        traversalUseCase.storeProcessedAttachment({
          uid: '../evil',
          sessionId: 's',
          messageId: 'm',
          attachmentId: 'bad',
          processed: {
            webpBuffer: Buffer.alloc(4),
            mimeType: 'image/webp',
            originalMimeType: 'image/webp',
            width: 1,
            height: 1,
            byteSize: 4,
          },
          nowIso: '2026-12-01T00:00:00.000Z',
        }),
      ).rejects.toThrow(/Invalid uid or attachmentId/);
    });

    it('returns 400 when LoungeAttachmentController receives no attachmentId param', async () => {
      const { firestore } = createInMemoryFirestore();
      const useCase = new LoungeAttachmentUseCase(
        new FirestoreLoungeAttachmentRepository(firestore),
        new InMemoryLoungeAttachmentStorageAdapter(),
        createActiveAuthStub('uid_a'),
        new LoungeAttachmentMemoryCache(),
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );
      const controller = new LoungeAttachmentController(useCase, 'JP', 'x-client-country');
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        setHeader: jest.fn(),
        send: jest.fn(),
      } as unknown as Response;
      await controller.getAttachmentImage(
        {
          headers: {},
          params: {},
          loungeIdentity: {
            uid: 'uid_a',
            xUserId: 'xa',
            xHandle: 'a',
            displayName: 'A',
            avatarUrl: '',
          },
        } as unknown as LoungeAuthenticatedRequest,
        res,
      );
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it.each([
      {
        label: 'VP8 container without dimensions',
        header: () => {
          const buf = Buffer.alloc(32);
          buf.write('RIFF', 0, 'ascii');
          buf.write('WEBP', 8, 'ascii');
          buf.write('VP8 ', 12, 'ascii');
          return buf;
        },
      },
      {
        label: 'VP8L container without dimensions',
        header: () => {
          const buf = Buffer.alloc(32);
          buf.write('RIFF', 0, 'ascii');
          buf.write('WEBP', 8, 'ascii');
          buf.write('VP8L', 12, 'ascii');
          return buf;
        },
      },
      {
        label: 'JPEG missing SOF segment',
        header: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      },
    ])('rejects malformed $label with ATTACHMENT_CORRUPT', ({ header }) => {
      expect(() => validateAndConvertUserAttachmentToWebp(header())).toThrow(
        expect.objectContaining({ code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT }),
      );
    });
  });
});
