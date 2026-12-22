import request from 'supertest';
import { createLoungeApp } from '../../src/app';
import { sliceRecentMessagesByCharBudget } from '../../src/features/sessions/usecases/loungeSession.usecase';
import { MAX_LOUNGE_MESSAGE_LENGTH } from '../../src/features/sessions/validators/loungeSession.validator';
import { loungeLogger } from '../../src/utils/logger';
import { createValidLoungeConsent } from '../helpers/inMemoryFirestore.helpers';
import { buildFakeLoungeAppDeps } from '../helpers/loungeAppHarness.helpers';

jest.mock('firebase-admin/app', () => ({
  initializeApp: jest.fn().mockReturnValue({ name: 'lounge-bff-auth' }),
  getApps: jest.fn().mockReturnValue([]),
  getApp: jest.fn().mockReturnValue({ name: '[DEFAULT]' }),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn().mockReturnValue({
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    deleteUser: jest.fn(),
    tenantManager: jest.fn().mockReturnValue({
      authForTenant: jest.fn().mockReturnValue({
        verifyIdToken: jest.fn(),
        revokeRefreshTokens: jest.fn(),
        deleteUser: jest.fn(),
      }),
    }),
  }),
}));

const createValidConsent = createValidLoungeConsent;
const buildFakeDeps = buildFakeLoungeAppDeps;

