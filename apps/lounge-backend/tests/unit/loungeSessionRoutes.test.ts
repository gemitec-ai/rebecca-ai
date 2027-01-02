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

describe('Private Lounge Session Routes & 2-Layer Cognitive Memory', () => {
  beforeEach(() => {
    jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(loungeLogger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('account summary and preferences', () => {
    it('returns account summary with gallery unlock counts', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app)
        .get('/api/v1/lounge/account')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.unlockedGalleryCount).toBe(0);
      expect(res.body.totalGalleryCount).toBe(1);
    });

    it('updates language, timezone, and onboarding completion and rejects non-boolean flags', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const okRes = await request(app)
        .patch('/api/v1/lounge/account/preferences')
        .set('Authorization', 'Bearer valid-token')
        .send({ language: 'zh-HK', timezone: 'Asia/Hong_Kong', completeOnboarding: true });
      expect(okRes.status).toBe(200);
      expect(okRes.body.language).toBe('zh-HK');
      expect(okRes.body.timezone).toBe('Asia/Hong_Kong');
      expect(okRes.body.onboardingCompleted).toBe(true);

      const badRes = await request(app)
        .patch('/api/v1/lounge/account/preferences')
        .set('Authorization', 'Bearer valid-token')
        .send({ completeOnboarding: 'yes' });
      expect(badRes.status).toBe(400);
    });
  });

  describe('disclaimer re-consent gate', () => {
    it('exposes required disclaimerVersion with Cache-Control: no-store even on malformed JSON', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ requiredDisclaimerVersion: 2 }).deps);

      const configRes = await request(app).get('/api/v1/lounge/config');
      expect(configRes.status).toBe(200);
      expect(configRes.headers['cache-control']).toBe('no-store');
      expect(configRes.body.disclaimerVersion).toBe(2);

      const malformedRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .set('Content-Type', 'application/json')
        .send('{"brokenJson":');
      expect(malformedRes.status).toBe(400);
      expect(malformedRes.headers['cache-control']).toBe('no-store');
    });

    it('blocks chat sends without burning quota or invoking AI while keeping read routes open', async () => {
      const fake = buildFakeLoungeAppDeps({ requiredDisclaimerVersion: 2 });
      const app = createLoungeApp(fake.deps);
      const turnsBefore = fake.getSubscription()?.remainingChatTurns;

      expect(
        (await request(app).get('/api/v1/lounge/account').set('Authorization', 'Bearer valid-token'))
          .status,
      ).toBe(200);
      expect(
        (await request(app).get('/api/v1/lounge/session').set('Authorization', 'Bearer valid-token'))
          .status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/lounge/session/messages')
            .set('Authorization', 'Bearer valid-token')
        ).status,
      ).toBe(200);

      const blockedRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: '話したい' });

      expect(blockedRes.status).toBe(403);
      expect(blockedRes.headers['cache-control']).toBe('no-store');
      expect(blockedRes.body).toEqual({
        error: 'Updated disclaimer consent is required before continuing conversation',
        code: 'DISCLAIMER_RECONSENT_REQUIRED',
        requiredDisclaimerVersion: 2,
        acceptedDisclaimerVersion: 1,
      });
      expect(fake.getSubscription()?.remainingChatTurns).toBe(turnsBefore);
      expect(fake.getDownstreamCallCounts()).toEqual({
        subscriptionLookupCount: 1,
        embedCallCount: 0,
        pipelineCallCount: 0,
        decrementCallCount: 0,
        compensateCallCount: 0,
        publicXReadCount: 0,
        galleryCountQueryCount: 0,
      });
    });

    it('rejects outdated consent version and unlocks chat after re-consenting to latest version', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ requiredDisclaimerVersion: 2 }).deps);

      const staleRes = await request(app)
        .post('/api/v1/lounge/account/consent')
        .set('Authorization', 'Bearer valid-token')
        .send({ disclaimerConsent: createValidLoungeConsent(1) });
      expect(staleRes.status).toBe(400);

      const reconsentRes = await request(app)
        .post('/api/v1/lounge/account/consent')
        .set('Authorization', 'Bearer valid-token')
        .send({ disclaimerConsent: createValidLoungeConsent(2) });
      expect(reconsentRes.status).toBe(200);
      expect(reconsentRes.body.disclaimerConsent.disclaimerVersion).toBe(2);

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: '同意後の会話テスト' });
      expect(sendRes.status).toBe(201);
    });

    it('keeps logout and account withdrawal accessible before re-consenting', async () => {
      const app = createLoungeApp(buildFakeLoungeAppDeps({ requiredDisclaimerVersion: 2 }).deps);

      expect(
        (
          await request(app)
            .post('/api/v1/lounge/auth/logout')
            .set('Authorization', 'Bearer valid-token')
        ).status,
      ).toBe(204);
      expect(
        (
          await request(app)
            .delete('/api/v1/lounge/account')
            .set('Authorization', 'Bearer valid-token')
            .send({
              confirmedIrreversibleDeletion: true,
              confirmedNoRefundForRemainingTurns: true,
            })
        ).status,
      ).toBe(204);
    });
  });

  describe('singleton session reads and pagination', () => {
    it('returns singleton session without triggering Public X memory reads', async () => {
      const fake = buildFakeLoungeAppDeps();
      const app = createLoungeApp(fake.deps);

      const res = await request(app)
        .get('/api/v1/lounge/session')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('uid_test_001');
      expect(fake.getDownstreamCallCounts().publicXReadCount).toBe(0);
    });

    it('clamps oversized message list limits to 100 and returns pagination envelope', async () => {
      const fake = buildFakeLoungeAppDeps();
      const app = createLoungeApp(fake.deps);

      const res = await request(app)
        .get('/api/v1/lounge/session/messages?limit=999&page=1')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(fake.getLastLimit()).toBe(100);
      expect(res.body.meta).toEqual({
        totalItems: 1,
        totalPages: 1,
        currentPage: 1,
        limit: 100,
        nextCursor: null,
        hasMore: false,
      });
    });

    it.each([
      '/api/v1/lounge/session/messages?page=0',
      '/api/v1/lounge/session/messages?limit=abc',
      '/api/v1/lounge/gallery?page=-1',
      '/api/v1/lounge/gallery?limit=0',
    ])('rejects invalid pagination query %s with 400', async (url) => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app).get(url).set('Authorization', 'Bearer valid-token');
      expect(res.status).toBe(400);
    });
  });

  describe('message validation, 2-layer memory injection, and fault isolation', () => {
    it.each([
      { label: 'whitespace-only content', content: '   ' },
      { label: 'non-string content', content: 42 },
      { label: 'content exceeding MAX_LOUNGE_MESSAGE_LENGTH by 1', content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH + 1) },
    ])('rejects $label with 400', async ({ content }) => {
      const app = createLoungeApp(buildFakeLoungeAppDeps().deps);

      const res = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content });

      expect(res.status).toBe(400);
    });

    it('accepts exact MAX_LOUNGE_MESSAGE_LENGTH, injects both memory layers, and unlocks matched gallery item', async () => {
      const fake = buildFakeLoungeAppDeps({
        matchedImage: {
          assetId: 'bot_img_8649',
          imageUrl: 'assets/bot_8649.webp',
          caption: 'Evening cafe portrait',
        },
      });
      const app = createLoungeApp(fake.deps);

      await request(app)
        .patch('/api/v1/lounge/account/preferences')
        .set('Authorization', 'Bearer valid-token')
        .send({ language: 'zh-HK', timezone: 'Asia/Hong_Kong', completeOnboarding: true });

      const sendRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'a'.repeat(MAX_LOUNGE_MESSAGE_LENGTH) });

      expect(sendRes.status).toBe(201);
      expect(sendRes.body.remainingChatTurns).toBe(23);
      expect(sendRes.body.assistantMessage.imageAssetId).toBe('bot_img_8649');
      expect(sendRes.body.unlockedGalleryItem?.assetId).toBe('bot_img_8649');
      expect(sendRes.body.galleryUnlockedCount).toBe(1);
      expect(sendRes.body.assistantMessage.tokenUsage.totalTokens).toBe(258);
      expect(fake.getDownstreamCallCounts().galleryCountQueryCount).toBe(1);

      // Re-displaying the same already-unlocked asset omits unlockedGalleryItem and galleryUnlockedCount
      // and avoids an unnecessary Firestore count query.
      const repeatRes = await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'Show that illustration again' });
      expect(repeatRes.status).toBe(201);
      expect(repeatRes.body.assistantMessage.imageAssetId).toBe('bot_img_8649');
      expect(repeatRes.body.unlockedGalleryItem).toBeUndefined();
      expect(repeatRes.body.galleryUnlockedCount).toBeUndefined();
      expect(fake.getDownstreamCallCounts().galleryCountQueryCount).toBe(1);

      const pipelineInput = fake.getLastPipelineInput();
      expect(pipelineInput?.responseLanguage).toBe('zh-HK');
      expect(pipelineInput?.userTimezone).toBe('Asia/Hong_Kong');
      expect(pipelineInput?.privateMemory.vectorMemories[0]?.summary).toContain(
        'hand-drip dark roast',
      );
      expect(pipelineInput?.publicXMemory?.userVectorMemories[0]).toContain(
        'Discussed neon synth playlists on X',
      );
      expect(pipelineInput?.publicXMemory?.userRecentTurns[0]?.content).toContain(
        'おはようレベッカ！',
      );
      expect(pipelineInput?.publicXMemory?.personaLayer1ExtendedPrompt).toContain(
        'Speaks warmly to longtime supporters',
      );
      expect(pipelineInput?.publicXMemory?.personaLayer2TimelineSummary).toContain(
        'late-night arcade runs on X',
      );
      expect(pipelineInput?.publicXMemory?.personaLayer3RecentPosts[0]).toContain(
        '今夜のゲームセンター最高だった！',
      );
      expect(fake.getDownstreamCallCounts().publicXReadCount).toBe(2);
    });

    it('reflects unlocked illustration in gallery listing after a matched send', async () => {
      const fake = buildFakeLoungeAppDeps({
        matchedImage: {
          assetId: 'bot_img_8649',
          imageUrl: 'assets/bot_8649.webp',
          caption: 'Evening cafe portrait',
        },
      });
      const app = createLoungeApp(fake.deps);

      await request(app)
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'Show cafe portrait' });

      const galleryRes = await request(app)
        .get('/api/v1/lounge/gallery?page=1&limit=12')
        .set('Authorization', 'Bearer valid-token');

      expect(galleryRes.status).toBe(200);
      expect(galleryRes.body.summary).toEqual({ unlockedCount: 1, totalCount: 1 });
      expect(galleryRes.body.meta).toEqual({
        totalItems: 1,
        totalPages: 1,
        currentPage: 1,
        limit: 12,
        nextCursor: null,
        hasMore: false,
      });
    });

    it.each([
      { label: 'image search failure', overrides: { failImageSearch: true } },
      { label: 'appendMessagePair failure', overrides: { failAppendMessage: true } },
    ])('compensates reserved turn quota on $label (500)', async ({ overrides }) => {
      const fake = buildFakeLoungeAppDeps(overrides);
      const res = await request(createLoungeApp(fake.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'hello' });

      expect(res.status).toBe(500);
      expect(fake.getSubscription()?.remainingChatTurns).toBe(24);
    });

    it('isolates transient LoungeUpstreamUnavailableError during illustration lookup and returns text reply', async () => {
      const fake = buildFakeLoungeAppDeps({ failImageSearchUpstream: true });
      const res = await request(createLoungeApp(fake.deps))
        .post('/api/v1/lounge/session/messages')
        .set('Authorization', 'Bearer valid-token')
        .send({ content: 'coffee illustration please' });

      expect(res.status).toBe(201);
      expect(res.body.assistantMessage.content).toBe('えっ、ほんと！？それすごく嬉しいじゃん！');
      expect(res.body.assistantMessage.imageAssetId).toBeUndefined();
      expect(fake.getSubscription()?.remainingChatTurns).toBe(23);
    });

    it('accounts for assistant imageCaption length in sliceRecentMessagesByCharBudget', () => {
      const sliced = sliceRecentMessagesByCharBudget(
        [
          { content: 'older', imageCaption: 'x'.repeat(30) },
          { content: 'newer', imageCaption: 'y'.repeat(20) },
        ],
        40,
      );

      expect(sliced).toEqual([{ content: 'newer', imageCaption: 'y'.repeat(20) }]);
    });

    it('emits supportResource strictly on CRISIS outside cooldown, strips safetyState publicly, and keeps safety telemetry anonymous', async () => {
      const infoSpy = jest.spyOn(loungeLogger, 'info').mockImplementation(() => undefined);
      try {
        const fake = buildFakeLoungeAppDeps();
        const app = createLoungeApp(fake.deps);

        const sessionRes = await request(app)
          .get('/api/v1/lounge/session')
          .set('Authorization', 'Bearer valid-token');
        expect(sessionRes.status).toBe(200);
        expect('safetyState' in sessionRes.body).toBe(false);

        const softRes = await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'US')
          .set('x-cloud-trace-context', 'trace_should_never_leak/1;o=1')
          .send({ content: '[TEST_SOFT] feeling lonely tonight' });
        expect(softRes.status).toBe(201);
        expect(softRes.body.supportResource).toBeUndefined();
        expect('safetyState' in softRes.body.session).toBe(false);

        const crisisRes1 = await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'US')
          .set('x-cloud-trace-context', 'trace_should_never_leak/2;o=1')
          .send({ content: '[TEST_CRISIS] private distress phrase' });
        expect(crisisRes1.status).toBe(201);
        expect(crisisRes1.body.supportResource).toEqual({
          show: true,
          tier: 'crisis',
          regionHint: 'US',
        });
        expect('safetyState' in crisisRes1.body.session).toBe(false);

        const crisisRes2 = await request(app)
          .post('/api/v1/lounge/session/messages')
          .set('Authorization', 'Bearer valid-token')
          .set('x-client-country', 'US')
          .set('x-cloud-trace-context', 'trace_should_never_leak/3;o=1')
          .send({ content: '[TEST_CRISIS] second distress phrase inside cooldown' });
        expect(crisisRes2.status).toBe(201);
        expect(crisisRes2.body.supportResource).toBeUndefined();

        const safetyCalls = infoSpy.mock.calls.filter(([, meta]) => {
          if (!meta || typeof meta !== 'object' || !('event' in meta)) {
            return false;
          }
          const eventName = (meta as { event?: unknown }).event;
          return (
            typeof eventName === 'string' &&
            (eventName.startsWith('safety_') || eventName === 'support_card_shown')
          );
        });
        expect(safetyCalls.length).toBeGreaterThanOrEqual(4);
        for (const call of safetyCalls) {
          expect(call[2]).toBeUndefined();
        }
        const serialized = JSON.stringify(safetyCalls);
        expect(serialized).toContain('safety_signal');
        expect(serialized).toContain('safety_state_transition');
        expect(serialized).toContain('support_card_shown');
        expect(serialized).not.toContain('uid_test_001');
        expect(serialized).not.toContain('100001');
        expect(serialized).not.toContain('msg_user_new');
        expect(serialized).not.toContain('msg_assistant_new');
        expect(serialized).not.toContain('trace_should_never_leak');
        expect(serialized).not.toContain('private distress phrase');
      } finally {
        infoSpy.mockRestore();
      }
    });
  });
});
