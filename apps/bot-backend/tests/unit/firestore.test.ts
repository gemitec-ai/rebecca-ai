/**
 * @fileoverview Comprehensive unit tests for Firestore database service in bot-backend.
 * Tests all CRUD operations, rate limiting helpers, RAG memory search, image retrieval, and list interaction history.
 */

const mockDocGet = jest.fn();
const mockDocSet = jest.fn().mockResolvedValue(undefined);
const mockDocCreate = jest.fn().mockResolvedValue(undefined);
const mockDocUpdate = jest.fn().mockResolvedValue(undefined);
const mockDocDelete = jest.fn().mockResolvedValue(undefined);

const mockDocRef = {
  get: mockDocGet,
  set: mockDocSet,
  create: mockDocCreate,
  update: mockDocUpdate,
  delete: mockDocDelete,
};

const mockQueryGet = jest.fn();
const mockQueryLimit = jest.fn().mockReturnThis();
const mockQueryOrderBy = jest.fn().mockReturnThis();
const mockQueryWhere = jest.fn().mockReturnThis();
const mockFindNearest = jest.fn().mockReturnThis();

const mockCollection = {
  doc: jest.fn().mockReturnValue(mockDocRef),
  get: mockQueryGet,
  limit: mockQueryLimit,
  orderBy: mockQueryOrderBy,
  where: mockQueryWhere,
  findNearest: mockFindNearest,
  withConverter: jest.fn().mockReturnThis(),
};

const mockRunTransaction = jest.fn();
const mockBatch = jest.fn().mockReturnValue({
  set: jest.fn(),
  delete: jest.fn(),
  commit: jest.fn().mockResolvedValue(undefined),
});

jest.mock('@google-cloud/firestore', () => {
  return {
    Firestore: jest.fn().mockImplementation(() => ({
      collection: jest.fn().mockReturnValue(mockCollection),
      runTransaction: mockRunTransaction,
      batch: mockBatch,
    })),
    FieldValue: {
      arrayUnion: jest.fn((val) => ({ _type: 'arrayUnion', val })),
      increment: jest.fn((val) => ({ _type: 'increment', val })),
      serverTimestamp: jest.fn(() => ({ _type: 'serverTimestamp' })),
      vector: jest.fn((v) => ({ _type: 'vector', v })),
    },
    Timestamp: {
      now: jest.fn(() => ({ toDate: () => new Date() })),
    },
  };
});

jest.mock('@rebecca/db', () => {
  return {
    COLLECTIONS: {
      USERS: 'users',
      CONVERSATION_LOGS: 'conversation_logs',
      TIMELINE_HISTORY: 'timeline_history',
      RAG_MEMORIES: 'rag_memories',
      RATE_LIMITS: 'rate_limits',
      SYSTEM: 'system',
      SYSTEM_STATS: 'system_stats',
      PROCESSED_MENTIONS: 'processed_mentions',
      IMAGES: 'images',
      PROCESSED_FOLLOWERS: 'processed_followers',
      LIST_INTERACTION_HISTORY: 'list_interaction_history',
    },
    getCollections: jest.fn(() => ({
      users: mockCollection,
      conversationLogs: mockCollection,
      timelineHistory: mockCollection,
      ragMemories: mockCollection,
      images: mockCollection,
      processedFollowers: mockCollection,
      listInteractionHistory: mockCollection,
      rateLimits: mockCollection,
      system: mockCollection,
      systemStats: mockCollection,
      processedMentions: mockCollection,
      supportTransactions: mockCollection,
      rewardImages: mockCollection,
    })),
  };
});

import * as firestoreService from '../../src/services/firestore';

