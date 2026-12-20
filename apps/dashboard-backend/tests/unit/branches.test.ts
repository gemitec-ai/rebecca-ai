import { UsersRepository } from '../../src/features/users/repository';
import { TimelineRepository } from '../../src/features/timeline/repository';
import { TimelineUseCase } from '../../src/features/timeline/usecase';
import { TimelineController } from '../../src/features/timeline/controller';
import { AssetsRepository } from '../../src/features/assets/repository';
import { SystemMemoryRepository } from '../../src/features/system-memory/repository';
import { CopilotUseCase } from '../../src/features/copilot/usecase';
import { UserStatus, AssetStatus } from '@rebecca/types';
import { createMockFirestore } from './testUtils';
import { config } from '../../src/config';
import { Request, Response } from 'express';

// Mock storage
const mockGetSignedUrl = jest.fn();
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: jest.fn().mockReturnValue({
      file: jest.fn().mockReturnValue({
        getSignedUrl: mockGetSignedUrl
      })
    })
  }))
}));

// Mock Cloud Tasks for SystemMemoryRepository
const mockCreateTask = jest.fn().mockResolvedValue([{}]);
const mockQueuePath = jest.fn().mockReturnValue('projects/p/locations/l/queues/q');
jest.mock('@google-cloud/tasks', () => ({
  CloudTasksClient: jest.fn().mockImplementation(() => ({
    queuePath: mockQueuePath,
    createTask: mockCreateTask
  }))
}));

// Mock Gemini AI
const mockGenerateContent = jest.fn();
const mockEmbedContent = jest.fn();
jest.mock('@google/genai', () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: {
      generateContent: mockGenerateContent,
      embedContent: mockEmbedContent
    }
  })),
  Type: {
    OBJECT: 'OBJECT',
    STRING: 'STRING',
    BOOLEAN: 'BOOLEAN',
    ARRAY: 'ARRAY'
  }
}));

