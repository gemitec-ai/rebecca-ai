import type { CloudTasksClient } from '@google-cloud/tasks';
import {
  CloudTasksService,
  resolvePrimaryServiceAccountEmail,
  type CloudTasksConfig,
} from '../../src/services/tasks';

describe('CloudTasksService', () => {
  const mockCreateTask = jest.fn();
  const mockQueuePath = jest.fn();
  const mockClient = {
    createTask: mockCreateTask,
    queuePath: mockQueuePath,
  } as unknown as CloudTasksClient;

  const baseConfig: CloudTasksConfig = {
    projectId: 'test-project',
    location: 'test-location',
    queueName: 'test-queue',
    workerUrl: 'http://test-url',
    serviceAccountEmail: 'sa@example.iam.gserviceaccount.com',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockQueuePath.mockReturnValue('mock/queue/path');
  });

  it('should throw Error if required config is missing', async () => {
    const service = new CloudTasksService({ ...baseConfig, projectId: '' }, mockClient);
    await expect(service.enqueueReplyTask({ test: 'payload' })).rejects.toThrow(
      'Cloud Tasks configuration missing',
    );
  });

  it('should create reply task without delay and attach configured serviceAccountEmail', async () => {
    mockCreateTask.mockResolvedValue([{ name: 'real_task_id' }]);
    const service = new CloudTasksService(baseConfig, mockClient);
    const result = await service.enqueueReplyTask({ test: 'payload' });
    expect(result).toEqual({ name: 'real_task_id' });
    const callArgs = mockCreateTask.mock.calls[0][0];
    expect(callArgs.task.scheduleTime).toBeUndefined();
    expect(callArgs.task.httpRequest.url).toBe('http://test-url/worker/reply');
    expect(callArgs.task.httpRequest.oidcToken.serviceAccountEmail).toBe(
      'sa@example.iam.gserviceaccount.com',
    );
  });

  it('should omit serviceAccountEmail when not configured instead of guessing appspot address', async () => {
    mockCreateTask.mockResolvedValue([{ name: 'real_task_id' }]);
    const service = new CloudTasksService({ ...baseConfig, serviceAccountEmail: undefined }, mockClient);
    await service.enqueueReplyTask({ test: 'payload' });
    const callArgs = mockCreateTask.mock.calls[0][0];
    expect(callArgs.task.httpRequest.oidcToken).not.toHaveProperty('serviceAccountEmail');
  });

  it('should attach only the first trimmed email from a comma-separated allowlist for reply tasks', async () => {
    mockCreateTask.mockResolvedValue([{ name: 'allowlist_task_id' }]);
    const service = new CloudTasksService(
      {
        ...baseConfig,
        serviceAccountEmail:
          ' rebecca-bot-sa@example.iam.gserviceaccount.com , rebecca-dashboard-sa@example.iam.gserviceaccount.com , scheduler@example.iam.gserviceaccount.com ',
      },
      mockClient,
    );
    await service.enqueueReplyTask({ test: 'payload' });
    const callArgs = mockCreateTask.mock.calls[0][0];
    expect(callArgs.task.httpRequest.oidcToken.serviceAccountEmail).toBe(
      'rebecca-bot-sa@example.iam.gserviceaccount.com',
    );
  });

  it('should omit serviceAccountEmail when allowlist contains only whitespace or commas', async () => {
    mockCreateTask.mockResolvedValue([{ name: 'empty_allowlist_task_id' }]);
    const service = new CloudTasksService(
      { ...baseConfig, serviceAccountEmail: ' , ,   , ' },
      mockClient,
    );
    await service.enqueueReplyTask({ test: 'payload' });
    const callArgs = mockCreateTask.mock.calls[0][0];
    expect(callArgs.task.httpRequest.oidcToken).not.toHaveProperty('serviceAccountEmail');
  });

  it('should create reply task with delay', async () => {
    mockCreateTask.mockResolvedValue([{ name: 'delayed_task_id' }]);
    const service = new CloudTasksService(baseConfig, mockClient);
    const result = await service.enqueueReplyTask({ test: 'payload' }, 60);
    expect(result).toEqual({ name: 'delayed_task_id' });
    const callArgs = mockCreateTask.mock.calls[0][0];
    expect(callArgs.task.scheduleTime).toBeDefined();
    expect(callArgs.task.scheduleTime.seconds).toBeGreaterThan(Date.now() / 1000);
  });

  it('should propagate errors if createTask fails', async () => {
    mockCreateTask.mockRejectedValue(new Error('Task Error'));
    const service = new CloudTasksService(baseConfig, mockClient);
    await expect(service.enqueueReplyTask({ test: 'payload' })).rejects.toThrow('Task Error');
  });

  describe('enqueueSupportTask', () => {
    it('should throw Error if config is missing', async () => {
      const service = new CloudTasksService({ ...baseConfig, projectId: '' }, mockClient);
      await expect(service.enqueueSupportTask({ transactionId: 'tx_123' })).rejects.toThrow(
        'Cloud Tasks configuration missing',
      );
    });

    it('should create support task without delay', async () => {
      mockCreateTask.mockResolvedValue([{ name: 'support_task_id' }]);
      const service = new CloudTasksService(baseConfig, mockClient);
      const result = await service.enqueueSupportTask({ transactionId: 'tx_123' });
      expect(result).toEqual({ name: 'support_task_id' });
      const callArgs = mockCreateTask.mock.calls[0][0];
      expect(callArgs.task.scheduleTime).toBeUndefined();
      expect(callArgs.task.httpRequest.url).toBe('http://test-url/worker/support-post');
    });

    it('should create support task with delay', async () => {
      mockCreateTask.mockResolvedValue([{ name: 'support_delayed_id' }]);
      const service = new CloudTasksService(baseConfig, mockClient);
      const result = await service.enqueueSupportTask({ transactionId: 'tx_123' }, 30);
      expect(result).toEqual({ name: 'support_delayed_id' });
      expect(mockCreateTask.mock.calls[0][0].task.scheduleTime).toBeDefined();
    });

    it('should attach only the first trimmed email from a comma-separated allowlist for support tasks', async () => {
      mockCreateTask.mockResolvedValue([{ name: 'support_allowlist_task_id' }]);
      const service = new CloudTasksService(
        {
          ...baseConfig,
          serviceAccountEmail:
            ' , primary@example.iam.gserviceaccount.com , secondary@example.iam.gserviceaccount.com',
        },
        mockClient,
      );
      await service.enqueueSupportTask({ transactionId: 'tx_123' });
      const callArgs = mockCreateTask.mock.calls[0][0];
      expect(callArgs.task.httpRequest.oidcToken.serviceAccountEmail).toBe(
        'primary@example.iam.gserviceaccount.com',
      );
    });

    it('should propagate errors if createTask fails for support task', async () => {
      mockCreateTask.mockRejectedValue(new Error('Cloud Tasks Failed'));
      const service = new CloudTasksService(baseConfig, mockClient);
      await expect(service.enqueueSupportTask({ transactionId: 'tx_123' })).rejects.toThrow(
        'Cloud Tasks Failed',
      );
    });
  });
});

