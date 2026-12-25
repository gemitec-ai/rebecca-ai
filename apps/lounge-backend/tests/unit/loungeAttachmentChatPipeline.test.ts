import type { GoogleGenAI, Part } from '@google/genai';

import { type Firestore } from '@google-cloud/firestore';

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
import { loadLoungeRuntimeConfig, loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import { InMemoryLoungeAttachmentStorageAdapter, LoungeAttachmentMemoryCache } from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import { LoungeAttachmentController } from '../../src/features/attachments/controllers/loungeAttachment.controller';
import { FirestoreLoungeAttachmentRepository } from '../../src/features/attachments/repositories/loungeAttachment.repository';
import { LoungeAttachmentUseCase } from '../../src/features/attachments/usecases/loungeAttachment.usecase';
import type { LoungeAuthenticatedRequest } from '../../src/middleware/loungeAuth';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { GeminiLoungeAiAdapter } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { LocalEmulatorLoungeAiAdapter } from '../../src/features/sessions/adapters/localEmulatorLoungeAi.adapter';
import { composeLoungeDialoguePrompt } from '../../src/features/sessions/domain/loungePrompt.composer';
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

describe('Private Lounge Attachment Chat Pipeline & Multimodal Context', () => {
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
