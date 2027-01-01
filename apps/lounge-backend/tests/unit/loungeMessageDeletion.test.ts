import request from 'supertest';
import { getCollections } from '@rebecca/db';
import {
  LOUNGE_ERROR_CODE_ACCOUNT_DELETING,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
  LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN,
  LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
  LOUNGE_ERROR_CODE_TURN_IN_PROGRESS,
  type LoungeMessageDoc,
  type LoungeSession,
} from '@rebecca/types';
import { createLoungeApp, createProductionLoungeDependencies } from '../../src/app';
import { loadLoungeRuntimeConfig, loadTrialHmacKeyring } from '../../src/config/loungeConfig';
import {
  InMemoryLoungeAttachmentStorageAdapter,
  LoungeAttachmentMemoryCache,
} from '../../src/features/attachments/adapters/gcsLoungeAttachmentStorage.adapter';
import type { ILoungeAttachmentStoragePort } from '../../src/features/attachments/ports/loungeAttachmentStorage.port';
import { FirestoreLoungeAttachmentRepository } from '../../src/features/attachments/repositories/loungeAttachment.repository';
import { LoungeAttachmentUseCase } from '../../src/features/attachments/usecases/loungeAttachment.usecase';
import { LoungeAccountRepository } from '../../src/features/account/repositories/loungeAccount.repository';
import { LoungeAuthRepository } from '../../src/features/auth/repositories/loungeAuth.repository';
import { LocalTestStripeGatewayAdapter } from '../../src/features/billing/adapters/localTestStripeGateway.adapter';
import { FirestoreLoungeDreamingStore } from '../../src/features/dreaming/loungeDreaming.service';
import { LoungeGalleryRepository } from '../../src/features/gallery/repositories/loungeGallery.repository';
import { normalizeGeminiContents } from '../../src/features/sessions/adapters/geminiLoungeAi.adapter';
import { buildToolDispatchTurns } from '../../src/features/sessions/domain/loungeIllustrationPacing.helpers';
import {
  composeLoungeDialoguePrompt,
  DELETED_USER_MESSAGE_PLACEHOLDER,
} from '../../src/features/sessions/domain/loungePrompt.composer';
import {
  LoungeSessionRepository,
  scrubEpisodicBufferForDeletedMessage,
} from '../../src/features/sessions/repositories/loungeSession.repository';
import {
  LoungeSessionUseCase,
  sliceRecentMessagesByCharBudget,
} from '../../src/features/sessions/usecases/loungeSession.usecase';
import { loungeLogger } from '../../src/utils/logger';
import { validateAndConvertUserAttachmentToWebp } from '../../src/utils/loungeImage.utils';
import {
  createInMemoryFirestore,
  createValidLoungeConsent,
} from '../helpers/inMemoryFirestore.helpers';
import { makeSolidImageBuffer } from '../helpers/loungeAttachmentFixtures.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-del-auth' }),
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

function setupDeleteHarness(overrides?: {
  attachmentStorage?: ILoungeAttachmentStoragePort;
  disclaimerVersion?: number;
  phase2EeaEnabled?: boolean;
}) {
  const { firestore } = createInMemoryFirestore();
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    GCP_PROJECT_ID: 'demo-rebecca-del',
    CORS_ALLOWED_ORIGINS: 'http://localhost:4300',
    LOUNGE_PUBLIC_ORIGIN: 'http://localhost:4300',
    FIREBASE_WEB_API_KEY: 'local-api-key',
    FIREBASE_WEB_APP_ID: '1:123:web:local',
    LOUNGE_TRIAL_HMAC_SECRET_V1: 'local-hmac-secret',
    LOUNGE_DISCLAIMER_VERSION: String(overrides?.disclaimerVersion ?? 1),
  };
  const config = loadLoungeRuntimeConfig(env);
  const attachmentStorage =
    overrides?.attachmentStorage ?? new InMemoryLoungeAttachmentStorageAdapter();
  const deps = createProductionLoungeDependencies(env, {
    config,
    firestore,
    attachmentStorage,
    stripeGateway: new LocalTestStripeGatewayAdapter(),
    authVerifier: {
      verifyBearerToken: async (token: string) => {
        if (token === 'token_b') {
          return {
            uid: 'uid_user_b',
            xUserId: 'x_user_b',
            xHandle: 'user_b',
            displayName: 'User B',
            avatarUrl: 'https://example.com/b.png',
          };
        }
        return {
          uid: 'uid_user_a',
          xUserId: 'x_user_a',
          xHandle: 'user_a',
          displayName: 'User A',
          avatarUrl: 'https://example.com/a.png',
        };
      },
    },
  });
  const cols = getCollections(firestore);
  const app = createLoungeApp(deps);
  return { app, deps, firestore, cols, attachmentStorage };
}