describe('Private Lounge Session Routes & 2-Layer Cognitive Memory', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves singleton user session, updates preferences, injects 2-layer cognitive memory, and preserves quota on partial failure', async () => {
    const {
      deps,
      getLastLimit,
      getLastPipelineInput,
      getDownstreamCallCounts,
      getSubscription,
    } = buildFakeDeps({
      matchedImage: {
        assetId: 'bot_img_8649',
        imageUrl: 'assets/bot_8649.webp',
        caption: 'Evening cafe portrait',
      },
    });
    const app = createLoungeApp(deps);

    const accountRes = await request(app)
      .get('/api/v1/lounge/account')
      .set('Authorization', 'Bearer valid-token');
    expect(accountRes.status).toBe(200);
    expect(accountRes.body.unlockedGalleryCount).toBe(0);
    expect(accountRes.body.totalGalleryCount).toBe(1);

    const updatedPrefRes = await request(app)
      .patch('/api/v1/lounge/account/preferences')
      .set('Authorization', 'Bearer valid-token')
      .send({ language: 'zh-HK', timezone: 'Asia/Hong_Kong', completeOnboarding: true });
    expect(updatedPrefRes.status).toBe(200);
    expect(updatedPrefRes.body.language).toBe('zh-HK');
    expect(updatedPrefRes.body.timezone).toBe('Asia/Hong_Kong');
    expect(updatedPrefRes.body.onboardingCompleted).toBe(true);
    expect(
      (
        await request(app)
          .patch('/api/v1/lounge/account/preferences')
          .set('Authorization', 'Bearer valid-token')
          .send({ completeOnboarding: 'yes' })
      ).status,
    ).toBe(400);

    // Re-consent gate enforces latest integer disclaimerVersion strictly on POST /session/messages
    // with zero-cache headers and structured 403 recovery metadata, while keeping session read,
    // account, consent, logout, and withdrawal endpoints unblocked.
    const outdatedFake = buildFakeDeps({
      requiredDisclaimerVersion: 2,
      matchedImage: {
        assetId: 'bot_img_8649',
        imageUrl: 'assets/bot_8649.webp',
        caption: 'Evening cafe portrait',
      },
    });
    const outdatedApp = createLoungeApp(outdatedFake.deps);
    const outdatedConfigRes = await request(outdatedApp).get('/api/v1/lounge/config');
    expect(outdatedConfigRes.status).toBe(200);
    expect(outdatedConfigRes.headers['cache-control']).toBe('no-store');
    expect(outdatedConfigRes.body.disclaimerVersion).toBe(2);

    // Even early express.json() 400 parse rejections receive Cache-Control: no-store
    const malformedEarlyRes = await request(outdatedApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .set('Content-Type', 'application/json')
      .send('{"brokenJson":');
    expect(malformedEarlyRes.status).toBe(400);
    expect(malformedEarlyRes.headers['cache-control']).toBe('no-store');

    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);
    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);
    expect(
      (
        await request(outdatedApp)
          .get('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(200);

    const initialTurnsBeforeBlock = outdatedFake.getSubscription()?.remainingChatTurns;
    const blockedChatRes = await request(outdatedApp)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: '話したい' });
    expect(blockedChatRes.status).toBe(403);
    expect(blockedChatRes.headers['cache-control']).toBe('no-store');
    expect(blockedChatRes.body).toEqual({
      error: 'Updated disclaimer consent is required before continuing conversation',
      code: 'DISCLAIMER_RECONSENT_REQUIRED',
      requiredDisclaimerVersion: 2,
      acceptedDisclaimerVersion: 1,
    });
    expect(outdatedFake.getSubscription()?.remainingChatTurns).toBe(initialTurnsBeforeBlock);
    expect(outdatedFake.getDownstreamCallCounts()).toEqual({
      subscriptionLookupCount: 1, // only GET /account earlier invoked getSubscriptionByUid; sendMessage stopped before reserveTurnForSession
      embedCallCount: 0,
      pipelineCallCount: 0,
      decrementCallCount: 0,
      compensateCallCount: 0,
      publicXReadCount: 0,
    });

    expect(
      (
        await request(outdatedApp)
          .post('/api/v1/lounge/account/consent')
          .set('Authorization', 'Bearer valid-token')
          .send({ disclaimerConsent: createValidConsent(1) })
      ).status,
    ).toBe(400);
    const reconsentRes = await request(outdatedApp)
      .post('/api/v1/lounge/account/consent')
      .set('Authorization', 'Bearer valid-token')
      .send({ disclaimerConsent: createValidConsent(2) });
    expect(reconsentRes.status).toBe(200);
    expect(reconsentRes.body.disclaimerConsent.disclaimerVersion).toBe(2);
    expect(
      (
        await request(outdatedApp)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: '同意後の会話テスト' })
      ).status,
    ).toBe(201);

    // Outdated users can always log out or permanently delete their account even before re-consenting
    const outdatedWithdrawApp = createLoungeApp(
      buildFakeDeps({
        requiredDisclaimerVersion: 2,
      }).deps,
    );
    expect(
      (
        await request(outdatedWithdrawApp)
          .post('/api/v1/lounge/auth/logout')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(204);
    expect(
      (
        await request(outdatedWithdrawApp)
          .delete('/api/v1/lounge/account')
          .set('Authorization', 'Bearer valid-token')
          .send({
            confirmedIrreversibleDeletion: true,
            confirmedNoRefundForRemainingTurns: true,
          })
      ).status,
    ).toBe(204);

    // Singleton session retrieval & pagination clamping
    const sessionRes = await request(app)
      .get('/api/v1/lounge/session')
      .set('Authorization', 'Bearer valid-token');
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.id).toBe('uid_test_001');
    expect(getDownstreamCallCounts().publicXReadCount).toBe(0);

    const msgsRes = await request(app)
      .get('/api/v1/lounge/session/messages?limit=999&page=1')
      .set('Authorization', 'Bearer valid-token');
    expect(msgsRes.status).toBe(200);
    expect(getLastLimit()).toBe(100);
    expect(msgsRes.body.data.length).toBe(1);
    expect(msgsRes.body.meta).toEqual({
      totalItems: 1,
      totalPages: 1,
      currentPage: 1,
      limit: 100,
      nextCursor: null,
      hasMore: false,
    });
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/session/messages?page=0')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);

    expect(MAX_LOUNGE_MESSAGE_LENGTH).toBe(1500);
    // Prompt boundaries: empty, non-string, MAX_LOUNGE_MESSAGE_LENGTH exact pass vs +1 reject
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: '   ' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 42 })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .send({ content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH + 1) })
      ).status,
    ).toBe(400);

    // Valid send injects locale + timezone + BOTH independent Private Lounge & Read-Only Public X layers
    const sendRes = await request(app)
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH) });
    expect(sendRes.status).toBe(201);
    expect(sendRes.body.remainingChatTurns).toBe(23);
    expect(sendRes.body.assistantMessage.emotion).toBe('SURPRISED');
    expect(sendRes.body.assistantMessage.imageAssetId).toBe('bot_img_8649');
    expect(sendRes.body.unlockedGalleryItem?.assetId).toBe('bot_img_8649');
    expect(sendRes.body.assistantMessage.tokenUsage.totalTokens).toBe(258);
    expect(sendRes.body.session.publicXMemorySyncedAt).toBe('2026-11-22T12:00:00.000Z');
    expect(getDownstreamCallCounts().publicXReadCount).toBe(1);

    const pipelineInput = getLastPipelineInput();
    expect(pipelineInput?.responseLanguage).toBe('zh-HK');
    expect(pipelineInput?.userTimezone).toBe('Asia/Hong_Kong');
    expect(pipelineInput?.privateMemory.coreProfile).toEqual({
      interests: ['Midnight Coffee', 'Retro Games'],
    });
    expect(pipelineInput?.privateMemory.vectorMemories[0]?.summary).toContain('hand-drip dark roast');
    expect(pipelineInput?.publicXMemory?.userVectorMemories[0]).toContain(
      'Discussed neon synth playlists on X',
    );
    expect(pipelineInput?.publicXMemory?.userRecentTurns[0]?.content).toContain('おはようレベッカ！');
    expect(pipelineInput?.publicXMemory?.personaLayer1ExtendedPrompt).toContain(
      'Speaks warmly to longtime supporters',
    );
    expect(pipelineInput?.publicXMemory?.personaLayer2TimelineSummary).toContain(
      'late-night arcade runs on X',
    );
    expect(pipelineInput?.publicXMemory?.personaLayer3RecentPosts[0]).toContain(
      '今夜のゲームセンター最高だった！',
    );

    const galleryAfterSend = await request(app)
      .get('/api/v1/lounge/gallery?page=1&limit=12')
      .set('Authorization', 'Bearer valid-token');
    expect(galleryAfterSend.status).toBe(200);
    expect(galleryAfterSend.body.data.length).toBe(1);
    expect(galleryAfterSend.body.meta).toEqual({
      totalItems: 1,
      totalPages: 1,
      currentPage: 1,
      limit: 12,
      nextCursor: null,
      hasMore: false,
    });
    expect(galleryAfterSend.body.summary).toEqual({
      unlockedCount: 1,
      totalCount: 1,
    });
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery?page=-1')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/gallery?limit=0')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/api/v1/lounge/session/messages?limit=abc')
          .set('Authorization', 'Bearer valid-token')
      ).status,
    ).toBe(400);

    // Partial failures during image search or appendMessagePair MUST NOT burn quota
    const imageFailDeps = buildFakeDeps({ failImageSearch: true });
    await expect(
      request(createLoungeApp(imageFailDeps.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'hello' }),
    ).resolves.toMatchObject({ status: 500 });
    expect(imageFailDeps.getSubscription()?.remainingChatTurns).toBe(24);

    // Transient LoungeUpstreamUnavailableError during find_illustration isolates cleanly and preserves reply
    const upstreamFailDeps = buildFakeDeps({ failImageSearchUpstream: true });
    const upstreamRes = await request(createLoungeApp(upstreamFailDeps.deps))
      .post('/api/v1/lounge/session/messages')
      .set('Authorization', 'Bearer valid-token')
      .send({ content: 'coffee illustration please' });
    expect(upstreamRes.status).toBe(201);
    expect(upstreamRes.body.assistantMessage.content).toBe(
      'えっ、ほんと！？それすごく嬉しいじゃん！',
    );
    expect(upstreamRes.body.assistantMessage.imageAssetId).toBeUndefined();
    expect(upstreamFailDeps.getSubscription()?.remainingChatTurns).toBe(23);

    // sliceRecentMessagesByCharBudget accounts for assistant imageCaption length
    const sliced = sliceRecentMessagesByCharBudget(
      [
        { content: 'older', imageCaption: 'x'.repeat(30) },
        { content: 'newer', imageCaption: 'y'.repeat(20) },
      ],
      40,
    );
    expect(sliced).toEqual([{ content: 'newer', imageCaption: 'y'.repeat(20) }]);

    const appendFailDeps = buildFakeDeps({ failAppendMessage: true });
    await expect(
      request(createLoungeApp(appendFailDeps.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'hello' }),
    ).resolves.toMatchObject({ status: 500 });
    expect(appendFailDeps.getSubscription()?.remainingChatTurns).toBe(24);
    expect(getSubscription()?.remainingChatTurns).toBe(23);
  });
});