describe('resolvePrimaryServiceAccountEmail', () => {
  it('returns undefined for undefined, empty, whitespace-only, or comma-only inputs', () => {
    expect(resolvePrimaryServiceAccountEmail(undefined)).toBeUndefined();
    expect(resolvePrimaryServiceAccountEmail('')).toBeUndefined();
    expect(resolvePrimaryServiceAccountEmail('   ')).toBeUndefined();
    expect(resolvePrimaryServiceAccountEmail(' , , ')).toBeUndefined();
  });

  it('returns trimmed email for single input', () => {
    expect(resolvePrimaryServiceAccountEmail('  bot@example.iam.gserviceaccount.com  ')).toBe(
      'bot@example.iam.gserviceaccount.com',
    );
  });

  it('returns first non-empty trimmed email skipping leading empties', () => {
    expect(
      resolvePrimaryServiceAccountEmail(
        ' , , first@example.iam.gserviceaccount.com , second@example.iam.gserviceaccount.com ',
      ),
    ).toBe('first@example.iam.gserviceaccount.com');
  });

  it('trims tab and newline characters around comma-delimited entries', () => {
    expect(resolvePrimaryServiceAccountEmail(',\tbot@example.iam.gserviceaccount.com\n,')).toBe(
      'bot@example.iam.gserviceaccount.com',
    );
  });
});
