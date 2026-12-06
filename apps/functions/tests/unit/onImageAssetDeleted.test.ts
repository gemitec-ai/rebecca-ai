let deletedTriggerPath: string | undefined;
let deletedTriggerHandler: ((event: unknown) => Promise<void>) | undefined;

jest.mock('firebase-functions/v2/firestore', () => ({
  onDocumentDeleted: jest.fn().mockImplementation((path: string, handler: (event: unknown) => Promise<void>) => {
    deletedTriggerPath = path;
    deletedTriggerHandler = handler;
    return { run: handler };
  }),
}));

const mockFirestoreInstance = { _mockDb: true };
jest.mock('firebase-admin/firestore', () => ({
  getFirestore: jest.fn(() => mockFirestoreInstance),
}));

const mockLoggerInfo = jest.fn();
const mockLoggerWarn = jest.fn();
const mockLoggerError = jest.fn();
jest.mock('firebase-functions/logger', () => ({
  info: mockLoggerInfo,
  warn: mockLoggerWarn,
  error: mockLoggerError,
}));

const mockPurgeDeletedImageAssetReferences = jest.fn();
jest.mock('../../src/usecases/purgeDeletedImageAsset.usecase', () => ({
  purgeDeletedImageAssetReferences: (...args: unknown[]) =>
    mockPurgeDeletedImageAssetReferences(...args),
}));

import '../../src/triggers/onImageAssetDeleted';

function getHandler(): (event: unknown) => Promise<void> {
  if (!deletedTriggerHandler) {
    throw new Error('deletedTriggerHandler was not registered');
  }
  return deletedTriggerHandler;
}

describe('onImageAssetDeleted trigger', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('registers onDocumentDeleted on images/{assetId}', () => {
    expect(deletedTriggerPath).toBe('images/{assetId}');
    expect(typeof deletedTriggerHandler).toBe('function');
  });

  it('delegates to purgeDeletedImageAssetReferences and logs summary on valid event', async () => {
    mockPurgeDeletedImageAssetReferences.mockResolvedValueOnce({
      assetId: 'asset_001',
      deletedGalleryCount: 3,
      scrubbedMessageCount: 2,
      galleryBatchesCommitted: 1,
      messageBatchesCommitted: 1,
    });

    await getHandler()({
      id: 'evt_101',
      params: { assetId: 'asset_001' },
      data: { id: 'asset_001' },
    });

    expect(mockPurgeDeletedImageAssetReferences).toHaveBeenCalledWith(
      mockFirestoreInstance,
      'asset_001'
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      'Purged deleted image asset references from Private Lounge',
      {
        eventId: 'evt_101',
        assetId: 'asset_001',
        deletedGalleryCount: 3,
        scrubbedMessageCount: 2,
        galleryBatchesCommitted: 1,
        messageBatchesCommitted: 1,
      }
    );
  });

  it('falls back to snapshot data.id when params.assetId is absent', async () => {
    mockPurgeDeletedImageAssetReferences.mockResolvedValueOnce({
      assetId: 'asset_from_snapshot',
      deletedGalleryCount: 0,
      scrubbedMessageCount: 0,
      galleryBatchesCommitted: 0,
      messageBatchesCommitted: 0,
    });

    await getHandler()({
      id: 'evt_102',
      params: {},
      data: { id: 'asset_from_snapshot' },
    });

    expect(mockPurgeDeletedImageAssetReferences).toHaveBeenCalledWith(
      mockFirestoreInstance,
      'asset_from_snapshot'
    );
  });

  it('logs warning and returns early when neither params.assetId nor data.id is present', async () => {
    await getHandler()({
      id: 'evt_103',
      params: { assetId: '   ' },
      data: null,
    });

    expect(mockPurgeDeletedImageAssetReferences).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      'onImageAssetDeleted invoked without a valid assetId',
      { eventId: 'evt_103' }
    );
  });

  it('sanitizes CRLF in assetId, logs error, and rethrows with cause so Eventarc retries', async () => {
    const rootCause = new Error('Firestore unavailable');
    mockPurgeDeletedImageAssetReferences.mockRejectedValueOnce(rootCause);

    let thrown: unknown;
    try {
      await getHandler()({
        id: 'evt_104',
        params: { assetId: 'asset_bad\r\ninjected' },
        data: null,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(
      'Failed to purge deleted image asset references for asset_badinjected'
    );
    expect((thrown as Error & { cause?: unknown }).cause).toBe(rootCause);
    expect(mockLoggerError).toHaveBeenCalledWith(
      'Failed to purge deleted image asset references from Private Lounge',
      expect.objectContaining({
        eventId: 'evt_104',
        assetId: 'asset_badinjected',
        error: expect.objectContaining({
          name: 'Error',
          message: 'Firestore unavailable',
        }),
      })
    );
  });
});
