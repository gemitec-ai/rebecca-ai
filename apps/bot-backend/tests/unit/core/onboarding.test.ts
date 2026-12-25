import { UpstreamApiError } from '@rebecca/types';
import { StealthOnboardingUseCase } from '../../../src/features/onboarding/usecase';
import { createMockDeps } from './testUtils';

const testConfig = {
  myUserId: '123',
  targetListId: 'list_abc',
  followersPageSize: 10,
  followersMaxResults: 30,
};

describe('Stealth Onboarding Batch', () => {
    let deps: any;

    beforeEach(() => {
        jest.clearAllMocks();
        deps = createMockDeps();
    });

    it('should fetch followers and add new ones to the target list', async () => {
        // Setup mock data
        deps.xApi.getFollowers.mockResolvedValue({
            data: [
                { id: 'user1', username: 'john' },
                { id: 'user2', username: 'jane' } // user2 already processed
            ]
        });

        deps.socialRepo.hasProcessedFollower.mockImplementation(async (id: string) => {
            return id === 'user2';
        });

        deps.xApi.addListMember.mockResolvedValue(true);

        // Execute
        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        // Verify
        expect(result.status).toBe('success');
        expect(result.processed).toBe(1);

        expect(deps.socialRepo.hasProcessedFollower).toHaveBeenCalledTimes(2);
        
        // user1 should be added and marked
        expect(deps.xApi.addListMember).toHaveBeenCalledWith('list_abc', 'user1');
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user1', 'ADDED');
        
        // user2 should be skipped
        expect(deps.xApi.addListMember).not.toHaveBeenCalledWith('list_abc', 'user2');
        expect(deps.socialRepo.markFollowerProcessed).not.toHaveBeenCalledWith('user2', 'ADDED');
    });

    it('should skip adding follower to list if follower is blocked by admin', async () => {
        deps.xApi.getFollowers.mockResolvedValue({
            data: [
                { id: 'blocked_user', username: 'badactor' }
            ]
        });
        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.userRepo.getUserDoc.mockResolvedValue({ status: 'BLOCKED' });

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(0);
        expect(deps.xApi.addListMember).not.toHaveBeenCalled();
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('blocked_user', 'REJECTED');
    });

    it('should return successfully with 0 processed if there are no followers', async () => {
        deps.xApi.getFollowers.mockResolvedValue({ data: [] });

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(0);
        expect(deps.xApi.addListMember).not.toHaveBeenCalled();
    });
    it('should return failed if myUserId is not set', async () => {
        const result = await new StealthOnboardingUseCase(deps, { ...testConfig, myUserId: '' }).execute();
        expect(result.status).toBe('failed');
    });

    it('should skip list additions and record followers as SKIPPED when targetListId is omitted', async () => {
        deps.xApi.getFollowers.mockResolvedValue({
            data: [
                { id: 'user_new', username: 'alice' },
                { id: 'user_blocked', username: 'mallory' },
            ],
        });
        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.userRepo.getUserDoc.mockImplementation(async (id: string) =>
            id === 'user_blocked' ? { status: 'BLOCKED' } : { status: 'ACTIVE' },
        );
        deps.socialRepo.getProcessedFollowersCount.mockResolvedValue(42);

        const result = await new StealthOnboardingUseCase(deps, {
            ...testConfig,
            targetListId: undefined,
        }).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1);
        expect(deps.socialRepo.getFailedFollowers).not.toHaveBeenCalled();
        expect(deps.xApi.addListMember).not.toHaveBeenCalled();
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_new', 'SKIPPED');
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_blocked', 'REJECTED');
        expect(deps.socialRepo.updateTotalFollowers).toHaveBeenCalledWith(42);
    });

    it('should also treat blank targetListId as optional and skip list API calls', async () => {
        deps.xApi.getFollowers.mockResolvedValue({
            data: [{ id: 'user_blank_cfg', username: 'bob' }],
        });
        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);

        const result = await new StealthOnboardingUseCase(deps, {
            ...testConfig,
            targetListId: '   ',
        }).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1);
        expect(deps.socialRepo.getFailedFollowers).not.toHaveBeenCalled();
        expect(deps.xApi.addListMember).not.toHaveBeenCalled();
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_blank_cfg', 'SKIPPED');
    });

    it('should mark follower as FAILED if addListMember fails', async () => {
        deps.xApi.getFollowers.mockResolvedValue({ data: [{ id: 'user3', username: 'smith' }] });
        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.xApi.addListMember.mockResolvedValue(false); // fails!

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.processed).toBe(0);
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user3', 'FAILED');
    });

    it('should paginate with nextToken, skip processed followers in mixed batch, and stop when an entire batch is already processed', async () => {
        // Page 1: 1 new user, 1 already processed user -> batch has new user, proceeds with nextToken
        deps.xApi.getFollowers.mockResolvedValueOnce({
            data: [
                { id: 'user_p1_old', username: 'p1_old' },
                { id: 'user_p1_new', username: 'p1_new' }
            ],
            meta: { nextToken: 'next_page_token' }
        });
        // Page 2: 2 already processed users -> batch has NO new user, stops pagination!
        deps.xApi.getFollowers.mockResolvedValueOnce({
            data: [
                { id: 'user_p2_old1', username: 'p2_old1' },
                { id: 'user_p2_old2', username: 'p2_old2' }
            ],
            meta: { nextToken: 'should_not_reach_token' }
        });

        deps.socialRepo.hasProcessedFollower.mockImplementation(async (id: string) => {
            return id !== 'user_p1_new';
        });
        deps.xApi.addListMember.mockResolvedValue(true);
        deps.socialRepo.getProcessedFollowersCount.mockResolvedValue(10);

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1); // only user_p1_new
        expect(deps.xApi.getFollowers).toHaveBeenCalledTimes(2);
        expect(deps.xApi.getFollowers).toHaveBeenNthCalledWith(2, '123', 'next_page_token', 10);
        expect(deps.xApi.addListMember).toHaveBeenCalledWith('list_abc', 'user_p1_new');
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_p1_new', 'ADDED');
        expect(deps.socialRepo.updateTotalFollowers).toHaveBeenCalledWith(10);
    });

    it('should mark follower as REJECTED when addListMember throws 403 Forbidden', async () => {
        deps.xApi.getFollowers.mockResolvedValueOnce({
            data: [
                { id: 'user_403', username: 'forbidden_user' },
                { id: 'user_ok', username: 'ok_user' }
            ]
        });

        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.xApi.addListMember.mockImplementation(async (_listId: string, userId: string) => {
            if (userId === 'user_403') {
                throw new UpstreamApiError('You are not allowed to add members to this List.', 403);
            }
            return true;
        });

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1); // user_ok succeeded
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_403', 'REJECTED');
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_ok', 'ADDED');
    });

    it('should mark follower as FAILED when addListMember throws a transient error (e.g. 429)', async () => {
        deps.xApi.getFollowers.mockResolvedValueOnce({
            data: [
                { id: 'user_429', username: 'rate_limited_user' }
            ]
        });

        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.xApi.addListMember.mockRejectedValue(new UpstreamApiError('Too Many Requests', 429));

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(0);
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_429', 'FAILED');
    });

    it('should execute self-healing retries for previously FAILED followers at start of batch', async () => {
        deps.socialRepo.getFailedFollowers.mockResolvedValueOnce([
            { userId: 'failed_retry_ok', timestamp: '2026-09-01T00:00:00Z', listStatus: 'FAILED' },
            { userId: 'failed_retry_403', timestamp: '2026-09-01T00:00:00Z', listStatus: 'FAILED' }
        ]);

        deps.xApi.addListMember.mockImplementation(async (_listId: string, userId: string) => {
            if (userId === 'failed_retry_403') {
                throw new UpstreamApiError('Forbidden', 403);
            }
            return true;
        });

        deps.xApi.getFollowers.mockResolvedValueOnce({ data: [] });

        const result = await new StealthOnboardingUseCase(deps, testConfig).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1); // 1 retried user succeeded
        expect(deps.socialRepo.updateFollowerListStatus).toHaveBeenCalledWith('failed_retry_ok', 'ADDED');
        expect(deps.socialRepo.updateFollowerListStatus).toHaveBeenCalledWith('failed_retry_403', 'REJECTED');
    });

    it('should enforce hard limit when total fetched followers reach maxResults', async () => {
        // Mock 10 followers per page
        const page1Data = Array.from({ length: 10 }, (_, i) => ({ id: `user_p1_${i}`, username: `p1_${i}` }));
        const page2Data = Array.from({ length: 10 }, (_, i) => ({ id: `user_p2_${i}`, username: `p2_${i}` }));

        deps.xApi.getFollowers.mockResolvedValueOnce({ data: page1Data, meta: { nextToken: 'token_2' } });
        deps.xApi.getFollowers.mockResolvedValueOnce({ data: page2Data, meta: { nextToken: 'token_3' } });

        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.xApi.addListMember.mockResolvedValue(true);

        const result = await new StealthOnboardingUseCase(deps, {
            ...testConfig,
            followersMaxResults: 15,
            followersPageSize: 10,
        }).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(15); // stopped at 15 exactly
        expect(deps.xApi.getFollowers).toHaveBeenCalledTimes(2);
    });

    it('should stop pagination gracefully with partial progress when X API returns 429 on a subsequent page', async () => {
        deps.xApi.getFollowers
            .mockResolvedValueOnce({
                data: [{ id: 'user_p1_1', username: 'p1_1' }],
                meta: { nextToken: 'token_page_2' },
            })
            .mockRejectedValueOnce(new UpstreamApiError('Too Many Requests', 429));

        deps.socialRepo.hasProcessedFollower.mockResolvedValue(false);
        deps.socialRepo.getProcessedFollowersCount.mockResolvedValue(20);

        const result = await new StealthOnboardingUseCase(deps, {
            ...testConfig,
            targetListId: undefined,
        }).execute();

        expect(result.status).toBe('success');
        expect(result.processed).toBe(1);
        expect(deps.socialRepo.markFollowerProcessed).toHaveBeenCalledWith('user_p1_1', 'SKIPPED');
        expect(deps.socialRepo.updateTotalFollowers).toHaveBeenCalledWith(20);
    });

    it('should throw error if underlying api throws', async () => {
        deps.xApi.getFollowers.mockRejectedValue(new Error('api error'));
        await expect(new StealthOnboardingUseCase(deps, testConfig).execute()).rejects.toThrow('api error');
    });
});