describe('Dashboard Backend Exhaustive Branch Coverage Tests', () => {
  let mock: ReturnType<typeof createMockFirestore>;

  beforeEach(() => {
    jest.clearAllMocks();
    mock = createMockFirestore();
    (config.gemini as any).apiKey = 'test-gemini-key';
  });

  describe('UsersRepository Branches', () => {
    let repo: UsersRepository;

    beforeEach(() => {
      repo = new UsersRepository(mock.firestore);
    });

    it('getAll should map clean username and name without fake fallbacks', async () => {
      const mockDocs = [
        {
          id: 'user_one',
          data: () => ({
            name: 'Direct Name',
            username: 'user_one_handle'
          })
        },
        {
          id: 'user_two',
          data: () => ({
            username: 'user_two_handle'
          })
        },
        {
          id: 'user_three',
          data: () => ({})
        }
      ];

      (repo as any).collections.users.get = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: mockDocs
      });

      const res = await repo.getAll({ sortBy: 'username', sortOrder: 'asc' });
      expect(res.data[0].name).toBe('');
      expect(res.data[0].username).toBe('');
      expect(res.data[1].name).toBe('Direct Name');
      expect(res.data[1].username).toBe('user_one_handle');
      expect(res.data[2].name).toBe('');
      expect(res.data[2].username).toBe('user_two_handle');
    });

    it('getAll should test sorting by username (desc/asc), interactions, lastSeen, and yearly period filter', async () => {
      const mockDocs = [
        {
          id: 'alice_z',
          data: () => ({
            username: 'alice_z',
            lastSeen: '2026-08-10T00:00:00Z',
            status: 'MUTED',
            coreProfile: { important_memories: ['m1', 'm2'] },
            episodicBuffer: ['e1'],
            interactions: 10,
            _dynamicInteractions: 10
          })
        },
        {
          id: 'bob_a',
          data: () => ({
            username: 'bob_a',
            lastSeen: '2026-08-15T00:00:00Z',
            status: 'BLOCKED',
            coreProfile: '{}',
            interactions: 50,
            _dynamicInteractions: 50
          })
        }
      ];

      (repo as any).collections.users.get = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: mockDocs
      });

      (repo as any).collections.conversationLogs.where = jest.fn().mockReturnValue({
        count: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ data: () => ({ count: 1 }) })
        }),
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnThis(),
          get: jest.fn().mockResolvedValueOnce({
            docs: [
              { data: () => ({ userId: 'alice_z' }) },
              { data: () => ({ userId: 'bob_a' }) }
            ]
          })
        })
      });

      // Test yearly period and username desc sort
      const res = await repo.getAll({ period: 'yearly', date: '2026', sortBy: 'username', sortOrder: 'desc' });
      expect(res.data[0].id).toBe('bob_a');
      expect(res.data[1].id).toBe('alice_z');
      expect(res.data[0].status).toBe(UserStatus.BLOCKED);
      expect(res.data[1].status).toBe(UserStatus.MUTED);
      expect(res.data[1].ragMemoriesStatus).toBe('Generated');

      // Test sort by interactions desc and asc
      (repo as any).collections.users.get = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: mockDocs
      });
      const resInteractions = await repo.getAll({ sortBy: 'interactions', sortOrder: 'desc' });
      expect(resInteractions.data[0].id).toBe('bob_a');

      // Test sort by lastSeen asc
      (repo as any).collections.users.get = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: mockDocs
      });
      const resLastSeen = await repo.getAll({ sortBy: 'lastSeen', sortOrder: 'asc' });
      expect(resLastSeen.data[0].id).toBe('alice_z');
    });

    it('getById should test pagination beforeTimestamp, limit, and status branches', async () => {
      (repo as any).collections.users.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({
          exists: true,
          id: 'u_muted',
          data: () => ({
            name: 'Muted User',
            status: 'MUTED',
            coreProfile: {}
          })
        })
      });

      const mockLogs = [
        { data: () => ({ timestamp: '2026-08-01T00:00:00Z', userText: 'Old msg' }) },
        { data: () => ({ timestamp: '2026-08-10T00:00:00Z', userText: 'Newer msg', aiText: 'Reply' }) }
      ];

      (repo as any).collections.conversationLogs.where = jest.fn().mockReturnValue({
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        get: jest.fn().mockResolvedValue({ docs: mockLogs, size: mockLogs.length })
      });

      const res = await repo.getById('u_muted');
      expect(res).not.toBeNull();
      expect(res?.status).toBe(UserStatus.MUTED);

      const convRes = await repo.getConversations('u_muted', { page: 1, limit: 1, sortOrder: 'asc' });
      expect(convRes).not.toBeNull();
      expect(convRes?.data).toHaveLength(1);
      expect(convRes?.data[0].text).toBe('Old msg');
      expect(convRes?.meta.totalPages).toBe(2);

      // Non-existent user
      (repo as any).collections.users.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValueOnce({ exists: false })
      });
      expect(await repo.getById('non_existent')).toBeNull();
    });

    it('updateMemory should support object parameter directly', async () => {
      const mockSet = jest.fn().mockResolvedValueOnce(undefined);
      (repo as any).collections.users.doc = jest.fn().mockReturnValue({ set: mockSet });

      await repo.updateMemory('u1', { bio: 'Direct Object' });
      expect(mockSet).toHaveBeenCalledWith({ coreProfile: { bio: 'Direct Object' } }, { merge: true });
    });
  });

  describe('Timeline Controller & Repository Branches', () => {
    let repo: TimelineRepository;
    let useCase: TimelineUseCase;
    let controller: TimelineController;

    beforeEach(() => {
      repo = new TimelineRepository(mock.firestore);
      useCase = new TimelineUseCase(repo);
      controller = new TimelineController(useCase);
    });

    it('TimelineController.getPosts should parse all query parameters', async () => {
      const mockResult = {
        data: [],
        meta: { totalItems: 0, totalPages: 1, currentPage: 2, limit: 25 }
      };
      jest.spyOn(useCase, 'getPosts').mockResolvedValueOnce(mockResult);

      const req = {
        query: {
          page: '2',
          limit: '25',
          sortBy: 'impressions',
          sortOrder: 'asc',
          period: 'monthly',
          date: '2026-08'
        }
      } as unknown as Request;

      const res = {
        json: jest.fn(),
        status: jest.fn().mockReturnThis()
      } as unknown as Response;

      await controller.getPosts(req, res);
      expect(useCase.getPosts).toHaveBeenCalledWith({
        page: 2,
        limit: 25,
        sortBy: 'impressions',
        sortOrder: 'asc',
        period: 'monthly',
        date: '2026-08'
      });
      expect(res.json).toHaveBeenCalledWith(mockResult);
    });

    it('TimelineUseCase.getMetrics should default to monthly', async () => {
      jest.spyOn(repo, 'getMetrics').mockResolvedValueOnce({
        followers: 100,
        followersTrend: 0,
        engagementRate: 0,
        engagementTrend: 0,
        dailyActiveUsers: 0,
        dauTrend: 0,
        apiCalls: 0,
        apiCallsTrend: 0
      });

      const metrics = await useCase.getMetrics();
      expect(repo.getMetrics).toHaveBeenCalledWith('monthly');
      expect(metrics.followers).toBe(100);
    });

    it('getPostById branches: missing post and mix of http and gs urls', async () => {
      // Non-existent post
      (repo as any).collections.timelineHistory.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValueOnce({ exists: false })
      });
      expect(await repo.getPostById('missing')).toBeNull();

      // Post with http URL and gs URL
      (repo as any).collections.timelineHistory.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValueOnce({
          exists: true,
          id: 'p_mix',
          data: () => ({
            text: 'Mix',
            mediaUrls: ['https://already.http/img.jpg', 'gs://bucket/photo.jpg']
          })
        })
      });

      const post = await repo.getPostById('p_mix');
      expect(post?.mediaUrls).toHaveLength(2);
      expect(post?.mediaUrls[0]).toBe('https://already.http/img.jpg');
      expect(post?.mediaUrls[1]).toBe('/api/v1/assets/photo.jpg/image');
    });

    it('getPosts should test monthly and yearly date ranges and in-memory sort fallback with likes/reposts', async () => {
      // 1. Monthly period
      (repo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValueOnce({
              empty: false,
              docs: [
                {
                  id: 'p_monthly_1',
                  data: () => ({ timestamp: '2026-08-01T00:00:00Z', likes: 10, reposts: 5 })
                },
                {
                  id: 'p_monthly_2',
                  data: () => ({ timestamp: '2026-08-15T00:00:00Z', likes: 50, reposts: 20 })
                },
                {
                  id: 'p_monthly_3',
                  data: () => ({ timestamp: '2026-08-15T00:00:00Z', likes: 50, reposts: 20 })
                }
              ]
            })
          })
        })
      };

      const resMonthly = await repo.getPosts({ period: 'monthly', date: '2026-08', sortBy: 'likes', sortOrder: 'desc' });
      expect(resMonthly.data[0].id).toBe('p_monthly_2');

      // Test sort by reposts asc
      (repo as any).collections.timelineHistory = {
        get: jest.fn().mockResolvedValueOnce({
          empty: false,
          docs: [
            { id: 'p_r1', data: () => ({ reposts: 100 }) },
            { id: 'p_r2', data: () => ({ reposts: 10 }) }
          ]
        })
      };
      const resReposts = await repo.getPosts({ sortBy: 'reposts', sortOrder: 'asc' });
      expect(resReposts.data[0].id).toBe('p_r2');

      // Test yearly period with created_at sort
      (repo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValueOnce({
              empty: false,
              docs: [
                { id: 'p_y1', data: () => ({ created_at: '2026-01-01T00:00:00Z', likes: 10 }) },
                { id: 'p_y2', data: () => ({ created_at: '2026-06-01T00:00:00Z', likes: 10 }) }
              ]
            })
          })
        })
      };
      const resYearly = await repo.getPosts({ period: 'yearly', date: '2026', sortBy: 'created_at', sortOrder: 'asc' });
      expect(resYearly.data[0].id).toBe('p_y1');

      // 2. Production query count and orderBy branch
      const chainableQuery: any = {
        where: jest.fn().mockReturnThis(),
        get: jest.fn().mockResolvedValue({
          docs: [{ id: 'p_prod', data: () => ({ impressions: 500 }) }]
        }),
      };
      (repo as any).collections.timelineHistory = chainableQuery;

      const resProd = await repo.getPosts({ sortBy: 'impressions', sortOrder: 'desc' });
      expect(resProd.data).toHaveLength(1);
      expect(resProd.data[0].id).toBe('p_prod');
    });

    it('getMetrics should test weekly, monthly, yearly, and empty collection aggregation with null separation', async () => {
      // 1. Non-empty
      (repo as any).collections.processedFollowers = {
        count: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ data: () => ({ count: 100 }) })
        }),
        where: jest.fn().mockReturnValue({
          count: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ data: () => ({ count: 80 }) })
          }),
          get: jest.fn().mockResolvedValue({
            docs: [{ data: () => ({ timestamp: new Date().toISOString() }) }]
          })
        })
      };

      const nowIso = new Date().toISOString();
      (repo as any).collections.conversationLogs = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            docs: [{ data: () => ({ userId: 'u1', timestamp: nowIso }) }],
            size: 1
          }),
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
            count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
          }),
          count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
        })
      };

      (repo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            docs: [{ data: () => ({ impressions: 200, likes: 10, reposts: 2, replies: 0, timestamp: nowIso }) }],
            size: 1
          }),
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
            count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
          }),
          count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
        })
      };

      const metricsYearly = await repo.getMetrics('yearly');
      expect(metricsYearly.followers).toBe(100);
      expect(metricsYearly.dailyActiveUsers).toBe(1);
      expect(metricsYearly.engagementRate).toBe(6);

      // 2. Empty collections
      (repo as any).collections.processedFollowers = {
        count: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) })
        }),
        where: jest.fn().mockReturnValue({
          count: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) })
          }),
          get: jest.fn().mockResolvedValue({ docs: [] })
        })
      };
      (repo as any).collections.conversationLogs = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
            count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
          }),
          count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
        })
      };
      (repo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ docs: [], size: 0 }),
            count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
          }),
          count: jest.fn().mockReturnValue({ get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }) })
        })
      };

      const metricsEmpty = await repo.getMetrics('weekly');
      expect(metricsEmpty.followers).toBe(0);
      expect(metricsEmpty.followersTrend).toBeNull();
      expect(metricsEmpty.engagementRate).toBeNull();
      expect(metricsEmpty.apiCallsHistory).toEqual(new Array(7).fill(0));
    });

    it('getPostById should test missing fields and text fallback', async () => {
      (repo as any).collections.timelineHistory.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValueOnce({
          exists: true,
          id: 'p_text_only',
          data: () => ({
            text: 'Text only post',
            mediaUrls: ['https://example.com/pic.jpg']
          })
        })
      });

      const post = await repo.getPostById('p_text_only');
      expect(post?.content).toBe('Text only post');
      expect(post?.likes).toBe(0);
      expect(post?.reposts).toBe(0);
      expect(post?.replies).toBe(0);
    });

    it('TimelineController error handling and 404/400 branches', async () => {
      // 1. getMetrics error
      const resMetrics = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'getMetrics').mockRejectedValueOnce(new Error('Metrics error'));
      await controller.getMetrics({ query: {} } as Request, resMetrics);
      expect(resMetrics.status).toHaveBeenCalledWith(500);

      // 2. getPosts error
      const resPosts = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'getPosts').mockRejectedValueOnce(new Error('Posts error'));
      await controller.getPosts({ query: {} } as Request, resPosts);
      expect(resPosts.status).toHaveBeenCalledWith(500);

      // 3. getPostById 404 and error
      const resPost404 = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'getPostById').mockResolvedValueOnce(null);
      await controller.getPostById({ params: { id: 'missing' } } as any, resPost404);
      expect(resPost404.status).toHaveBeenCalledWith(404);

      const resPostErr = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'getPostById').mockRejectedValueOnce(new Error('Post error'));
      await controller.getPostById({ params: { id: 'p1' } } as any, resPostErr);
      expect(resPostErr.status).toHaveBeenCalledWith(500);

      // 4. deletePosts 400 and error
      const resDelete400 = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      await controller.deletePosts({ body: { ids: 'invalid' } } as Request, resDelete400);
      expect(resDelete400.status).toHaveBeenCalledWith(400);

      const resDeleteErr = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'deletePosts').mockRejectedValueOnce(new Error('Delete error'));
      await controller.deletePosts({ body: { ids: ['p1'] } } as Request, resDeleteErr);
      expect(resDeleteErr.status).toHaveBeenCalledWith(500);

      // 5. getAlerts error
      const resAlerts = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
      jest.spyOn(useCase, 'getAlerts').mockRejectedValueOnce(new Error('Alerts error'));
      await controller.getAlerts({} as Request, resAlerts);
      expect(resAlerts.status).toHaveBeenCalledWith(500);
    });
  });

  describe('AssetsRepository Branches', () => {
    let repo: AssetsRepository;

    beforeEach(() => {
      repo = new AssetsRepository(mock.firestore);
    });

    it('mapDocToAsset should handle READY, CAPTION FAILED, PROCESSING, and numeric URL fallback', async () => {
      const mockDocs = [
        {
          id: 'a1',
          data: () => ({ status: 'READY', url: 'https://picsum.photos/400/300' })
        },
        {
          id: 'a2',
          data: () => ({ status: 'CAPTION FAILED', url: 'https://cdn.example.com/anime/rebecca.png' })
        },
        {
          id: 'a3',
          data: () => ({ status: 'PROCESSING' })
        }
      ];

      (repo as any).collections.images.get = jest.fn().mockResolvedValueOnce({
        empty: false,
        docs: mockDocs
      });

      const res = await repo.getPaginated();
      expect(res.data[0].status).toBe(AssetStatus.SUCCESS);
      expect(res.data[0].filename).toBe('a1.png');
      expect(res.data[1].status).toBe(AssetStatus.FAILED);
      expect(res.data[1].filename).toBe('rebecca.png');
      expect(res.data[2].status).toBe(AssetStatus.PROCESSING);
      expect(res.data[2].filename).toBe('a3.png');
    });

    it('update should handle caption, status, useCount, and embedding (vector and null deletion)', async () => {
      const mockSet = jest.fn().mockResolvedValue(undefined);
      (repo as any).collections.images.doc = jest.fn().mockReturnValue({ set: mockSet });

      // 1. Update with embedding array
      await repo.update('a1', {
        caption: '新しいキャプション',
        useCount: 5,
        filename: 'new.png',
        embedding: [0.1, 0.2]
      });
      expect(mockSet).toHaveBeenCalledWith(expect.objectContaining({
        caption: '新しいキャプション',
        status: AssetStatus.SUCCESS,
        useCount: 5,
        filename: 'new.png',
        embedding: expect.anything()
      }), { merge: true });

      // 2. Update with embedding null (deletion)
      await repo.update('a1', {
        embedding: null,
        status: AssetStatus.FAILED
      });
      expect(mockSet).toHaveBeenCalledWith(expect.objectContaining({
        status: AssetStatus.FAILED,
        embedding: expect.anything()
      }), { merge: true });
    });
  });

  describe('SystemMemoryRepository Branches', () => {
    let repo: SystemMemoryRepository;

    beforeEach(() => {
      repo = new SystemMemoryRepository(mock.firestore);
    });

    it('getLayers, getExtendedMemory, getGlobalMemory should handle empty or missing system doc data gracefully', async () => {
      (repo as any).collections.system.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({
          data: () => undefined
        })
      });

      const layers = await repo.getLayers();
      expect(layers).toHaveLength(3);
      expect(layers[1].lastUpdated).toBe('System Deploy');

      const ext = await repo.getExtendedMemory();
      expect(ext.content).toBe('');

      const global = await repo.getGlobalMemory();
      expect(global.content).toBe('');
    });
  });

  describe('CopilotUseCase Branches', () => {
    let copilot: CopilotUseCase;
    let timelineRepo: any;
    let usersRepo: any;
    let assetsRepo: any;
    let memoryRepo: any;

    beforeEach(() => {
      timelineRepo = {
        getMetrics: jest.fn().mockResolvedValue({ followers: 100, followersTrend: 5, engagementRate: 4.5, dailyActiveUsers: 50, apiCalls: 1000 }),
        getPosts: jest.fn().mockResolvedValue({ data: [{ id: 'p1', impressions: 300, snippet: 'Top post' }] })
      };
      usersRepo = {
        getAll: jest.fn().mockResolvedValue({ data: [{ handle: '@alice', interactions: 10, status: 'ACTIVE' }] })
      };
      assetsRepo = {
        getAll: jest.fn().mockResolvedValue([{ id: 'a1', status: 'FAILED', filename: 'failed_asset.png' }])
      };
      memoryRepo = {
        getLayers: jest.fn().mockResolvedValue([
          { level: 0, name: 'Core Persona' },
          { level: 1, name: 'Extended Persona' }
        ])
      };
      copilot = new CopilotUseCase(timelineRepo, usersRepo, assetsRepo, memoryRepo);
    });

    it('processChat should handle alternating history with multiple consecutive user/model roles', async () => {
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          thought: 'Summary prepared with clear insights for Master.',
          reply: 'Here is the analysis!',
          actionRequired: null,
          suggestionChips: ['Good']
        })
      });

      const res = await copilot.processChat({
        message: 'What are our top posts and users?',
        currentContext: 'Posts & Users',
        history: [
          { role: 'user', text: 'Hi' },
          { role: 'user', text: 'Second question' },
          { role: 'model', text: 'Answer 1' },
          { role: 'model', text: 'Answer 2' }
        ],
        language: 'en'
      });

      expect(res.thought).toBe('Summary prepared with clear insights for Master.');
      expect(res.reply).toBe('Here is the analysis!');
      expect(mockGenerateContent).toHaveBeenCalled();
    });

    it('processChat should handle tool calling with propose_destructive_action and final synthesis', async () => {
      usersRepo.getAll.mockResolvedValueOnce({
        data: [{ id: 'spammer_user', username: 'spammer_user', name: 'Spammer User', interactions: 1, status: 'ACTIVE' }],
      });
      // 1. Tool call turn
      mockGenerateContent.mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'propose_destructive_action',
            args: { actionType: 'BLOCK_USER', targetId: '@spammer_user' }
          }
        ],
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ functionCall: { name: 'propose_destructive_action', args: { actionType: 'BLOCK_USER', targetId: '@spammer_user' } } }]
            }
          }
        ]
      });

      // 2. Final response turn
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          thought: 'スパマー対策の承認カードをちゃんと確認してもらいましょ。',
          reply: 'ユーザー @spammer_user をブロックする承認カードを用意したわよ！',
          suggestionChips: ['承認する', 'キャンセル']
        })
      });

      const resBlock = await copilot.processChat({
        message: '@spammer_user をブロックして',
        language: 'ja'
      });
      expect(resBlock.actionRequired?.type).toBe('BLOCK_USER');
      expect(resBlock.actionRequired?.payload).toEqual(expect.objectContaining({ userId: 'spammer_user', handle: '@spammer_user' }));
    });

    it('processChat should gather telemetry when asking about system memory and dreaming', async () => {
      mockGenerateContent.mockResolvedValueOnce({
        text: JSON.stringify({
          reply: 'Memory layers and telemetry gathered successfully.',
          actionRequired: null,
          suggestionChips: []
        })
      });
      const resMemory = await copilot.processChat({
        message: 'Show me system memory status and layers',
        currentContext: 'System Memory',
        language: 'en'
      });
      expect(resMemory.reply).toBeDefined();
    });

    it('processChat should return transparent communication error when Gemini fails', async () => {
      mockGenerateContent.mockRejectedValueOnce(new Error('Network timeout'));
      const res = await copilot.processChat({
        message: 'Can you help?',
        language: 'en'
      });
      expect(res.reply).toContain('A communication error occurred and no response could be received from the AI model');
      expect(res.actionRequired).toBeNull();
      expect(res.suggestionChips).toEqual(['Retry', 'Refresh page']);
    });

    it('processChat should return Japanese communication error when Gemini fails in Japanese', async () => {
      mockGenerateContent.mockRejectedValueOnce(new Error('500 Internal Error'));
      const res = await copilot.processChat({
        message: '手伝って',
        language: 'ja'
      });
      expect(res.reply).toContain('通信エラーが発生しました。現在AIモデルから応答がありません');
      expect(res.actionRequired).toBeNull();
      expect(res.suggestionChips).toEqual(['もう一度試す', 'ページを再読み込み']);
    });

    it('processChat should test unconfigured notification in Japanese and English', async () => {
      (copilot as any).ai = null;

      const resAssetJa = await copilot.processChat({
        message: '画像アセットを見せて',
        currentContext: 'Assets Library',
        language: 'ja'
      });
      expect(resAssetJa.reply).toContain('AIモデルの接続キーが設定されていません');
      expect(resAssetJa.actionRequired).toBeNull();

      const resEn = await copilot.processChat({
        message: 'Show me assets',
        currentContext: 'Assets Library',
        language: 'en'
      });
      expect(resEn.reply).toContain('AI model connection key is not configured.');
      expect(resEn.actionRequired).toBeNull();
    });
  });

  describe('AssetsUseCase & ConfigController Branches', () => {
    it('AssetsUseCase uploadAssets and regenerateCaptions with Gemini Vision and Embedding branches', async () => {
      const { AssetsUseCase } = require('../../src/features/assets/usecase');
      const assetsRepo = {
        create: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockImplementation((a) => Promise.resolve(a)),
        getAll: jest.fn().mockResolvedValue([{ id: 'img_test', filename: 'test.jpg', useCount: 1, caption: '' }]),
        getById: jest.fn().mockResolvedValue({ id: 'img_test', filename: 'test.jpg', useCount: 1, caption: '' }),
        update: jest.fn().mockResolvedValue(undefined)
      } as any;

      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            save: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn().mockResolvedValue(undefined),
            exists: jest.fn().mockResolvedValue([true]),
            download: jest.fn().mockResolvedValue([Buffer.from('mock-png-data')]),
            getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/png' }]),
          }),
        }),
      } as any;

      const assetsUseCase = new AssetsUseCase(assetsRepo, mockStorage);

      const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const validEmbedding = Array.from({ length: 768 }, (_, i) => (i + 1) * 0.001);

      // 1. Successful Vision analysis & Embedding
      mockGenerateContent.mockResolvedValueOnce({ text: '綺麗なアニメイラスト' });
      mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: validEmbedding }] });

      const uploadRes = await assetsUseCase.uploadImages([
        {
          originalname: 'test.png',
          mimetype: 'image/png',
          buffer: pngBuffer
        }
      ]);

      expect(uploadRes[0].caption).toBe('綺麗なアニメイラスト');
      expect(uploadRes[0].status).toBe(AssetStatus.SUCCESS);

      // 2. Vision returns empty caption (FAILED)
      mockGenerateContent.mockResolvedValueOnce({ text: '' });
      const emptyCapRes = await assetsUseCase.uploadImages([
        {
          originalname: 'empty.png',
          mimetype: 'image/png',
          buffer: pngBuffer
        }
      ]);
      expect(emptyCapRes[0].status).toBe(AssetStatus.FAILED);

      // 3. Vision throws error (FAILED)
      mockGenerateContent.mockRejectedValueOnce(new Error('Vision error'));
      const errRes = await assetsUseCase.uploadImages([
        {
          originalname: 'error.png',
          mimetype: 'image/png',
          buffer: pngBuffer
        }
      ]);
      expect(errRes[0].status).toBe(AssetStatus.FAILED);

      // 4. Regenerate caption with Gemini AI and embedding failure handling (with image binary)
      jest.spyOn(assetsUseCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: pngBuffer,
        contentType: 'image/png'
      });
      mockGenerateContent.mockResolvedValueOnce({ text: '再生成キャプション' });
      mockEmbedContent.mockRejectedValueOnce(new Error('Embedding fail'));

      await assetsUseCase.regenerateCaptions(['img_test']);
      expect(assetsRepo.update).toHaveBeenCalledWith('img_test', expect.objectContaining({
        caption: '再生成キャプション',
        status: AssetStatus.FAILED
      }));

      // 4b. Regenerate caption when image binary is null (fails fast without text-only fallback)
      jest.spyOn(assetsUseCase, 'getAssetBinary').mockResolvedValueOnce(null);
      await expect(assetsUseCase.regenerateCaptions(['img_test'])).rejects.toThrow('Image binary unavailable for asset img_test');

      // 4c. Regenerate caption when image binary has unsupported magic bytes (fails fast)
      jest.spyOn(assetsUseCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: Buffer.from('mock-png-binary'),
        contentType: '   '
      });
      await expect(assetsUseCase.regenerateCaptions(['img_test'])).rejects.toThrow('Image binary has unsupported MIME format for asset img_test');

      // 5. Regenerate caption with empty response (rejects with error)
      jest.spyOn(assetsUseCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: pngBuffer,
        contentType: 'image/png'
      });
      mockGenerateContent.mockResolvedValueOnce({ text: '' });
      await expect(assetsUseCase.regenerateCaptions(['img_test'])).rejects.toThrow('Gemini Vision returned empty caption');

      // 6. Regenerate caption with error throw (propagates error without fallback)
      jest.spyOn(assetsUseCase, 'getAssetBinary').mockResolvedValueOnce({
        buffer: pngBuffer,
        contentType: 'image/png'
      });
      mockGenerateContent.mockRejectedValueOnce(new Error('Regen error'));
      await expect(assetsUseCase.regenerateCaptions(['img_test'])).rejects.toThrow('Regen error');

      // 7. getAssetBinary branches
      // A. Invalid ID
      expect(await assetsUseCase.getAssetBinary('../secret.png')).toBeNull();
      expect(await assetsUseCase.getAssetBinary('')).toBeNull();

      // B. Cached thumbnail hit
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockResolvedValue([true]),
            download: jest.fn().mockResolvedValue([Buffer.from('cached-thumb')]),
            save: jest.fn().mockResolvedValue([])
          })
        })
      };
      const cachedThumbRes = await assetsUseCase.getAssetBinary('cached_1', 'thumbnail');
      expect(cachedThumbRes?.contentType).toBe('image/webp');
      expect(cachedThumbRes?.buffer.toString()).toBe('cached-thumb');

      // In-memory cache hit on second call
      const memoryThumbRes = await assetsUseCase.getAssetBinary('cached_1', 'thumbnail');
      expect(memoryThumbRes?.contentType).toBe('image/webp');

      // C. Doc with gs:// url (PNG)
      assetsRepo.getRawDoc = jest.fn().mockResolvedValueOnce({
        url: 'gs://rebecca-ai-gal-images/images/valid.png'
      });
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockResolvedValue([true]),
            download: jest.fn().mockResolvedValue([Buffer.from('png-bytes')]),
            getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/png' }])
          }),
          getFiles: jest.fn().mockResolvedValue([[]])
        })
      };
      const gsRes = await assetsUseCase.getAssetBinary('valid.png');
      expect(gsRes?.contentType).toBe('image/png');

      // D. Conventional path exists (JPEG)
      assetsRepo.getRawDoc = jest.fn().mockResolvedValueOnce(null);
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockResolvedValue([true]),
            download: jest.fn().mockResolvedValue([Buffer.from('jpeg-bytes')]),
            getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/jpeg' }])
          }),
          getFiles: jest.fn().mockResolvedValue([[]])
        })
      };
      const convRes = await assetsUseCase.getAssetBinary('conv_test');
      expect(convRes?.contentType).toBe('image/jpeg');

      // E. Prefix search in media_assets
      assetsRepo.getRawDoc = jest.fn().mockResolvedValueOnce(null);
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockResolvedValue([false])
          }),
          getFiles: jest.fn()
            .mockResolvedValueOnce([[{ name: 'media_assets/prefix_123.png', download: jest.fn().mockResolvedValue([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])]) }]])
            .mockResolvedValueOnce([[]])
        })
      };
      const prefixRes = await assetsUseCase.getAssetBinary('prefix_123');
      expect(prefixRes?.contentType).toBe('image/png');

      // F. Base64 data URI
      assetsRepo.getRawDoc = jest.fn().mockResolvedValueOnce({
        url: 'data:image/webp;base64,dGVzdA=='
      });
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockResolvedValue([false])
          }),
          getFiles: jest.fn().mockResolvedValue([[]])
        })
      };
      const b64Res = await assetsUseCase.getAssetBinary('b64_test');
      expect(b64Res?.contentType).toBe('image/webp');
    });

    it('ConfigController branches with all custom environment variables', () => {
      const { ConfigController } = require('../../src/features/config/controller');
      const configController = new ConfigController();

      delete process.env.GCP_PROJECT_ID;
      delete process.env.PUBLIC_SITE_URL;
      process.env.NODE_ENV = 'development';
      process.env.FIREBASE_AUTH_DOMAIN = 'custom-auth.domain.com';
      process.env.FIREBASE_STORAGE_BUCKET = 'custom-storage.bucket.com';
      process.env.FIREBASE_MESSAGING_SENDER_ID = '12345678';
      process.env.FIREBASE_WEB_APP_ID = 'app:1:123';
      process.env.FIREBASE_WEB_API_KEY = 'CUSTOM_API_KEY';

      const req = {} as Request;
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;

      configController.getConfig(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        firebase: {
          apiKey: 'CUSTOM_API_KEY',
          authDomain: 'custom-auth.domain.com',
          projectId: 'rebecca-ai-gal',
          storageBucket: 'custom-storage.bucket.com',
          messagingSenderId: '12345678',
          appId: 'app:1:123'
        },
        apiUrl: '/api/v1',
        appTimezone: 'Asia/Tokyo',
        version: expect.any(String),
        publicSiteUrl: 'https://rebecca-ai.net',
        production: false,
        useEmulators: true,
        persona: {
          id: 'rebecca',
          displayName: 'レベッカ',
          englishName: 'Rebecca',
          adminTitle: 'REBECCA AI CORE ADMIN',
          brandName: 'Rebecca AI',
          avatarUrl: 'rebecca_icon.png',
        },
      });
    });

    it('SystemMemoryRepository.triggerDreaming branches', async () => {
      const memoryRepo = new SystemMemoryRepository(mock.firestore as any);

      // Branch 1: Emulator / non-production
      process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
      await expect(memoryRepo.triggerDreaming()).resolves.toBeUndefined();

      delete process.env.FIRESTORE_EMULATOR_HOST;
    });

    it('AssetsUseCase on-demand Photon thumbnail generation and LRU cache eviction', async () => {
      const { AssetsUseCase } = require('../../src/features/assets/usecase');
      const assetsRepo = {
        getRawDoc: jest.fn().mockResolvedValue({ url: 'gs://rebecca-ai-gal-images/images/test_thumb.png' })
      } as any;

      // 1x1 valid PNG base64 for Photon resize
      const validPngBuffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      const mockFile = {
        exists: jest.fn().mockResolvedValue([true]),
        download: jest.fn().mockResolvedValue([validPngBuffer]),
        getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/png' }]),
        save: jest.fn().mockResolvedValue([])
      };

      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue(mockFile)
        })
      } as any;

      const assetsUseCase = new AssetsUseCase(assetsRepo, mockStorage);

      // 1. On-demand thumbnail generation with Photon
      const generatedThumb = await assetsUseCase.getAssetBinary('test_thumb.png', 'thumbnail');
      expect(generatedThumb).not.toBeNull();
      expect(generatedThumb?.contentType).toBe('image/webp');

      // 2. Thumbnail generation failure fallback to original
      const invalidBuffer = Buffer.from('invalid-non-image-data');
      (assetsUseCase as any).storage.bucket().file().download = jest.fn().mockResolvedValue([invalidBuffer]);
      (assetsUseCase as any).thumbnailMemoryCache = new (assetsUseCase as any).thumbnailMemoryCache.constructor(2);

      const fallbackThumb = await assetsUseCase.getAssetBinary('corrupt.png', 'thumbnail');
      expect(fallbackThumb?.buffer).toEqual(invalidBuffer);

      // 3. LRU Cache eviction testing (capacity = 2)
      const cache = (assetsUseCase as any).thumbnailMemoryCache;
      cache.set('key1', { buffer: Buffer.from('1'), contentType: 'image/png' });
      cache.set('key2', { buffer: Buffer.from('2'), contentType: 'image/png' });
      cache.set('key3', { buffer: Buffer.from('3'), contentType: 'image/png' }); // evicts key1
      expect(cache.get('key1')).toBeUndefined();
      expect(cache.get('key2')).toBeDefined();
      expect(cache.get('key3')).toBeDefined();

      // Refresh key2 and insert key4 -> should evict key3
      cache.get('key2');
      cache.set('key4', { buffer: Buffer.from('4'), contentType: 'image/png' });
      expect(cache.get('key3')).toBeUndefined();
      expect(cache.get('key2')).toBeDefined();
    });

    it('TimelineRepository edge cases for periods, metrics count, and post deletion', async () => {
      const timelineRepo = new TimelineRepository(mock.firestore as any);

      // 1. getMetrics for monthly and yearly
      (timelineRepo as any).collections.processedFollowers.count = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({
          data: () => ({ count: 500 })
        })
      });

      const monthlyMetrics = await timelineRepo.getMetrics('monthly');
      expect(monthlyMetrics.followers).toBe(500);
      expect(monthlyMetrics.followersHistory).toEqual(new Array(30).fill(0));

      const yearlyMetrics = await timelineRepo.getMetrics('yearly');
      expect(yearlyMetrics.followers).toBe(500);
      expect(yearlyMetrics.followersHistory).toEqual(new Array(12).fill(0));

      // 2. getPosts with sorting by time, created_at, impressions, and status
      const mockTimelineDocs = [
        {
          id: 'p_1',
          data: () => ({
            timestamp: '2026-08-01T00:00:00Z',
            text: 'First post',
            impressions: 100,
            status: 'SUCCESS',
            mediaUrls: ['gs://rebecca-ai-gal-images/images/p1.jpg']
          })
        },
        {
          id: 'p_2',
          data: () => ({
            timestamp: '2026-08-02T00:00:00Z',
            text: 'Second post',
            impressions: 500,
            status: 'FAILED',
            mediaUrls: ['https://cdn.example.com/external.png']
          })
        }
      ];

      (timelineRepo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({
              empty: false,
              docs: mockTimelineDocs
            })
          }),
          get: jest.fn().mockResolvedValue({
            empty: false,
            docs: mockTimelineDocs
          })
        }),
        get: jest.fn().mockResolvedValue({
          empty: false,
          docs: mockTimelineDocs
        })
      };

      const postsByTime = await timelineRepo.getPosts({ sortBy: 'created_at', sortOrder: 'asc', period: 'monthly', date: '2026-08' });
      expect(postsByTime.data[0]?.id).toBe('p_1');
      expect(postsByTime.data[0]?.mediaUrls?.[0]).toBe('/api/v1/assets/p1.jpg/image');
      expect(postsByTime.data[1]?.mediaUrls?.[0]).toBe('https://cdn.example.com/external.png');

      const postsByImpDesc = await timelineRepo.getPosts({ sortBy: 'impressions', sortOrder: 'desc', period: 'yearly', date: '2026' });
      expect(postsByImpDesc.data[0]?.id).toBe('p_2');

      // 3. deletePosts with X API deletion branch
      const mockBatchDelete = jest.fn();
      const mockBatchCommit = jest.fn().mockResolvedValue(undefined);
      (timelineRepo as any).firestore.batch = jest.fn().mockReturnValue({
        delete: mockBatchDelete,
        commit: mockBatchCommit
      });
      (timelineRepo as any).collections.timelineHistory.doc = jest.fn().mockReturnValue({ id: 'p_1' });

      await timelineRepo.deletePosts(['p_1']);
      expect(mockBatchDelete).toHaveBeenCalled();
      expect(mockBatchCommit).toHaveBeenCalled();
    });

    it('UsersRepository search query, pagination, and status branches', async () => {
      const usersRepo = new UsersRepository(mock.firestore as any);

      const mockUsers = [
        { id: '101', data: () => ({ name: 'Alice Walker', username: 'alice_w', status: 'ACTIVE', _dynamicInteractions: 20 }) },
        { id: '102', data: () => ({ name: 'Bob Smith', username: 'bob_s', status: 'MUTED', _dynamicInteractions: 10 }) },
        { id: '103', data: () => ({ name: 'Charlie', username: 'charlie_x', status: 'BLOCKED', _dynamicInteractions: 5 }) }
      ];

      (usersRepo as any).collections.users.get = jest.fn().mockResolvedValue({
        empty: false,
        docs: mockUsers
      });

      // Search by query matching username
      const searchRes = await usersRepo.getAll({ search: 'alice' });
      expect(searchRes.data).toHaveLength(1);
      expect(searchRes.data[0]?.id).toBe('101');

      // Search by query matching ID
      (usersRepo as any).collections.users.get = jest.fn().mockResolvedValue({
        empty: false,
        docs: mockUsers
      });
      const searchIdRes = await usersRepo.getAll({ search: '102' });
      expect(searchIdRes.data).toHaveLength(1);
      expect(searchIdRes.data[0]?.id).toBe('102');

      // Sort by id asc/desc
      (usersRepo as any).collections.users.get = jest.fn().mockResolvedValue({
        empty: false,
        docs: mockUsers
      });
      const sortIdRes = await usersRepo.getAll({ sortBy: 'id', sortOrder: 'desc' });
      expect(sortIdRes.data[0]?.id).toBe('103');

      // Update status with updateStatusBulk
      (usersRepo as any).collections.users.doc = jest.fn().mockReturnValue({ id: '101' });
      const mockBatchSet = jest.fn();
      const mockBatchCommit = jest.fn().mockResolvedValue(undefined);
      (usersRepo as any).firestore.batch = jest.fn().mockReturnValue({
        set: mockBatchSet,
        commit: mockBatchCommit
      });

      await usersRepo.updateStatusBulk(['101', '102'], 'ACTIVE' as any);
      expect(mockBatchSet).toHaveBeenCalledTimes(2);
      expect(mockBatchCommit).toHaveBeenCalledTimes(1);
    });

    it('CopilotUseCase autonomous fallback, safety execution, and bilingual action localization', async () => {
      const usersRepo = {
        getAll: jest.fn().mockResolvedValue({ data: [{ id: '123', name: 'User 123', username: 'u123', interactions: 5, status: 'ACTIVE' }] }),
        getById: jest.fn().mockResolvedValue(null),
        updateStatus: jest.fn().mockResolvedValue(undefined)
      } as any;
      const timelineRepo = {
        getPosts: jest.fn().mockResolvedValue({ data: [{ id: 'post_abc', impressions: 42, snippet: 'Hello', time: '2026-11-10T00:00:00Z' }] }),
        getMetrics: jest.fn().mockResolvedValue({ followers: 100 }),
        deletePosts: jest.fn().mockResolvedValue(undefined)
      } as any;
      const assetsRepo = {
        getAll: jest.fn().mockResolvedValue([{ id: 'a1', status: 'FAILED' }]),
        getPaginated: jest.fn().mockResolvedValue({ data: [{ id: 'a1', filename: 'failed.png', status: 'FAILED', url: '/img' }] }),
        findByVector: jest.fn().mockResolvedValue([])
      } as any;
      const memoryRepo = {
        getMemoryLayers: jest.fn().mockResolvedValue([]),
        triggerDreaming: jest.fn().mockResolvedValue(undefined)
      } as any;

      const copilot = new CopilotUseCase(timelineRepo, usersRepo, assetsRepo, memoryRepo);
      (copilot as any).ai = null;

      // 1. ProcessChat with asset inquiry in EN and JA
      const resEnAssets = await copilot.processChat({
        message: 'Show me latest assets',
        history: [],
        currentContext: 'Assets Library',
        language: 'en'
      });
      expect(resEnAssets.reply).toContain('AI model connection key is not configured.');
      expect(resEnAssets.actionRequired).toBeNull();

      const resJaAssets = await copilot.processChat({
        message: '画像アセットを見せて',
        history: [],
        currentContext: 'Assets',
        language: 'ja'
      });
      expect(resJaAssets.reply).toContain('AIモデルの接続キーが設定されていません');
      expect(resJaAssets.actionRequired).toBeNull();
    });

    it('AssetsController.getImage branches with sizes, 404, and error handling', async () => {
      const { AssetsController } = require('../../src/features/assets/controller');
      const mockUseCase = {
        getAssetBinary: jest.fn()
          .mockResolvedValueOnce({ buffer: Buffer.from('thumb-webp'), contentType: 'image/webp' })
          .mockResolvedValueOnce(null)
          .mockRejectedValueOnce(new Error('Storage access failed'))
      };

      const controller = new AssetsController(mockUseCase as any);

      // Branch 1: size=thumbnail / thumb success
      const req1 = { params: { id: 'img_1.png' }, query: { size: 'thumb' } } as any;
      const res1 = {
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        send: jest.fn()
      } as any;
      await controller.getImage(req1, res1);
      expect(res1.setHeader).toHaveBeenCalledWith('Content-Type', 'image/webp');
      expect(res1.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(res1.setHeader).toHaveBeenCalledWith('Content-Security-Policy', "default-src 'none'");
      expect(res1.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=3600');
      expect(res1.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
      expect(res1.send).toHaveBeenCalledWith(Buffer.from('thumb-webp'));

      // Branch 2: Binary null -> 404
      const req2 = { params: { id: 'missing.png' }, query: {} } as any;
      const res2 = {
        status: jest.fn().mockReturnThis(),
        send: jest.fn()
      } as any;
      await controller.getImage(req2, res2);
      expect(res2.status).toHaveBeenCalledWith(404);

      // Branch 3: Error thrown -> 500
      const req3 = { params: { id: 'corrupt.png' }, query: {} } as any;
      const res3 = {
        status: jest.fn().mockReturnThis(),
        send: jest.fn()
      } as any;
      await controller.getImage(req3, res3);
      expect(res3.status).toHaveBeenCalledWith(500);
    });

    it('TimelineRepository.getMetrics with calculated API call counts from collections', async () => {
      const timelineRepo = new TimelineRepository(mock.firestore as any);

      (timelineRepo as any).collections.processedFollowers = {
        count: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            data: () => ({ count: 120 })
          })
        }),
        where: jest.fn().mockReturnValue({
          count: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ data: () => ({ count: 100 }) })
          }),
          get: jest.fn().mockResolvedValue({
            docs: [{ data: () => ({ timestamp: new Date().toISOString() }) }]
          })
        })
      };

      // Mock conversationLogs and timelineHistory queries
      (timelineRepo as any).collections.conversationLogs = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            docs: new Array(150).fill({ data: () => ({ userId: 'u', timestamp: new Date().toISOString() }) }),
            size: 150
          }),
          where: jest.fn().mockReturnValue({
            count: jest.fn().mockReturnValue({
              get: jest.fn().mockResolvedValue({ data: () => ({ count: 100 }) })
            }),
            get: jest.fn().mockResolvedValue({
              docs: new Array(100).fill({ data: () => ({ userId: 'u_prev' }) }),
              size: 100
            })
          }),
          count: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ data: () => ({ count: 100 }) })
          })
        })
      };
      (timelineRepo as any).collections.timelineHistory = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            docs: new Array(50).fill({ data: () => ({ impressions: 500, likes: 10, reposts: 5, replies: 2, timestamp: new Date().toISOString() }) }),
            size: 50
          }),
          where: jest.fn().mockReturnValue({
            count: jest.fn().mockReturnValue({
              get: jest.fn().mockResolvedValue({ data: () => ({ count: 30 }) })
            }),
            get: jest.fn().mockResolvedValue({
              docs: new Array(30).fill({ data: () => ({ impressions: 300, likes: 5, reposts: 2, replies: 1 }) }),
              size: 30
            })
          }),
          count: jest.fn().mockReturnValue({
            get: jest.fn().mockResolvedValue({ data: () => ({ count: 30 }) })
          })
        })
      };

      const metricsWeekly = await timelineRepo.getMetrics('weekly');
      expect(metricsWeekly.apiCalls).toBe(200); // 150 + 50
      expect(metricsWeekly.followers).toBe(120);
      expect(metricsWeekly.engagementRate).toBeDefined();
    });

    it('UsersRepository.getById with beforeTimestamp and limit options', async () => {
      const usersRepo = new UsersRepository(mock.firestore as any);

      const mockUserDoc = {
        exists: true,
        id: 'u_detail',
        data: () => ({
          name: 'Detailed User',
          username: 'detail_u',
          status: 'ACTIVE',
          first_seen: '2026-08-01T00:00:00Z',
          last_seen: '2026-08-20T00:00:00Z',
          coreProfile: {
            personality: 'Analytical'
          }
        })
      };

      const mockLogs = [
        {
          id: 'log_1',
          data: () => ({
            timestamp: '2026-08-10T12:00:00Z',
            userText: 'Hello Rebecca',
            aiText: 'Hi there!'
          })
        }
      ];

      (usersRepo as any).collections.users.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue(mockUserDoc)
      });
      (usersRepo as any).collections.conversationLogs = {
        where: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            empty: false,
            docs: mockLogs
          })
        })
      };

      // 1. Existing user lookup & paginated conversations (desc preserves [user, model] order per turn)
      const userDetail = await usersRepo.getById('u_detail');
      expect(userDetail).not.toBeNull();
      expect(userDetail?.username).toBe('detail_u');

      const convDesc = await usersRepo.getConversations('u_detail', { page: 1, limit: 5, sortOrder: 'desc' });
      expect(convDesc?.data).toHaveLength(2);
      expect(convDesc?.data[0].role).toBe('user');
      expect(convDesc?.data[1].role).toBe('model');

      // 2. User lookup fallback by username
      (usersRepo as any).collections.users.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ exists: false })
      });
      (usersRepo as any).collections.users.where = jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            empty: false,
            docs: [mockUserDoc]
          })
        })
      });
      const userByHandle = await usersRepo.getById('@detail_u');
      expect(userByHandle?.id).toBe('u_detail');

      // 3. User does not exist anywhere -> returns null
      (usersRepo as any).collections.users.where = jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({
            empty: true,
            docs: []
          })
        })
      });
      const userNull = await usersRepo.getById('non_existent');
      expect(userNull).toBeNull();

      // 4. User with episodicBuffer fallback
      const mockUserWithEpisodic = {
        exists: true,
        id: 'u_episodic',
        data: () => ({
          name: 'Episodic User',
          username: 'episodic_u',
          episodicBuffer: [
            { role: 'user', content: 'Remember this' },
            { role: 'assistant', content: 'I remember!' }
          ]
        })
      };
      (usersRepo as any).collections.users.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue(mockUserWithEpisodic)
      });
      (usersRepo as any).collections.conversationLogs.where = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ empty: true, docs: [] })
      });

      const userEpisodic = await usersRepo.getById('u_episodic');
      expect(userEpisodic).not.toBeNull();
      const convEpisodic = await usersRepo.getConversations('u_episodic');
      expect(convEpisodic?.data).toHaveLength(2);

      // 5. updateMemory with valid object and invalid JSON string
      const mockSet = jest.fn().mockResolvedValue(undefined);
      (usersRepo as any).collections.users.doc = jest.fn().mockReturnValue({ set: mockSet });

      await usersRepo.updateMemory('u_test', { key: 'val' });
      expect(mockSet).toHaveBeenCalledWith({ coreProfile: { key: 'val' } }, { merge: true });

      await usersRepo.updateMemory('u_test', 'invalid json string');
      // Should gracefully catch and return without throwing
    });

    it('AssetsUseCase thumbnail cache hits (memory & GCS) and null binary branches', async () => {
      const { AssetsUseCase } = require('../../src/features/assets/usecase');
      const assetsRepo = {
        getRawDoc: jest.fn().mockResolvedValue({ url: 'gs://rebecca-ai-gal-images/images/cached_thumb.png' })
      } as any;

      const mockGcsFile = {
        exists: jest.fn().mockResolvedValue([true]),
        download: jest.fn().mockResolvedValue([Buffer.from('gcs-cached-thumb')]),
        getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/png' }]),
      };
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue(mockGcsFile)
        })
      } as any;

      const assetsUseCase = new AssetsUseCase(assetsRepo, mockStorage);

      // 1. Memory cache hit
      (assetsUseCase as any).thumbnailMemoryCache.set('cached_thumb.png', {
        buffer: Buffer.from('mem-cached'),
        contentType: 'image/webp'
      });
      const memHit = await assetsUseCase.getAssetBinary('cached_thumb.png', 'thumbnail');
      expect(memHit?.buffer).toEqual(Buffer.from('mem-cached'));

      // 2. GCS thumbnail cache hit
      const gcsHit = await assetsUseCase.getAssetBinary('gcs_thumb.png', 'thumbnail');
      expect(gcsHit?.buffer).toEqual(Buffer.from('gcs-cached-thumb'));

      // 3. Null binary when asset is not found
      assetsRepo.getRawDoc = jest.fn().mockResolvedValue(null);
      (assetsUseCase as any).storage.bucket().file().exists = jest.fn().mockResolvedValue([false]);
      (assetsUseCase as any).storage.bucket().getFiles = jest.fn().mockResolvedValue([[]]);
      const notFound = await assetsUseCase.getAssetBinary('missing_all.png', 'full');
      expect(notFound).toBeNull();
    });

    it('TimelineRepository deletePosts with tweetId deletion', async () => {
      const timelineRepo = new TimelineRepository(mock.firestore as any);

      (timelineRepo as any).collections.timelineHistory.doc = jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({
          exists: true,
          data: () => ({ tweetId: 'tweet_999' })
        })
      });

      const mockBatchDelete = jest.fn();
      const mockBatchCommit = jest.fn().mockResolvedValue(undefined);
      (timelineRepo as any).firestore.batch = jest.fn().mockReturnValue({
        delete: mockBatchDelete,
        commit: mockBatchCommit
      });

      await timelineRepo.deletePosts(['p_tweet']);
      expect(mockBatchDelete).toHaveBeenCalled();
      expect(mockBatchCommit).toHaveBeenCalled();
    });

    it('SystemMemoryRepository triggerDreaming full branch coverage', async () => {
      const memoryRepo = new SystemMemoryRepository(mock.firestore as any);

      // 1. Missing botBackendUrl
      (config.services as any).botBackendUrl = '';
      await memoryRepo.triggerDreaming();

      // 2. Emulator environment
      (config.services as any).botBackendUrl = 'https://bot-service-url';
      process.env.FIRESTORE_EMULATOR_HOST = 'localhost:8080';
      await memoryRepo.triggerDreaming();
      delete process.env.FIRESTORE_EMULATOR_HOST;

      // 3. Successful OIDC request
      const mockRequest = jest.fn().mockResolvedValue({ status: 200 });
      jest.mock('google-auth-library', () => ({
        GoogleAuth: jest.fn().mockImplementation(() => ({
          getIdTokenClient: jest.fn().mockResolvedValue({ request: mockRequest })
        }))
      }), { virtual: true });
      await memoryRepo.triggerDreaming();

      // 4. Error during trigger
      (config.services as any).botBackendUrl = 'https://bot-error-url';
      await memoryRepo.triggerDreaming();
    });

    it('TimelineUseCase deletePosts edge cases', async () => {
      (config.services as any).botBackendUrl = '';
      const timelineRepo = new TimelineRepository(mock.firestore as any);
      timelineRepo.deletePosts = jest.fn().mockResolvedValue(undefined);
      const timelineUseCase = new TimelineUseCase(timelineRepo);

      // Test with empty id and id containing newlines
      await timelineUseCase.deletePosts(['id1\n\r', '']);
      expect(timelineRepo.deletePosts).toHaveBeenCalledWith(['id1\n\r', '']);
    });

    it('initializeCopilotModule without firestore', async () => {
      const { initializeCopilotModule } = await import('../../src/features/copilot');
      const router = initializeCopilotModule(undefined);
      expect(router).toBeDefined();
      expect(router.stack).toBeDefined();
    });

    it('AssetsUseCase getAssetBinary prefix search metadata branches', async () => {
      const assetsRepo = new AssetsRepository(mock.firestore as any);
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({ exists: jest.fn().mockResolvedValue([false]) }),
          getFiles: jest.fn().mockResolvedValue([[]]),
        }),
      } as any;
      const assetsUseCase = new (await import('../../src/features/assets/usecase')).AssetsUseCase(assetsRepo, mockStorage);

      assetsRepo.getRawDoc = jest.fn().mockResolvedValue({
        id: 'prefix_test_asset',
        url: 'https://storage.googleapis.com/bucket/prefix_test_asset.png',
        status: AssetStatus.SUCCESS,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      const mockFileWithMetadata = {
        name: 'media_assets/prefix_test_asset.png',
        download: jest.fn().mockResolvedValue([Buffer.from('binary-content')]),
        getMetadata: jest.fn().mockResolvedValue([{ contentType: 'image/png' }])
      };

      const mockFileWithFailingMetadata = {
        name: 'images/prefix_test_asset.jpg',
        download: jest.fn().mockResolvedValue([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])]),
        getMetadata: jest.fn().mockRejectedValue(new Error('metadata error'))
      };

      // 1. Success with metadata
      (assetsUseCase as any).storage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({ exists: jest.fn().mockResolvedValue([false]) }),
          getFiles: jest.fn().mockResolvedValue([[mockFileWithMetadata]])
        })
      };
      const result1 = await assetsUseCase.getAssetBinary('prefix_test_asset', 'full');
      expect(result1?.contentType).toBe('image/png');

      // 2. Metadata error fallback
      (assetsUseCase as any).storage.bucket = jest.fn().mockReturnValue({
        file: jest.fn().mockReturnValue({ exists: jest.fn().mockResolvedValue([false]) }),
        getFiles: jest.fn().mockResolvedValue([[mockFileWithFailingMetadata]])
      });
      const result2 = await assetsUseCase.getAssetBinary('prefix_test_asset', 'full');
      expect(result2?.contentType).toBe('image/jpeg');
    });

    it('CopilotUseCase and tools cover bilingual and parameter branches', async () => {
      const { ProposeDestructiveActionTool } = await import('../../src/features/copilot/tools/actionTool');
      const { GetFeatureGuideTool } = await import('../../src/features/copilot/tools/featureGuideTool');
      const { SearchUsersTool } = await import('../../src/features/copilot/tools/usersTool');
      const { SearchTimelinePostsTool } = await import('../../src/features/copilot/tools/postsTool');

      const actionTool = new ProposeDestructiveActionTool();
      // UNBLOCK in EN
      const unblockEn = await actionTool.execute({ actionType: 'UNBLOCK_USER', targetId: 'user1' }, { isEn: true });
      expect(unblockEn.actionRequired?.type).toBe('UNBLOCK_USER');
      expect(unblockEn.actionRequired?.title).toContain('Unblock User');

      // UNBLOCK in JA
      const unblockJa = await actionTool.execute({ actionType: 'UNBLOCK_USER', targetId: 'user1' }, { isEn: false });
      expect(unblockJa.actionRequired?.title).toContain('ブロック解除');

      // FORCE_DREAMING in EN
      const dreamEn = await actionTool.execute({ actionType: 'FORCE_DREAMING' }, { isEn: true });
      expect(dreamEn.actionRequired?.type).toBe('FORCE_DREAMING');
      expect(dreamEn.actionRequired?.title).toContain('Memory Consolidation');

      // REGENERATE_CAPTIONS in JA and EN
      const regenJa = await actionTool.execute({ actionType: 'REGENERATE_CAPTIONS' }, { isEn: false });
      expect(regenJa.actionRequired?.type).toBe('REGENERATE_CAPTIONS');
      const regenEn = await actionTool.execute({ actionType: 'REGENERATE_CAPTIONS' }, { isEn: true });
      expect(regenEn.actionRequired?.title).toContain('Caption Regeneration');

      // SYNC_POSTS & TRIGGER_REPLY in JA and EN
      const syncJa = await actionTool.execute({ actionType: 'SYNC_POSTS' }, { isEn: false });
      expect(syncJa.actionRequired?.type).toBe('SYNC_POSTS');
      const syncEn = await actionTool.execute({ actionType: 'SYNC_POSTS' }, { isEn: true });
      expect(syncEn.actionRequired?.title).toBe('Trigger Timeline Post Sync');

      const replyJa = await actionTool.execute({ actionType: 'TRIGGER_REPLY' }, { isEn: false });
      expect(replyJa.actionRequired?.type).toBe('TRIGGER_REPLY');
      const replyEn = await actionTool.execute({ actionType: 'TRIGGER_REPLY' }, { isEn: true });
      expect(replyEn.actionRequired?.title).toBe('Trigger Mentions Reply Batch');

      // Invalid action type
      const invalidAction = await actionTool.execute({ actionType: 'UNKNOWN_ACTION' as any }, { isEn: true });
      expect((invalidAction.data as any).error).toContain('Invalid action type');

      // Feature guide unknown topic fallback
      const guideTool = new GetFeatureGuideTool();
      const unknownGuide = await guideTool.execute({ topic: 'invalid_topic' as any }, { isEn: false });
      expect((unknownGuide.data as any).documentation).toBeDefined();

      // Tool unconfigured repo safety
      const userTool = new SearchUsersTool();
      const noUserRepo = await userTool.execute({}, { isEn: false });
      expect((noUserRepo.data as any).error).toContain('not configured');

      const postTool = new SearchTimelinePostsTool();
      const noPostRepo = await postTool.execute({}, { isEn: false });
      expect((noPostRepo.data as any).error).toContain('not configured');
    });
  });
});