async function signUpUser(
  app: ReturnType<typeof createLoungeApp>,
  idToken: string,
  version = 1,
) {
  const res = await request(app)
    .post('/api/v1/lounge/auth/signup')
    .send({
      idToken,
      language: 'en',
      timezone: 'UTC',
      disclaimerConsent: createValidLoungeConsent(version),
    });
  expect(res.status).toBe(201);
}

describe('Private Lounge Message Deletion, Cache Invalidation & Prompt Continuity (#620)', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('DELETE /api/v1/lounge/session/messages/:messageId', () => {
    it('deletes message with attachment, scrubs RAG/episodicBuffer, returns tombstone, stays idempotent, and keeps turns unrefunded', async () => {
      const { app, cols, attachmentStorage } = setupDeleteHarness();
      await signUpUser(app, 'token_a');

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .field('content', 'Secret phone 090-0000-0000')
        .attach('image', makeSolidImageBuffer(64, 64, 'png'), {
          filename: 'photo.png',
          contentType: 'image/png',
        });
      expect(sendRes.status).toBe(201);

      const userMsgId = sendRes.body.userMessage.id as string;
      const assistantMsgId = sendRes.body.assistantMessage.id as string;
      const attachmentId = sendRes.body.userMessage.attachmentId as string;
      const turnsAfterSend = sendRes.body.remainingChatTurns as number;
      const gcsPath = `lounge-attachments/uid_user_a/${attachmentId}.webp`;

      expect(await attachmentStorage.readWebpObject(gcsPath)).not.toBeNull();
      expect((await cols.loungeAttachments.doc(attachmentId).get()).exists).toBe(true);

      // Verify post-send RAG & episodicBuffer carry sourceMessageId
      const ragSnapBefore = await cols.loungeRagMemories
        .where('uid', '==', 'uid_user_a')
        .where('sourceMessageId', '==', userMsgId)
        .get();
      expect(ragSnapBefore.docs.length).toBeGreaterThanOrEqual(1);

      // Deleting from an EEA Geo-IP header MUST succeed (no Phase 1 Geo-IP block on deletion).
      const delRes = await request(app)
        .delete(`/api/v1/lounge/session/messages/${userMsgId}`)
        .set('Authorization', 'Bearer token_a')
        .set('x-client-country', 'DE');
      expect(delRes.status).toBe(200);
      expect(delRes.body.id).toBe(userMsgId);
      expect(delRes.body.role).toBe('USER');
      expect(delRes.body.content).toBe('');
      expect(delRes.body.emotion).toBe('NEUTRAL');
      expect(typeof delRes.body.deletedAt).toBe('string');
      expect('attachmentId' in delRes.body).toBe(false);
      expect('attachmentMimeType' in delRes.body).toBe(false);
      expect('attachmentSummary' in delRes.body).toBe(false);

      // Raw Firestore doc must omit attachment fields completely.
      const rawDoc = (await cols.loungeMessages.doc(userMsgId).get()).data()!;
      expect(rawDoc.content).toBe('');
      expect(rawDoc.deletedAt).toBe(delRes.body.deletedAt);
      expect(rawDoc.attachmentId).toBeUndefined();
      expect(rawDoc.attachmentMimeType).toBeUndefined();
      expect(rawDoc.attachmentSummary).toBeUndefined();

      // Attachment blob + Firestore metadata + RAG docs + episodic user entry are wiped.
      expect(await attachmentStorage.readWebpObject(gcsPath)).toBeNull();
      expect((await cols.loungeAttachments.doc(attachmentId).get()).exists).toBe(false);
      const ragSnapAfter = await cols.loungeRagMemories
        .where('uid', '==', 'uid_user_a')
        .where('sourceMessageId', '==', userMsgId)
        .get();
      expect(ragSnapAfter.docs).toHaveLength(0);

      const userAfter = (await cols.loungeUsers.doc('uid_user_a').get()).data()!;
      expect(
        (userAfter.episodicBuffer ?? []).some((entry) => entry.role === 'user'),
      ).toBe(false);
      expect(
        (userAfter.episodicBuffer ?? []).every((entry) => entry.thought === undefined),
      ).toBe(true);

      // Turn quota is NOT refunded.
      const acctRes = await request(app)
        .get('/api/v1/lounge/account')
        .set('Authorization', 'Bearer token_a');
      expect(acctRes.body.subscription.remainingChatTurns).toBe(turnsAfterSend);

      // Assistant message remains intact.
      expect((await cols.loungeMessages.doc(assistantMsgId).get()).exists).toBe(true);

      // Idempotent second DELETE returns 200 with the same tombstone deletedAt.
      const secondDelRes = await request(app)
        .delete(`/api/v1/lounge/session/messages/${userMsgId}`)
        .set('Authorization', 'Bearer token_a');
      expect(secondDelRes.status).toBe(200);
      expect(secondDelRes.body.deletedAt).toBe(delRes.body.deletedAt);

      // Info log must NEVER contain deleted message text.
      const infoSpy = loungeLogger.info as jest.Mock;
      const loggedStrings = infoSpy.mock.calls.map((args) => JSON.stringify(args));
      expect(loggedStrings.some((s) => s.includes('090-0000-0000'))).toBe(false);
    });

    it('rejects malformed, missing, and non-owned message IDs with uniform 404 MESSAGE_NOT_FOUND', async () => {
      const { app } = setupDeleteHarness();
      await signUpUser(app, 'token_a');
      await signUpUser(app, 'token_b');

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .send({ content: 'Owned by A' });
      const msgIdA = sendRes.body.userMessage.id as string;

      for (const targetId of ['bad', 'missing_msg_001', msgIdA]) {
        const res = await request(app)
          .delete(`/api/v1/lounge/session/messages/${targetId}`)
          .set('Authorization', 'Bearer token_b');
        expect(res.status).toBe(404);
        expect(res.body.code).toBe(LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND);
      }
    });

    it('rejects deleting ASSISTANT message with 403 MESSAGE_DELETE_FORBIDDEN at WARN severity', async () => {
      const { app } = setupDeleteHarness();
      await signUpUser(app, 'token_a');

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .send({ content: 'Hello!' });
      const assistantMsgId = sendRes.body.assistantMessage.id as string;

      const res = await request(app)
        .delete(`/api/v1/lounge/session/messages/${assistantMsgId}`)
        .set('Authorization', 'Bearer token_a');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN);
      expect(loungeLogger.warn).toHaveBeenCalled();
      expect(loungeLogger.error).not.toHaveBeenCalled();
    });

    it.each([
      { status: 'SUSPENDED' as const, expectedCode: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED },
      { status: 'DELETING' as const, expectedCode: LOUNGE_ERROR_CODE_ACCOUNT_DELETING },
    ])(
      'rejects deletion for $status accounts with 403 $expectedCode',
      async ({ status, expectedCode }) => {
        const { app, cols } = setupDeleteHarness();
        await signUpUser(app, 'token_a');

        const sendRes = await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer token_a')
          .send({ content: 'Stored before hold' });
        const userMsgId = sendRes.body.userMessage.id as string;

        const userDoc = (await cols.loungeUsers.doc('uid_user_a').get()).data()!;
        await cols.loungeUsers.doc('uid_user_a').set({ ...userDoc, status });

        const res = await request(app)
          .delete(`/api/v1/lounge/session/messages/${userMsgId}`)
          .set('Authorization', 'Bearer token_a');
        expect(res.status).toBe(403);
        expect(res.body.code).toBe(expectedCode);
      },
    );

    it('allows deletion without disclaimerVersion re-consent bump', async () => {
      const { app, firestore, attachmentStorage } = setupDeleteHarness({ disclaimerVersion: 1 });
      await signUpUser(app, 'token_a', 1);

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .send({ content: 'Old consent message' });
      expect(sendRes.status).toBe(201);
      const userMsgId = sendRes.body.userMessage.id as string;

      // Mount a second app instance requiring disclaimerVersion 2 against the same Firestore DB.
      const envV2: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        GCP_PROJECT_ID: 'demo-rebecca-del',
        CORS_ALLOWED_ORIGINS: 'http://localhost:4300',
        LOUNGE_PUBLIC_ORIGIN: 'http://localhost:4300',
        FIREBASE_WEB_API_KEY: 'local-api-key',
        FIREBASE_WEB_APP_ID: '1:123:web:local',
        LOUNGE_TRIAL_HMAC_SECRET_V1: 'local-hmac-secret',
        LOUNGE_DISCLAIMER_VERSION: '2',
      };
      const depsV2 = createProductionLoungeDependencies(envV2, {
        config: loadLoungeRuntimeConfig(envV2),
        firestore,
        attachmentStorage,
        stripeGateway: new LocalTestStripeGatewayAdapter(),
        authVerifier: {
          verifyBearerToken: async () => ({
            uid: 'uid_user_a',
            xUserId: 'x_user_a',
            xHandle: 'user_a',
            displayName: 'User A',
            avatarUrl: 'https://example.com/a.png',
          }),
        },
      });
      const appV2 = createLoungeApp(depsV2);

      // Sending a new message is blocked by re-consent gate, while deleting succeeds.
      const blockedSend = await request(appV2)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .send({ content: 'Blocked send' });
      expect(blockedSend.status).toBe(403);

      const res = await request(appV2)
        .delete(`/api/v1/lounge/session/messages/${userMsgId}`)
        .set('Authorization', 'Bearer token_a');
      expect(res.status).toBe(200);
      expect(res.body.deletedAt).toBeDefined();
    });

    it('fails closed (5xx without Firestore mutation) when GCS attachment deletion fails', async () => {
      const baseStorage = new InMemoryLoungeAttachmentStorageAdapter();
      let failDelete = false;
      const flakyStorage: ILoungeAttachmentStoragePort = {
        saveWebpObject: (p, b) => baseStorage.saveWebpObject(p, b),
        readWebpObject: (p) => baseStorage.readWebpObject(p),
        deleteObject: async (p) => {
          if (failDelete) {
            throw new Error('GCS delete outage');
          }
          await baseStorage.deleteObject(p);
        },
      };
      const { app, cols } = setupDeleteHarness({ attachmentStorage: flakyStorage });
      await signUpUser(app, 'token_a');

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer token_a')
        .field('content', 'Keep me on GCS failure')
        .attach('image', makeSolidImageBuffer(64, 64, 'png'), {
          filename: 'keep.png',
          contentType: 'image/png',
        });
      const userMsgId = sendRes.body.userMessage.id as string;
      const attachmentId = sendRes.body.userMessage.attachmentId as string;

      failDelete = true;
      const failRes = await request(app)
        .delete(`/api/v1/lounge/session/messages/${userMsgId}`)
        .set('Authorization', 'Bearer token_a');
      expect(failRes.status).toBe(500);

      // Firestore message & attachment docs remain untouched for safe retry.
      const msgAfterFail = (await cols.loungeMessages.doc(userMsgId).get()).data()!;
      expect(msgAfterFail.content).toBe('Keep me on GCS failure');
      expect(msgAfterFail.deletedAt).toBeUndefined();
      expect((await cols.loungeAttachments.doc(attachmentId).get()).exists).toBe(true);
    });

    it('returns 409 TURN_IN_PROGRESS when a chat turn is concurrently in flight via public sendMessage', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      });
      await authRepo.createUserWithConsent({
        uid: 'uid_turn_lock',
        xUserId: 'x_turn_lock',
        xHandle: '@turnlock',
        displayName: 'Turn Lock User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 100,
      });

      let signalPipelineStarted!: () => void;
      const pipelineStarted = new Promise<void>((resolve) => {
        signalPipelineStarted = resolve;
      });
      let releasePipeline!: () => void;
      const pipelineGate = new Promise<void>((resolve) => {
        releasePipeline = resolve;
      });

      const useCase = new LoungeSessionUseCase(
        new LoungeSessionRepository(firestore, cols),
        authRepo,
        new LoungeAccountRepository(firestore, cols),
        new LoungeGalleryRepository(firestore, cols),
        { embedQuery: async () => [0.1, 0.2, 0.3] },
        { readPublicXMemorySnapshot: async () => null },
        {
          generateReply: async () => {
            signalPipelineStarted();
            await pipelineGate;
            return {
              thought: 'done',
              replyText: 'Completed reply',
              emotion: 'NEUTRAL',
              safetySignal: 'NONE',
              tokenUsage: { promptTokens: 5, candidatesTokens: 5, totalTokens: 10 },
              usedWebSearch: false,
            };
          },
        },
        { findCandidateImages: async () => [] },
        1,
        100,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

      const inFlightSend = useCase.sendMessage('uid_turn_lock', 'x_turn_lock', {
        content: 'In flight message',
      });
      await pipelineStarted;

      await expect(
        useCase.deleteMessage('uid_turn_lock', 'msg_valid_0001'),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: LOUNGE_ERROR_CODE_TURN_IN_PROGRESS,
      });

      releasePipeline();
      const sendResult = await inFlightSend;
      expect(sendResult.assistantMessage.content).toBe('Completed reply');
    });
  });

  describe('multi-instance attachment cache invalidation', () => {
    it('validates Firestore ownership/expiry BEFORE returning from process-local memoryCache', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      });
      await authRepo.createUserWithConsent({
        uid: 'uid_cache_1',
        xUserId: 'x_cache_1',
        xHandle: '@cache1',
        displayName: 'Cache User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 100,
      });

      const storage = new InMemoryLoungeAttachmentStorageAdapter();
      const repo = new FirestoreLoungeAttachmentRepository(firestore);
      const memoryCache = new LoungeAttachmentMemoryCache();
      const useCase = new LoungeAttachmentUseCase(
        repo,
        storage,
        authRepo,
        memoryCache,
        { phase2EeaEnabled: false, allowDefaultGeoFallback: true },
      );

      const processed = validateAndConvertUserAttachmentToWebp(makeSolidImageBuffer(32, 32, 'png'));
      await useCase.storeProcessedAttachment({
        uid: 'uid_cache_1',
        sessionId: 'uid_cache_1',
        messageId: 'msg_cache_001',
        attachmentId: 'att_cache_001',
        processed,
        nowIso: new Date().toISOString(),
      });

      // Confirm warm cache hit succeeds while Firestore record exists.
      expect((await useCase.getAttachmentImage('uid_cache_1', 'att_cache_001')).mimeType).toBe(
        'image/webp',
      );

      // Simulate another Cloud Run instance deleting Firestore doc without clearing local cache.
      await cols.loungeAttachments.doc('att_cache_001').delete();

      await expect(
        useCase.getAttachmentImage('uid_cache_1', 'att_cache_001'),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: LOUNGE_ERROR_CODE_ATTACHMENT_NOT_FOUND,
      });
      expect(memoryCache.get('uid_cache_1', 'att_cache_001')).toBeNull();
    });
  });

  describe('legacy RAG/episodic fallback, post-send race guard, Dreaming non-resurrection & wipe', () => {
    it('scrubs legacy episodicBuffer entries without sourceMessageId and preserves non-matching entries', () => {
      const ts = '2026-12-27T01:00:00.000Z';
      const tsPlus1 = '2026-12-27T01:00:00.001Z';
      const result = scrubEpisodicBufferForDeletedMessage(
        [
          { role: 'user', content: 'Old secret [Attachment: ID]', timestamp: tsPlus1 },
          { role: 'model', content: 'Got it!', thought: 'Saw secret ID', timestamp: tsPlus1 },
          { role: 'user', content: 'Keep this message', timestamp: '2026-12-27T02:00:00.000Z' },
        ],
        {
          messageId: 'msg_legacy_001',
          userCreatedAt: ts,
          userContent: 'Old secret',
          attachmentSummary: 'ID',
        },
      );
      expect(result.changed).toBe(true);
      expect(result.entries).toEqual([
        { role: 'model', content: 'Got it!', timestamp: tsPlus1 },
        { role: 'user', content: 'Keep this message', timestamp: '2026-12-27T02:00:00.000Z' },
      ]);
    });

    it('skips indexPrivateTurnMemory when the source message was already deleted', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      });
      await authRepo.createUserWithConsent({
        uid: 'uid_race_1',
        xUserId: 'x_race_1',
        xHandle: '@race1',
        displayName: 'Race User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 100,
      });

      const sessionRepo = new LoungeSessionRepository(firestore, cols);
      await cols.loungeMessages.doc('msg_deleted_fast').set({
        id: 'msg_deleted_fast',
        sessionId: 'uid_race_1',
        uid: 'uid_race_1',
        role: 'USER',
        content: '',
        emotion: 'NEUTRAL',
        deletedAt: '2026-12-27T01:00:00.000Z',
        createdAt: '2026-12-27T00:59:59.000Z',
      });

      await sessionRepo.indexPrivateTurnMemory({
        uid: 'uid_race_1',
        sessionId: 'uid_race_1',
        sourceMessageId: 'msg_deleted_fast',
        category: 'EPISODE',
        summary: 'User: secret\nAssistant: reply',
        embedding: [0.1, 0.2, 0.3],
        episodicEntries: [{ role: 'user', content: 'secret', timestamp: '2026-12-27T01:00:00.000Z' }],
      });

      expect((await cols.loungeRagMemories.where('uid', '==', 'uid_race_1').get()).docs).toHaveLength(0);
      expect((await cols.loungeUsers.doc('uid_race_1').get()).data()?.episodicBuffer ?? []).toEqual([]);
    });

    it('matches and deletes legacy lounge_rag_memories lacking sourceMessageId and wipes tombstones on account withdrawal', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const keyring = loadTrialHmacKeyring({ NODE_ENV: 'test' }, true);
      const authRepo = new LoungeAuthRepository(firestore, cols, keyring, {
        revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
        deleteUser: jest.fn().mockResolvedValue(undefined),
      });
      await authRepo.createUserWithConsent({
        uid: 'uid_leg_1',
        xUserId: 'x_leg_1',
        xHandle: '@leg1',
        displayName: 'Legacy User',
        avatarUrl: 'assets/gemitec_icon.svg',
        disclaimerConsent: createValidLoungeConsent(1),
        onboardingCompleted: true,
        globalDailySignupCap: 100,
      });

      const sessionRepo = new LoungeSessionRepository(firestore, cols);
      const msgTs = '2026-12-27T03:00:00.000Z';
      await cols.loungeMessages.doc('msg_leg_001').set({
        id: 'msg_leg_001',
        sessionId: 'uid_leg_1',
        uid: 'uid_leg_1',
        role: 'USER',
        content: 'legacy text',
        emotion: 'NEUTRAL',
        createdAt: msgTs,
      });
      await cols.loungeRagMemories.doc('rag_leg_001').set({
        id: 'rag_leg_001',
        uid: 'uid_leg_1',
        sessionId: 'uid_leg_1',
        category: 'EPISODE',
        summary: 'User: legacy text\nAssistant: reply',
        embedding: [0.1, 0.2, 0.3],
        createdAt: msgTs,
        updatedAt: msgTs,
      });

      const preRead = await sessionRepo.getMessageForDelete('uid_leg_1', 'msg_leg_001');
      expect(preRead?.ragMemoryIds).toEqual(['rag_leg_001']);
      await sessionRepo.commitMessageDeletion({
        uid: 'uid_leg_1',
        messageId: 'msg_leg_001',
        nowIso: '2026-12-27T03:01:00.000Z',
        ragMemoryIds: preRead!.ragMemoryIds,
      });
      expect((await cols.loungeRagMemories.doc('rag_leg_001').get()).exists).toBe(false);
      expect((await cols.loungeMessages.doc('msg_leg_001').get()).data()?.deletedAt).toBe(
        '2026-12-27T03:01:00.000Z',
      );

      // Account withdrawal wipes tombstones too.
      await sessionRepo.deleteAllUserSessionData('uid_leg_1');
      expect((await cols.loungeMessages.where('uid', '==', 'uid_leg_1').get()).docs).toHaveLength(0);
    });

    it('prevents Nightly Dreaming from resurrecting a concurrently deleted episodicBuffer entry', async () => {
      const { firestore } = createInMemoryFirestore();
      const cols = getCollections(firestore);
      const ts = '2026-11-24T01:00:00.000Z';
      const deletedEntry = {
        role: 'user' as const,
        content: 'Deleted mid-dream',
        sourceMessageId: 'msg_gone',
        timestamp: ts,
      };
      const keptEntry = {
        role: 'model' as const,
        content: 'Kept reply',
        thought: 'Secret thought',
        timestamp: ts,
      };
      await cols.loungeUsers.doc('uid_dream_1').set({
        uid: 'uid_dream_1',
        xUserId: 'x_d1',
        xHandle: '@d1',
        displayName: 'Dream User',
        avatarUrl: 'assets/gemitec_icon.svg',
        status: 'ACTIVE',
        language: 'en',
        timezone: 'UTC',
        onboardingCompleted: true,
        coreProfile: { attributes: [] },
        episodicBuffer: [deletedEntry, keptEntry],
        lastDreamedAt: '2026-11-20T00:00:00.000Z',
        disclaimerConsent: createValidLoungeConsent(1),
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-24T02:00:00.000Z',
        lastLoginAt: '2026-11-24T01:00:00.000Z',
      });

      const store = new FirestoreLoungeDreamingStore(firestore, cols, 5, 2);
      await store.listConsolidationCandidates();

      // Simulate concurrent message deletion removing deletedEntry and stripping thought from keptEntry.
      const userNow = (await cols.loungeUsers.doc('uid_dream_1').get()).data()!;
      await cols.loungeUsers.doc('uid_dream_1').set({
        ...userNow,
        episodicBuffer: [{ role: 'model', content: 'Kept reply', timestamp: ts }],
      });

      await store.updateCoreProfile(
        'uid_dream_1',
        { attributes: ['New'], preferences: [], concerns: [], important_memories: [] },
        [deletedEntry, keptEntry],
        '2026-11-24T03:00:00.000Z',
      );

      const finalUser = (await cols.loungeUsers.doc('uid_dream_1').get()).data()!;
      expect(finalUser.episodicBuffer).toEqual([
        { role: 'model', content: 'Kept reply', timestamp: ts },
      ]);
    });
  });

  describe('LLM prompt continuity & Gemini role normalization', () => {
    it('replaces deleted USER turns with neutral placeholder in Phase 1 and Phase 2 and excludes following ASSISTANT thought', async () => {
      const deletedMessages: LoungeMessageDoc[] = [
        {
          id: 'm1',
          sessionId: 's1',
          uid: 'u1',
          role: 'USER',
          content: '',
          emotion: 'NEUTRAL',
          deletedAt: '2026-12-27T01:00:00.000Z',
          createdAt: '2026-12-27T00:59:00.000Z',
        },
        {
          id: 'm2',
          sessionId: 's1',
          uid: 'u1',
          role: 'ASSISTANT',
          content: 'Okay, noted.',
          thought: 'LEAKED_USER_SECRET_IN_THOUGHT',
          emotion: 'NEUTRAL',
          createdAt: '2026-12-27T00:59:01.000Z',
        },
      ];

      // Phase 1
      expect(buildToolDispatchTurns(deletedMessages, 6)).toEqual([
        { role: 'user', text: DELETED_USER_MESSAGE_PLACEHOLDER },
        { role: 'assistant', text: 'Okay, noted.' },
      ]);

      // Phase 2
      const session: LoungeSession = {
        id: 's1',
        uid: 'u1',
        title: 'Private Lounge',
        messageCount: 2,
        currentEmotion: 'NEUTRAL',
        publicXMemorySyncedAt: '2026-12-27T00:00:00.000Z',
        lastMessagePreview: '',
        createdAt: '2026-12-27T00:00:00.000Z',
        updatedAt: '2026-12-27T00:00:00.000Z',
      };
      const composed = await composeLoungeDialoguePrompt({
        input: {
          uid: 'u1',
          session,
          userPrompt: 'Next topic',
          queryEmbedding: [0.1, 0.2],
          privateMemory: {
            coreProfile: {},
            recentRawMessages: deletedMessages,
            vectorMemories: [],
          },
          publicXMemory: null,
          responseLanguage: 'en',
          userTimezone: 'UTC',
          allowWebSearch: false,
        },
        activePersonaId: 'rebecca',
        embedQuery: async () => [0.1, 0.2],
      });

      expect(composed.initialTurns[0]?.role).toBe('user');
      expect(composed.initialTurns[0]?.text).toContain(DELETED_USER_MESSAGE_PLACEHOLDER);
      expect(composed.initialTurns[1]?.role).toBe('assistant');
      expect(composed.initialTurns[1]?.text).not.toContain('LEAKED_USER_SECRET_IN_THOUGHT');
    });

    it('drops leading model turns and merges consecutive identical roles in normalizeGeminiContents and sliceRecentMessagesByCharBudget', () => {
      const normalized = normalizeGeminiContents([
        { role: 'model', parts: [{ text: 'orphan model' }] },
        { role: 'user', parts: [{ text: 'u1' }] },
        { role: 'user', parts: [{ text: 'u2' }] },
        { role: 'model', parts: [{ text: 'm1' }] },
        { role: 'model', parts: [{ text: 'm2' }] },
        { role: 'user', parts: [{ text: 'u3' }] },
      ]);

      expect(normalized).toEqual([
        { role: 'user', parts: [{ text: 'u1' }, { text: 'u2' }] },
        { role: 'model', parts: [{ text: 'm1' }, { text: 'm2' }] },
        { role: 'user', parts: [{ text: 'u3' }] },
      ]);

      const sliced = sliceRecentMessagesByCharBudget(
        [
          { role: 'USER', content: 'dropped user' },
          { role: 'ASSISTANT', content: 'leading model dropped' },
          { role: 'USER', content: 'kept user' },
          { role: 'ASSISTANT', content: 'kept model' },
        ],
        50,
      );
      expect(sliced.map((m) => m.content)).toEqual(['kept user', 'kept model']);

      const onlyModel = sliceRecentMessagesByCharBudget(
        [{ role: 'ASSISTANT', content: 'only model' }],
        50,
      );
      expect(onlyModel).toEqual([]);
    });
  });
});