describe('Firestore Service Unit Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCollection.doc.mockReturnValue(mockDocRef);
    mockQueryLimit.mockReturnThis();
    mockQueryOrderBy.mockReturnThis();
    mockQueryWhere.mockReturnThis();
    mockFindNearest.mockReturnThis();
  });

  describe('User Operations', () => {
    it('getUserDoc should return user when doc exists', async () => {
      const mockUser = { user_id: 'u1', status: 'ACTIVE' };
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => mockUser,
      });

      const user = await firestoreService.getUserDoc('u1');
      expect(user).toEqual(mockUser);
    });

    it('getUserDoc should return null when doc does not exist', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: false,
        data: () => null,
      });

      const user = await firestoreService.getUserDoc('u_not_found');
      expect(user).toBeNull();
    });

    it('updateUserDoc should merge user data', async () => {
      await firestoreService.updateUserDoc('u1', { dailyReplyCount: 5 });
      expect(mockDocSet).toHaveBeenCalledWith({ dailyReplyCount: 5 }, { merge: true });
    });

    it('appendEpisodicBuffer should append turn with FieldValue.arrayUnion', async () => {
      const entry = { role: 'user' as const, content: 'hello', timestamp: '2026-01-01T00:00:00Z' };
      await firestoreService.appendEpisodicBuffer('u1', entry);
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('updateCoreProfile should replace coreProfile and retain episodicBuffer sliding window', async () => {
      const profile = { name: 'Test', affinityScore: 10, interests: ['coding'] } as any;
      const retained = [{ role: 'user' as const, content: 'hi' }];
      await firestoreService.updateCoreProfile('u1', profile, retained);
      expect(mockDocSet).toHaveBeenCalledWith(
        { coreProfile: profile, episodicBuffer: retained, lastDreamedAt: expect.any(String) },
        { merge: true }
      );
    });

    it('getAllUsers should return all users from collection snapshot', async () => {
      mockQueryGet.mockResolvedValueOnce({
        forEach: (cb: any) => [
          { id: 'u1', data: () => ({ user_id: 'u1' }) },
          { id: 'u2', data: () => ({ user_id: 'u2' }) },
        ].forEach(cb),
        docs: [
          { id: 'u1', data: () => ({ user_id: 'u1' }) },
          { id: 'u2', data: () => ({ user_id: 'u2' }) },
        ],
      });

      const users = await firestoreService.getAllUsers();
      expect(users).toHaveLength(2);
      expect(users[0].id).toBe('u1');
    });

    it('getDailyActiveUsersCount should return count of active users', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ count: 3 }),
      });

      const count = await firestoreService.getDailyActiveUsersCount('2026-01-01');
      expect(count).toBe(3);
    });

    it('getDailyActiveUsersCount should return 1 if doc does not exist', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: false,
      });

      const count = await firestoreService.getDailyActiveUsersCount('2026-01-01');
      expect(count).toBe(1);
    });
  });

  describe('Rate Limiting Helpers', () => {
    it('incrementGlobalRateLimit should increment global rate limit doc', async () => {
      await firestoreService.incrementGlobalRateLimit('daily', '2026-01-01');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('getGlobalRateLimit should return count or 0', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ count: 42 }),
      });
      const count = await firestoreService.getGlobalRateLimit('daily', '2026-01-01');
      expect(count).toBe(42);

      mockDocGet.mockResolvedValueOnce({ exists: false });
      const zero = await firestoreService.getGlobalRateLimit('daily', '2026-01-01');
      expect(zero).toBe(0);
    });

    it('incrementUserDailyLimit and getUserDailyLimit', async () => {
      await firestoreService.incrementUserDailyLimit('u1', '2026-01-01');
      expect(mockDocSet).toHaveBeenCalled();

      mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ count: 5 }) });
      const count = await firestoreService.getUserDailyLimit('u1', '2026-01-01');
      expect(count).toBe(5);

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getUserDailyLimit('u1', '2026-01-01')).toBe(0);
    });

    it('incrementUserMinuteLimit and getUserMinuteLimit', async () => {
      await firestoreService.incrementUserMinuteLimit('u1', '2026-01-01-12-00');
      expect(mockDocSet).toHaveBeenCalled();

      mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ count: 2 }) });
      const count = await firestoreService.getUserMinuteLimit('u1', '2026-01-01-12-00');
      expect(count).toBe(2);

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getUserMinuteLimit('u1', '2026-01-01-12-00')).toBe(0);
    });

    it('checkAndConsumeRateLimit should reject when minute spam limit is exceeded', async () => {
      mockRunTransaction.mockImplementationOnce(async (callback) => {
        const mockTx = {
          get: jest
            .fn()
            .mockResolvedValueOnce({ exists: true, data: () => ({ daily: 0 }) }) // globalDoc
            .mockResolvedValueOnce({
              exists: true,
              data: () => ({ daily: 0, minute: 5, lastMinute: '2026-01-01T12:00' }),
            }) // userDoc
            .mockResolvedValueOnce({ exists: true, data: () => ({ count: 1 }) }), // dauDoc
          set: jest.fn(),
        };
        return callback(mockTx);
      });

      const res = await firestoreService.checkAndConsumeRateLimit(
        'u1',
        '2026-01-01',
        '2026-01',
        '2026-01-01T12:00',
        { globalDaily: 100, userDaily: 5, spamMinute: 5 }
      );
      expect(res.allowed).toBe(false);
      expect(res.reason).toBe('user_minute_spam');
    });

    it('checkAndConsumeRateLimit should reject when global daily limit is exceeded', async () => {
      mockRunTransaction.mockImplementationOnce(async (callback) => {
        const mockTx = {
          get: jest
            .fn()
            .mockResolvedValueOnce({ exists: true, data: () => ({ daily: 100 }) }) // globalDoc
            .mockResolvedValueOnce({
              exists: true,
              data: () => ({ daily: 0, minute: 0, lastMinute: '2026-01-01T11:00' }),
            }) // userDoc
            .mockResolvedValueOnce({ exists: true, data: () => ({ count: 1 }) }), // dauDoc
          set: jest.fn(),
        };
        return callback(mockTx);
      });

      const res = await firestoreService.checkAndConsumeRateLimit(
        'u1',
        '2026-01-01',
        '2026-01',
        '2026-01-01T12:00',
        { globalDaily: 100, userDaily: 5, spamMinute: 5 }
      );
      expect(res.allowed).toBe(false);
      expect(res.reason).toBe('global_daily');
    });

    it('checkAndConsumeRateLimit should reject when user daily hard limit is exceeded', async () => {
      mockRunTransaction.mockImplementationOnce(async (callback) => {
        const mockTx = {
          get: jest
            .fn()
            .mockResolvedValueOnce({ exists: true, data: () => ({ daily: 10 }) }) // globalDoc
            .mockResolvedValueOnce({
              exists: true,
              data: () => ({ daily: 5, minute: 0, lastMinute: '2026-01-01T11:00' }),
            }) // userDoc (5 >= userDaily: 5)
            .mockResolvedValueOnce({ exists: true, data: () => ({ count: 1 }) }), // dauDoc (low DAU so dynamic wouldn't trigger)
          set: jest.fn(),
        };
        return callback(mockTx);
      });

      const res = await firestoreService.checkAndConsumeRateLimit(
        'u1',
        '2026-01-01',
        '2026-01',
        '2026-01-01T12:00',
        { globalDaily: 100, userDaily: 5, spamMinute: 5 }
      );
      expect(res.allowed).toBe(false);
      expect(res.reason).toBe('user_daily');
    });

    it('checkAndConsumeRateLimit should reject when dynamic user limit is exceeded', async () => {
      mockRunTransaction.mockImplementationOnce(async (callback) => {
        const mockTx = {
          get: jest
            .fn()
            .mockResolvedValueOnce({ exists: true, data: () => ({ daily: 0 }) }) // globalDoc
            .mockResolvedValueOnce({
              exists: true,
              data: () => ({ daily: 3, minute: 0, lastMinute: '2026-01-01T11:00' }),
            }) // userDoc
            .mockResolvedValueOnce({ exists: true, data: () => ({ count: 50 }) }), // dauDoc (floor(100/50)=2 -> min(3,5)=3)
          set: jest.fn(),
        };
        return callback(mockTx);
      });

      const res = await firestoreService.checkAndConsumeRateLimit(
        'u1',
        '2026-01-01',
        '2026-01',
        '2026-01-01T12:00',
        { globalDaily: 100, userDaily: 5, spamMinute: 5 }
      );
      expect(res.allowed).toBe(false);
      expect(res.reason).toBe('user_daily');
    });

    it('checkAndConsumeRateLimit should allow and consume when quotas available', async () => {
      mockRunTransaction.mockImplementationOnce(async (callback) => {
        const mockTx = {
          get: jest.fn().mockImplementation(() => {
            return Promise.resolve({
              exists: true,
              data: () => ({ daily: 0, minute: 0, lastMinute: '2026-01-01T12:00' }),
            });
          }),
          set: jest.fn(),
        };
        return callback(mockTx);
      });

      const res = await firestoreService.checkAndConsumeRateLimit(
        'u1',
        '2026-01-01',
        '2026-01',
        '2026-01-01T12:00',
        { globalDaily: 100, userDaily: 5, spamMinute: 5 }
      );
      expect(res.allowed).toBe(true);
    });
  });

  describe('Logs, Extended Prompts & Timeline Summaries', () => {
    it('saveRawConversationLog should save log to conversation_logs', async () => {
      await firestoreService.saveRawConversationLog('u1', 'hi', 'hello', '本音テスト');
      expect(mockDocSet).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          userText: 'hi',
          aiText: 'hello',
          thought: '本音テスト',
        }),
      );
    });

    it('getRecentConversationLogs should query logs ordered by timestamp desc', async () => {
      mockQueryGet.mockResolvedValueOnce({
        forEach: (cb: any) => [{ data: () => ({ userId: 'u1', aiText: 'hello' }) }].forEach(cb),
        docs: [
          { data: () => ({ userId: 'u1', aiText: 'hello' }) },
        ],
      });

      const logs = await firestoreService.getRecentConversationLogs(5);
      expect(logs).toHaveLength(1);
    });

    it('getExtendedPrompt and saveExtendedPrompt', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ extended_prompt: 'Extended persona context' }),
      });
      const prompt = await firestoreService.getExtendedPrompt();
      expect(prompt).toBe('Extended persona context');

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getExtendedPrompt()).toBe('');

      await firestoreService.saveExtendedPrompt('New extended prompt');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('getTimelineSummary and saveTimelineSummary', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ timeline_summary: 'Summary text' }),
      });
      const summary = await firestoreService.getTimelineSummary();
      expect(summary).toBe('Summary text');

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getTimelineSummary()).toBe('');

      await firestoreService.saveTimelineSummary('New summary');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('saveTimelineSummary rejects empty or whitespace-only strings', async () => {
      await expect(firestoreService.saveTimelineSummary('')).rejects.toThrow('[FirestoreService] Cannot save empty or blank timeline summary.');
      await expect(firestoreService.saveTimelineSummary('   ')).rejects.toThrow('[FirestoreService] Cannot save empty or blank timeline summary.');
    });

    it('saveTimelinePost and getRecentTimelinePosts', async () => {
      await firestoreService.saveTimelinePost({
        text: 'Post content',
        thought: 'タイムライン本音',
        postType: 'news',
        newsTitle: 'Sample Title',
        newsEmbedding: [0.1, 0.2],
      });
      expect(mockDocSet).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'Post content',
          thought: 'タイムライン本音',
          postType: 'news',
          newsTitle: 'Sample Title',
          newsEmbedding: [0.1, 0.2],
        }),
      );

      mockQueryGet.mockResolvedValueOnce({
        docs: [{ data: () => ({ text: 'Post content', thought: 'タイムライン本音', timestamp: '2026-09-13T00:00:00Z' }) }],
      });
      const posts = await firestoreService.getRecentTimelinePosts({ limit: 3 });
      expect(posts).toHaveLength(1);
      expect(posts[0]).toEqual({ text: 'Post content', thought: 'タイムライン本音', timestamp: '2026-09-13T00:00:00Z' });

      mockQueryGet.mockResolvedValueOnce({
        docs: [{ data: () => ({ text: 'Soliloquy content', postType: 'soliloquy', timestamp: '2026-09-13T01:00:00Z' }) }],
      });
      const filtered = await firestoreService.getRecentTimelinePosts({ limit: 4, postType: 'soliloquy' });
      expect(mockQueryWhere).toHaveBeenCalledWith('postType', '==', 'soliloquy');
      expect(mockQueryLimit).toHaveBeenCalledWith(4);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].text).toBe('Soliloquy content');
    });

    it('getTimelinePostByTweetId should return post when found and null when not found or invalid id', async () => {
      // 1. Found
      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        docs: [{ data: () => ({ tweetId: 'tw_123', text: 'Parent tweet', postType: 'soliloquy' }) }],
      });
      const found = await firestoreService.getTimelinePostByTweetId('tw_123');
      expect(mockQueryWhere).toHaveBeenCalledWith('tweetId', '==', 'tw_123');
      expect(mockQueryLimit).toHaveBeenCalledWith(1);
      expect(found).toEqual({ tweetId: 'tw_123', text: 'Parent tweet', postType: 'soliloquy' });

      // 2. Not found
      mockQueryGet.mockResolvedValueOnce({
        empty: true,
        docs: [],
      });
      const notFound = await firestoreService.getTimelinePostByTweetId('tw_nonexistent');
      expect(notFound).toBeNull();

      // 3. Empty string
      const emptyId = await firestoreService.getTimelinePostByTweetId('');
      expect(emptyId).toBeNull();
    });

    it('getRecentNewsEmbeddings should return titles and embeddings within cutoff', async () => {
      mockQueryGet.mockResolvedValueOnce({
        forEach: (cb: any) => [
          { data: () => ({ newsTitle: 'News 1', newsEmbedding: [0.1, 0.2] }) },
          { data: () => ({ newsTitle: null }) }, // skipped
        ].forEach(cb),
      });

      const items = await firestoreService.getRecentNewsEmbeddings(30);
      expect(items).toHaveLength(1);
      expect(items[0]).toEqual({ title: 'News 1', embedding: [0.1, 0.2] });
    });
  });

  describe('RAG Memory, Mentions, Images & List Interactions', () => {
    it('saveRagMemory and findRagMemories', async () => {
      mockQueryGet.mockResolvedValueOnce({
        size: 0,
        docs: [],
      });
      await firestoreService.saveRagMemory('u1', 'Fact: Loves coffee', [0.1, 0.2]);
      expect(mockDocSet).toHaveBeenCalled();

      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        size: 1,
        forEach: function (cb: (doc: any) => void) {
          this.docs.forEach(cb);
        },
        docs: [{ id: 'doc_rag_1', data: () => ({ text: 'Fact: Loves coffee', timestamp: '2026-09-03T21:27:00.000Z' }) }],
      });
      const memories = await firestoreService.findRagMemories('u1', [0.1, 0.2], 3);
      expect(memories).toHaveLength(1);
      expect(memories[0]).toContain('Fact: Loves coffee');
      expect(memories[0]).toContain('[2026-09-04 06:27 JST (金曜日)]');
    });

    it('getLastMentionId and setLastMentionId', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ last_mention_id: '123456' }),
      });
      expect(await firestoreService.getLastMentionId()).toBe('123456');

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getLastMentionId()).toBeNull();

      await firestoreService.setLastMentionId('654321');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('hasProcessedMention and markMentionProcessed', async () => {
      mockDocGet.mockResolvedValueOnce({ exists: true });
      expect(await firestoreService.hasProcessedMention('m1')).toBe(true);

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.hasProcessedMention('m2')).toBe(false);

      await firestoreService.markMentionProcessed('m1');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('saveImageMetadata and getImageByHash', async () => {
      await firestoreService.saveImageMetadata('img1', 'https://example.com/img.png', 'test image caption', [0.1, 0.2]);
      expect(mockDocSet).toHaveBeenCalled();

      mockDocGet.mockResolvedValueOnce({
        exists: true,
        id: 'img1',
        data: () => ({ filename: 'test.png' }),
      });
      const img = await firestoreService.getImageByHash('hash123');
      expect(img).toBeDefined();

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getImageByHash('none')).toBeNull();
    });

    it('findImagesByVector and updateImageLastUsed', async () => {
      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        size: 2,
        docs: [
          {
            id: 'img_second',
            data: () => ({
              filename: 'second.png',
              vectorDistance: 0.2, // similarity = 0.8
              lastUsedAt: null,
            }),
          },
          {
            id: 'img_first',
            data: () => ({
              filename: 'first.png',
              vectorDistance: 0.05, // similarity = 0.95
              lastUsedAt: null,
            }),
          },
        ],
      });

      const images = await firestoreService.findImagesByVector([0.1, 0.2], 0.35, 3);
      expect(mockFindNearest).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 30, distanceMeasure: 'COSINE' }),
      );
      expect(images).toHaveLength(2);
      // Verify sorting descending by similarity: img_first (0.95) should be first
      expect(images[0].id).toBe('img_first');
      expect(images[1].id).toBe('img_second');

      // Test explicit limit above 30 is preserved
      mockQueryGet.mockResolvedValueOnce({ empty: true, docs: [] });
      await firestoreService.findImagesByVector([0.1, 0.2], 0.35, 50);
      expect(mockFindNearest).toHaveBeenLastCalledWith(
        expect.objectContaining({ limit: 50 }),
      );

      // Test below threshold
      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        size: 1,
        docs: [
          {
            id: 'img_low',
            data: () => ({
              filename: 'low.png',
              vectorDistance: 0.7, // similarity = 0.3 < 0.35
              lastUsedAt: null,
            }),
          },
        ],
      });
      const lowImages = await firestoreService.findImagesByVector([0.1, 0.2], 0.35, 3);
      expect(lowImages).toEqual([]);

      await firestoreService.updateImageLastUsed('img_first');
      expect(mockDocSet).toHaveBeenCalled();
    });

    it('getAssetsPendingEmbedding and updateAssetEmbedding', async () => {
      // 1. When collection is empty
      mockQueryGet.mockResolvedValueOnce({ empty: true, docs: [] });
      const emptyResult = await firestoreService.getAssetsPendingEmbedding();
      expect(emptyResult).toEqual([]);

      const { logger } = require('../../src/utils/logger');
      const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

      // 2. Docs with various caption & embedding combinations
      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        docs: [
          // Doc without caption -> should be skipped
          { id: 'img_no_caption', data: () => ({ caption: '', url: 'gs://bucket/a', embedding: null }) },
          // Doc with blank url -> should be skipped with warning
          { id: 'img_no_url', data: () => ({ caption: 'Missing URL', url: '   ', embedding: null }) },
          // Doc with non-string url -> should be skipped with warning
          { id: 'img_non_string_url', data: () => ({ caption: 'Bad URL type', url: 42, embedding: null }) },
          // Doc with non-string caption -> should be skipped
          { id: 'img_invalid_caption', data: () => ({ caption: 123, url: 'gs://bucket/b', embedding: null }) },
          // Doc with caption, url, and null embedding -> should be included
          { id: 'img_pending_1', data: () => ({ caption: 'A girl smiling', url: 'gs://bucket/1', embedding: null }) },
          // Doc with caption, url, and undefined embedding -> should be included
          { id: 'img_pending_2', data: () => ({ caption: ' A cafe scene  ', url: ' gs://bucket/2 ' }) },
          // Doc with caption, url, and empty array embedding -> should be included
          { id: 'img_pending_3', data: () => ({ caption: 'Sunset beach', url: 'gs://bucket/3', embedding: [] }) },
          // Doc with caption and valid array embedding -> should be skipped
          { id: 'img_with_array', data: () => ({ caption: 'Already has vector', url: 'gs://bucket/4', embedding: [0.1, 0.2] }) },
          // Doc with caption and valid Firestore VectorValue object -> should be skipped
          { id: 'img_with_vector_obj', data: () => ({ caption: 'Has vector obj', url: 'gs://bucket/5', embedding: { _type: 'vector' } }) },
        ],
      });

      const pending = await firestoreService.getAssetsPendingEmbedding();
      expect(pending).toEqual([
        { id: 'img_pending_1', caption: 'A girl smiling', url: 'gs://bucket/1' },
        { id: 'img_pending_2', caption: 'A cafe scene', url: 'gs://bucket/2' },
        { id: 'img_pending_3', caption: 'Sunset beach', url: 'gs://bucket/3' },
      ]);
      expect(warnSpy).toHaveBeenCalledWith(
        '[Firestore] Skipping image asset pending embedding because storage url is missing',
        { assetId: 'img_no_url' },
      );
      expect(warnSpy).toHaveBeenCalledWith(
        '[Firestore] Skipping image asset pending embedding because storage url is missing',
        { assetId: 'img_non_string_url' },
      );
      warnSpy.mockRestore();

      // 3. updateAssetEmbedding
      await firestoreService.updateAssetEmbedding('img_pending_1', [0.1, 0.2, 0.3]);
      expect(mockDocSet).toHaveBeenCalledWith(
        {
          embedding: expect.objectContaining({ _type: 'vector' }),
          status: 'SUCCESS',
        },
        { merge: true },
      );
    });

    it('saveRagMemory should prune oldest memories when exceeding maxMemories', async () => {
      mockQueryGet.mockResolvedValueOnce({
        size: 105,
        docs: Array.from({ length: 105 }, (_, i) => ({
          ref: { id: `mem_${i}` },
        })),
      });
      await firestoreService.saveRagMemory('u1', 'New memory', [0.1, 0.2]);
      expect(mockBatch).toHaveBeenCalled();
    });

    it('findRagMemories should return empty array on vector search error', async () => {
      mockQueryGet.mockRejectedValueOnce(new Error('Vector index building'));
      const memories = await firestoreService.findRagMemories('u1', [0.1, 0.2], 3);
      expect(memories).toEqual([]);
    });

    it('findImagesByVector should return empty array on vector search error', async () => {
      mockQueryGet.mockRejectedValueOnce(new Error('Vector search failed'));
      const imgs = await firestoreService.findImagesByVector([0.1, 0.2]);
      expect(imgs).toEqual([]);
    });

    it('findImagesByVector should skip images within cooldown period', async () => {
      const recentDate = new Date(); // just used
      mockQueryGet.mockResolvedValueOnce({
        empty: false,
        size: 1,
        docs: [
          {
            id: 'img_cooldown',
            data: () => ({
              filename: 'recent.png',
              lastUsedAt: recentDate.toISOString(),
            }),
          },
        ],
      });

      const imgs = await firestoreService.findImagesByVector([0.1, 0.2]);
      expect(imgs).toEqual([]);
    });

    it('hasProcessedFollower, markFollowerProcessed, getLastListInteraction, updateLastListInteraction', async () => {
      mockDocGet.mockResolvedValueOnce({ exists: true });
      expect(await firestoreService.hasProcessedFollower('f1')).toBe(true);

      await firestoreService.markFollowerProcessed('f1');
      expect(mockDocSet).toHaveBeenCalled();

      await firestoreService.markFollowerProcessed('f_skip', 'SKIPPED');
      expect(mockDocSet).toHaveBeenCalledWith(expect.objectContaining({ userId: 'f_skip', listStatus: 'SKIPPED' }));

      mockDocGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ userId: 'l1', lastInteractionAt: { toDate: () => new Date() } }),
      });
      const interaction = await firestoreService.getLastListInteraction('l1');
      expect(interaction).toBeDefined();

      mockDocGet.mockResolvedValueOnce({ exists: false });
      expect(await firestoreService.getLastListInteraction('l2')).toBeNull();

      mockQueryGet.mockResolvedValueOnce({
        docs: [
          { id: 'u1', data: () => ({ userId: 'u1', lastInteractionAt: '2026-01-10T00:00:00.000Z' }) },
          { id: 'u2', data: () => ({ userId: 'u2', lastInteractionAt: '' }) },
        ],
      });
      const allInteractions = await firestoreService.getAllListInteractions();
      expect(allInteractions.size).toBe(1);
      expect(allInteractions.get('u1')).toEqual(new Date('2026-01-10T00:00:00.000Z'));
      expect(allInteractions.has('u2')).toBe(false);

      await firestoreService.updateLastListInteraction('l1');
      expect(mockDocSet).toHaveBeenCalled();

      // getProcessedFollowersCount & updateTotalFollowers
      (mockCollection as any).count = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValueOnce({ data: () => ({ count: 120 }) })
      });
      const followerCount = await firestoreService.getProcessedFollowersCount();
      expect(followerCount).toBe(120);

      (mockCollection as any).count = jest.fn().mockReturnValue({
        get: jest.fn().mockRejectedValueOnce(new Error('Count query error'))
      });
      const errorCount = await firestoreService.getProcessedFollowersCount();
      expect(errorCount).toBe(0);

      await firestoreService.updateTotalFollowers(120);
      expect(mockDocSet).toHaveBeenCalled();
    });
  });

  describe('getListMembersFromCache', () => {
    it('should return all processed followers mapped to {id} stubs', async () => {
      mockQueryGet.mockResolvedValueOnce({
        docs: [
          { data: () => ({ userId: 'user1', timestamp: '2024-01-01T00:00:00Z' }) },
          { data: () => ({ userId: 'user2', timestamp: '2024-01-02T00:00:00Z' }) },
        ],
      });

      const result = await firestoreService.getListMembersFromCache();

      expect(result).toEqual([{ id: 'user1' }, { id: 'user2' }]);
    });

    it('should return an empty array when the processed_followers collection is empty', async () => {
      mockQueryGet.mockResolvedValueOnce({ docs: [] });

      const result = await firestoreService.getListMembersFromCache();

      expect(result).toEqual([]);
    });
  });

  describe('supportTransactions', () => {
    it('getSupportTransactionById should return doc if exists, null if not', async () => {
      mockDocGet.mockResolvedValueOnce({
        exists: true,
        id: 'tx_123',
        data: () => ({ amount: 1000, rawName: 'たろう' }),
      });
      const tx = await firestoreService.getSupportTransactionById('tx_123');
      expect(tx).toEqual({ id: 'tx_123', amount: 1000, rawName: 'たろう' });

      mockDocGet.mockResolvedValueOnce({ exists: false });
      const missing = await firestoreService.getSupportTransactionById('tx_none');
      expect(missing).toBeNull();
    });

    it('updateSupportTransaction should merge updated data with updatedAt timestamp', async () => {
      await firestoreService.updateSupportTransaction('tx_123', { status: 'completed' });
      expect(mockDocSet).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'completed',
          updatedAt: expect.any(String),
        }),
        { merge: true },
      );
    });

    it('createSupportTransaction should atomically create document, return false on ALREADY_EXISTS, and rethrow other errors', async () => {
      const dummyTx = { id: 'tx_new', amount: 500 } as any;
      const created = await firestoreService.createSupportTransaction(dummyTx);
      expect(created).toBe(true);
      expect(mockDocCreate).toHaveBeenCalledWith(dummyTx);

      mockDocCreate.mockRejectedValueOnce({ code: 6, message: 'ALREADY_EXISTS' });
      const duplicate = await firestoreService.createSupportTransaction(dummyTx);
      expect(duplicate).toBe(false);

      mockDocCreate.mockRejectedValueOnce(new Error('UNAVAILABLE'));
      await expect(firestoreService.createSupportTransaction(dummyTx)).rejects.toThrow(
        'Failed to create support transaction tx_new',
      );
    });

    it('getSupportTransactionBySessionId should return doc if found, null if empty', async () => {
      mockQueryWhere.mockReturnValueOnce({
        limit: jest.fn().mockReturnValueOnce({
          get: jest.fn().mockResolvedValueOnce({
            empty: false,
            docs: [{ id: 'tx_sess', data: () => ({ stripeSessionId: 'cs_123', amount: 500 }) }],
          }),
        }),
      });
      const found = await firestoreService.getSupportTransactionBySessionId('cs_123');
      expect(found).toEqual({ id: 'tx_sess', stripeSessionId: 'cs_123', amount: 500 });

      mockQueryWhere.mockReturnValueOnce({
        limit: jest.fn().mockReturnValueOnce({
          get: jest.fn().mockResolvedValueOnce({
            empty: true,
            docs: [],
          }),
        }),
      });
      const notFound = await firestoreService.getSupportTransactionBySessionId('cs_missing');
      expect(notFound).toBeNull();
    });

    it('getActiveRewardImage should return active reward image or null', async () => {
      const getFnSuccess = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: [{ id: 'rew_active', data: () => ({ title: 'Special Reward', isActive: true }) }],
      });
      mockQueryWhere.mockReturnValueOnce({
        get: getFnSuccess,
        limit: jest.fn().mockReturnValueOnce({ get: getFnSuccess }),
      });
      const active = await firestoreService.getActiveRewardImage();
      expect(active).toEqual({ id: 'rew_active', title: 'Special Reward', isActive: true });

      const getFnEmpty = jest.fn().mockResolvedValueOnce({
        empty: true,
        docs: [],
      });
      mockQueryWhere.mockReturnValueOnce({
        get: getFnEmpty,
        limit: jest.fn().mockReturnValueOnce({ get: getFnEmpty }),
      });
      const none = await firestoreService.getActiveRewardImage();
      expect(none).toBeNull();
    });

    it('getRewardImageById should return reward doc or null', async () => {
      expect(await firestoreService.getRewardImageById('')).toBeNull();
      expect(await firestoreService.getRewardImageById('none')).toBeNull();

      mockDocGet.mockResolvedValueOnce({
        exists: true,
        id: 'rew_found',
        data: () => ({ title: 'Found Reward', isActive: true }),
      });
      const found = await firestoreService.getRewardImageById('rew_found');
      expect(found).toEqual({ id: 'rew_found', title: 'Found Reward', isActive: true });

      mockDocGet.mockResolvedValueOnce({
        exists: false,
      });
      const notFound = await firestoreService.getRewardImageById('rew_missing');
      expect(notFound).toBeNull();
    });

    it('incrementRewardImageDistributedCount should increment counter and set updatedAt', async () => {
      await firestoreService.incrementRewardImageDistributedCount('rew_1');
      expect(mockDocSet).toHaveBeenCalledWith(
        expect.objectContaining({
          distributedCount: expect.any(Object),
          updatedAt: expect.any(String),
        }),
        { merge: true },
      );
    });

    it('getPublicSupporters should query, map and sort supporters by tier and createdAt with pagination', async () => {
      const mockQueryChain = {
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        count: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValueOnce({ data: () => ({ count: 4 }) }),
        }),
        get: jest.fn().mockResolvedValueOnce({
          docs: [
            {
              id: 'tx_bronze',
              data: () => ({ safeName: 'BronzeUser', tier: 'bronze', itemLabel: '¥300', createdAt: '2026-10-01T00:00:00Z' }),
            },
            {
              id: 'tx_gold_old',
              data: () => ({ safeName: 'GoldOld', tier: 'gold', itemLabel: '¥3,000', createdAt: '2026-09-01T00:00:00Z' }),
            },
            {
              id: 'tx_gold_new',
              data: () => ({ safeName: 'GoldNew', tier: 'gold', itemLabel: '¥3,000', createdAt: '2026-10-02T00:00:00Z' }),
            },
            {
              id: 'tx_vip',
              data: () => ({ safeName: 'VIPUser', tier: 'vip', itemLabel: '¥10,000', createdAt: '2026-08-01T00:00:00Z' }),
            },
          ],
        }),
      };

      mockQueryWhere.mockReturnValueOnce(mockQueryChain);

      const result = await firestoreService.getPublicSupporters(1, 120);
      expect(result.credits).toHaveLength(4);
      expect(result.total).toBe(4);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(120);
      expect(result.totalPages).toBe(1);
      expect(result.credits[0].id).toBe('tx_vip');
      expect(result.credits[1].id).toBe('tx_gold_new');
      expect(result.credits[2].id).toBe('tx_gold_old');
      expect(result.credits[3].id).toBe('tx_bronze');
    });
  });
});
